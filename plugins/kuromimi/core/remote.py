"""Run in a fresh remote Python process, streamed together with watch_outputs."""

import json
import os
import re
from pathlib import Path

if __package__:
    from .experiment import experiment
    from .lifecycle import lifecycle
    from .monitor import terminal_snapshot, busy_experiments
    from .watch_outputs import REGISTRY, all_experiments, experiment_names, inventory, registration, lineage, access_guard, activity_receipt
    from .explore import explore, _safe_conclusion
import fcntl
import fnmatch
import tempfile
import time
import subprocess
if __package__:
    from .watch_outputs import WORKSPACE_WRITES, WORKSPACE_READS, device_role, workspace_access, access_file, store_access, read_history


def sync_info(key):
    descriptor=access_file(key).parent.parent/"service.json"
    if descriptor.is_file() and workspace_access(key):
        return json.loads(descriptor.read_text(encoding="utf-8-sig"))
    return None


def registry(action, args, proof=None):
    def load():
        mapping = json.loads(REGISTRY.read_text()) if REGISTRY.exists() else {}
        seen = set()
        for k, v in mapping.items():
            if not re.fullmatch(r"[\w-]+", k) or not Path(v).is_absolute():
                raise ValueError("Invalid workspace registration")
            path = Path(v).resolve()
            if path == Path("/") or path in seen:
                raise ValueError("Invalid or duplicate root")
            seen.add(path)
        return mapping

    if action == "list_workspaces":
        return {"workspaces": load()}
    root = Path.cwd()
    key = args["id"]
    if not re.fullmatch(r"[\w-]+", key) or root == Path("/"):
        raise ValueError("Choose a unique ID and project directory")
    REGISTRY.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(REGISTRY.parent, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        with access_guard(key):
            mapping = load()
            if action == "register_workspace":
                if key in mapping and Path(mapping[key]).resolve() != root:
                    raise ValueError("ID already belongs to a different workspace")
                if any(k!=key and (root==Path(v).resolve() or root in Path(v).resolve().parents
                                   or Path(v).resolve() in root.parents) for k,v in mapping.items()):
                    raise ValueError("工作区不能与已有注册目录重叠。")
                import secrets
                acl=workspace_access(key)
                if acl:
                    if acl["admin"]!=proof["device"]:
                        raise ValueError("仅管理员可重新注册此工作区。")
                else:
                    if key in mapping:
                        raise ValueError("旧工作区须先由原发布设备迁移管理员。")
                    history=read_history()
                    if history["devices"] and history["devices"][0]!=proof["device"]:
                        raise ValueError("请使用原发布设备注册。")
                    native=str(root)
                    if re.match(r"^/mnt/[a-z]/",native):
                        native=native[5].upper()+":"+native[6:]
                    acl=dict(id=key,workspace=str(root),root=native,admin=proof["device"],
                             members={},accessRevision=secrets.token_hex(16))
                mapping[key] = str(root)
            else:
                if key not in mapping or Path(mapping[key]).resolve() != root:
                    raise ValueError("ID and pinned workspace must match")
                del mapping[key]
            with tempfile.NamedTemporaryFile("w", dir=REGISTRY.parent, delete=False) as tmp:
                json.dump(mapping, tmp, indent=2)
                tmp.write("\n")
            if action=="register_workspace":
                if not access_file(key).exists():
                    store_access(key,acl)
            else:
                acl=workspace_access(key)
                if not acl or acl["admin"]!=proof["device"]:
                    raise ValueError("仅管理员可取消注册。")
                access_file(key).unlink()
            try:
                os.replace(tmp.name, REGISTRY)
            except Exception:
                if action=="unregister_workspace":
                    store_access(key,acl)
                elif key not in load():
                    access_file(key).unlink(missing_ok=True)
                raise
        return {"workspaces": mapping,"syncService":sync_info(key) if action=="register_workspace" else None}
    finally:
        os.close(fd)


def environments():
    paths = {
        Path.home() / d / "envs"
        for d in ("miniconda3", "anaconda3", "miniforge3", "mambaforge", ".conda")
    }
    found = {
        p.name: str(p / "bin/python")
        for folder in sorted(paths)
        if folder.is_dir()
        for p in folder.iterdir()
        if (p / "conda-meta").is_dir() and (p / "bin/python").is_file()
    }
    config = Path.home() / ".conda/environments.txt"
    if config.is_file():
        for line in config.read_text().splitlines():
            env = Path(line)
            if env.is_absolute() and (env / "bin/python").is_file():
                found.setdefault(env.name, str(env / "bin/python"))
    return {"environments": {"system": "python3", **found}}


def checked(name):
    root = Path.cwd()
    p = (root / name).resolve(strict=True)
    p.relative_to(root)
    return p


def files(action, args):
    p = checked(args.get("path", "."))
    visible = None
    if "ceiling" in args:
        data = lineage()
        cap,head = args["ceiling"],len(data["versions"])
        root=Path.cwd()
        if cap > head or registration()!=args["registration"] or (cap==0 and head):
            raise ValueError("请核对对话所属主线。")
        physical=set(all_experiments())
        past={n:v["version"] for v in data["versions"][:-1] for n in v["experiments"]}
        def visible(path):
            parts=path.relative_to(root).parts
            if not parts:
                return True
            if parts[0]==".archive":
                return False
            if parts[0]==".explore":
                return len(parts)==1 or (parts[1].isdigit() and 1<=int(parts[1])<=cap)
            if parts[0] in ("outputs","experiments"):
                if len(parts)==1:
                    return True
                name=parts[1]
                edition=past.get(name,head)
                leaf=data["leaves"].get(name,{})
                return (edition<=cap and name in physical and leaf.get("verdict")!="pruned"
                        and (edition==cap or (leaf.get("included") and bool(_safe_conclusion(name)))))
            return cap==head
        if not visible(p):
            raise ValueError("文件不在可见证据范围内。")
    if action == "list_files":
        return {
            "entries": [
                {"name": x.name, "folder": x.is_dir(), "link": x.is_symlink()}
                for x in sorted(p.iterdir())[:1000] if not visible or visible(x)
            ]
        }
    if action == "search_files":
        result = []
        for parent, dirs, names in os.walk(p):
            dirs[:] = [d for d in dirs if d not in (".git", ".venv", "__pycache__", "node_modules")]
            if visible and len(Path(parent).relative_to(Path.cwd()).parts)<2:
                dirs[:]=[d for d in dirs if visible(Path(parent)/d)]
                names=[n for n in names if visible(Path(parent)/n)]
            for filename in names:
                if fnmatch.fnmatch(filename, args["pattern"]):
                    result.append(str((Path(parent) / filename).relative_to(Path.cwd())))
                    if len(result) == 200:
                        return {"paths": result, "limited": True}
        return {"paths": result}
    if not p.is_file():
        raise ValueError("Expected a regular file")
    import itertools

    n = args.get("start", 1) - 1
    with p.open(errors="replace") as f:
        return {"text": "".join(itertools.islice(f, n, n + min(args.get("lines", 200), 2000)))[:150000]}


def published_scope(version):
    data = lineage()
    versions = data["versions"]
    n = int(version or 0)
    if not n:
        return experiment_names(data), len(versions)
    if not 0 < n < len(versions):
        raise ValueError("主线已变化，请刷新。")
    old = versions[n-1]
    physical = set(all_experiments()) - set(old.get("archived", []))
    return [name for name in old["experiments"] if name in physical], len(versions)


def review_inventory(args):
    key = registration()
    exp = args.get("experiment", "")
    names = experiment_names()
    if exp and exp not in names:
        raise ValueError("实验目录已变化，请刷新。")
    if not names or not Path("outputs").exists():
        units = {}
    else:
        units = inventory(exp, args.get("module", ""), lambda p: None)
    return {"id": key, "units": units, "experiments": names}


def _all_extensions(extensions):
    return set().union(*extensions.values()) if isinstance(extensions, dict) else set(extensions)


def review_text(args, extensions):
    result = review_inventory(args)
    name = args["path"]
    if not any(name in group for group in result["units"].values()):
        raise ValueError("文件已变更，请刷新同步列表")
    p = checked("outputs/" + name)
    if (p != Path.cwd() / "outputs" / name or p.suffix.lower() not in _all_extensions(extensions)
        or p.suffix.lower() not in {".csv", ".json", ".jsonl", ".md", ".markdown", ".txt", ".tex", ".rst", ".html", ".htm"}):
        raise ValueError("此文件不支持文本比较")
    with p.open("rb") as stream:
        data = stream.read(1048577)
    if len(data) > 1048576:
        raise ValueError("超过 1 MiB，请在编辑器中查看")
    return {"id": result["id"], "text": data.decode("utf-8")}


def display_argv(args):
    """Quote intact arguments and conceal common inline credentials before transport."""
    import shlex
    secret = re.compile(r"(?i)(?:^|[-_])(?:api[-_]?key|access[-_]?key|auth|authorization|cookie|token|password|passwd|secret)$")
    flags = []
    hide = False
    for value in args:
        if hide:
            flags.append("•••")
            hide = False
            continue
        key, eq, _ = value.partition("=")
        if secret.search(key) and (eq or value.startswith("-")):
            flags.append(key + ("=•••" if eq else ""))
            hide = not eq
            continue
        value = re.sub(r"(?i)(bearer\s+|(?:token|password|api[_-]?key|secret)(?:=|\s+))[^&\s]+", r"\1•••", value)
        value = re.sub(r"(://[^/:\s]+:)[^@/\s]+@", r"\1•••@", value)
        flags.append(value)
    return shlex.join(flags)


def nvidia_rows(query):
    import csv
    import subprocess
    result = subprocess.run(["nvidia-smi", "--query-" + query, "--format=csv,noheader,nounits"],
                            env=dict(os.environ, LC_ALL="C"), capture_output=True, text=True,
                            errors="replace", check=True, timeout=3)
    return list(csv.reader(result.stdout.splitlines(), skipinitialspace=True))


def gpu_inventory(include_arguments):
    """Device usage is host-wide. Session and file access stay pinned to the project."""
    import math
    import pwd
    import subprocess

    def number(value):
        try:
            n = float(value)
            return n if math.isfinite(n) and n >= 0 else None
        except ValueError:
            return None

    indices = {}
    devices = []
    try:
        for row in nvidia_rows("gpu=index,uuid,name,temperature.gpu,power.draw,power.limit,"
                               "fan.speed,pstate,memory.used,memory.total,utilization.gpu"):
            if len(row) != 11 or not row[0].isdecimal():
                continue
            index, uuid, name, temp, power, limit, fan, state, used, total, util = row
            indices[uuid] = int(index)
            devices.append(dict(index=int(index), name=name, temperature=number(temp),
                                power=number(power), limit=number(limit), fan=number(fan),
                                state=state if re.fullmatch(r"P\d+", state) else None,
                                usedMiB=number(used), totalMiB=number(total), utilization=number(util)))
    except (OSError, subprocess.SubprocessError):
        devices = None

    # One job may hold contexts on several devices. Keep one row per PID.
    jobs = {}
    try:
        for row in nvidia_rows("compute-apps=gpu_uuid,pid,process_name"):
            if len(row) < 2 or not row[1].isdecimal():
                continue
            uuid, pid = row[0], int(row[1])
            program = Path(row[2]).name if len(row)>2 else ""
            job = jobs.setdefault(pid, dict(pid=pid, user="—", cpu="—", mem="—", time="—",
                                            command=program or "—", devices=[]))
            if uuid in indices and indices[uuid] not in job["devices"]:
                job["devices"].append(indices[uuid])
    except (OSError, subprocess.SubprocessError):
        return devices, None
    if not jobs:
        return devices, []
    try:
        stats = subprocess.run(["ps", "-p", ",".join(map(str, jobs)), "-o", "pid=,pcpu=,pmem=,etime="],
                               capture_output=True, text=True, timeout=3, env=dict(os.environ, LC_ALL="C"))
        for line in stats.stdout.splitlines():
            fields = line.split()
            if len(fields) == 4 and fields[0].isdecimal() and int(fields[0]) in jobs:
                jobs[int(fields[0])].update(cpu=fields[1], mem=fields[2], time=fields[3])
    except (OSError, subprocess.SubprocessError):
        pass
    for pid, job in jobs.items():
        proc = Path("/proc") / str(pid)
        try:
            stat = proc.stat()
            try:
                job["user"] = pwd.getpwuid(stat.st_uid).pw_name
            except KeyError:
                job["user"] = str(stat.st_uid)
            # Never export another user's arguments. Do not drop unresolvable
            # WSL PIDs, which still occupy the device even if /proc hides them.
            if not include_arguments or stat.st_uid != os.geteuid():
                continue
            with (proc / "cmdline").open("rb") as f:
                if os.fstat(f.fileno()).st_uid != os.geteuid():
                    continue
                argv = f.read().rstrip(b"\0").split(b"\0")
            if argv[0] and proc.stat().st_ino == stat.st_ino:
                job["command"] = display_argv([arg.decode(errors="replace") for arg in argv])
        except OSError:
            continue
    return devices, [jobs[k] for k in sorted(jobs)]


def verify_device(key, payload, signature, namespace):
    if not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]{68}",key):
        raise ValueError("无效的设备公钥。")
    with tempfile.TemporaryDirectory() as d:
        allowed = Path(d)/"allowed"
        allowed.write_text("kuromimi "+key+"\n")
        sig = Path(d)/"signature"
        sig.write_text(signature)
        result = subprocess.run(["ssh-keygen","-Y","verify","-f",str(allowed),"-I","kuromimi",
            "-n",namespace,"-s",str(sig)],capture_output=True,timeout=10,
            input=json.dumps(payload,sort_keys=True).encode())
        if result.returncode:
            raise ValueError("设备签名验证失败。")


def require_write(action, args, proof, data):
    if not data["versions"]:
        # Never treat an experiment subdirectory as a fresh unmanaged workspace.
        if any((parent/".explore").exists() for parent in Path.cwd().parents):
            raise ValueError("请从主线所在的工作区根目录操作。")
    request = dict(proof)
    signature = request.pop("signature","")
    key = request.get("device","")
    role = device_role(data,key)
    if action=="register_workspace":
        if not key:
            raise ValueError("注册需要本机设备身份。")
        if data.get("admin") and data["admin"]!=key:
            raise ValueError("仅管理员可重新注册工作区。")
        role="full"
    if action=="unregister_workspace" and (not key or key!=data.get("admin")):
        raise ValueError("仅管理员可取消工作区注册。")
    if role in ("pending","read"):
        raise ValueError("当前设备仅可阅读和同步，请在探索页申请编辑权限。")
    if role!="full" and (action in ("unregister_workspace", "explore_goal_save") or
                         action=="access_check" and args.get("scope")!="experiment"):
        raise ValueError("当前设备仅可编辑实验，不能执行工作区级操作。")
    if request.get("workspace")!=str(Path.cwd()) or not time.time()<=request.get("expires",0)<=time.time()+180:
        raise ValueError("设备请求已过期或工作区已变化。")
    verify_device(key,dict(request,action=action,arguments=args),signature,"kuromimi-workspace")


def remote_call(action, args, extensions, proof=None):
    proof = proof or {}
    if action in WORKSPACE_READS:
        info=lineage()
        if info.get("admin"):
            request=dict(proof)
            signature=request.pop("signature","")
            device=request.get("device","")
            if (device_role(info,device)=="pending" or request.get("workspace")!=str(Path.cwd())
                    or not time.time()<=request.get("expires",0)<=time.time()+180):
                raise ValueError("请先在探索页复制设备公钥，联系工作区管理员授权。")
            verify_device(device,dict(request,action=action,arguments=args),signature,"kuromimi-workspace")
    if action in WORKSPACE_WRITES and action not in ("explore_conclusion_save", "explore_leaf_save", "explore_goal_save"):
        require_write(action,args,proof,lineage())
        if action=="access_check":
            return {"allowed":True}
    if action=="read_check":
        return {"allowed": True}
    if action in ("explore_conclusion_save", "explore_leaf_save", "explore_goal_save"):
        return explore(action,args,extensions,proof)
    if action.startswith("occam_"):
        result=occam_remote(action, args)
        if action=="occam_apply" and result.get("count"):
            for name in {m["experiment"] for m in args["moves"]}:
                activity_receipt(proof.get("device"),"edit","e:"+name,registry=REGISTRY)
        return result
    if action.startswith("explore_"):
        result = explore(action, args, extensions, proof)
        if action=="explore_state" and args.get("action")=="overview":
            names=result["experiments"]
            result["running"]=busy_experiments(names) if names else []
        return result
    if action == "list_experiments":
        data = lineage()
        names = [] if device_role(data,proof.get("device"))=="pending" else experiment_names(data)
        registered = any(Path(v).resolve() == Path.cwd()
                         for v in registry("list_workspaces", {})["workspaces"].values())
        return dict(experiments=names, versions=[] if device_role(data,proof.get("device"))=="pending" else data["versions"],
                    isAdmin=bool(data.get("admin") and data["admin"]==proof.get("device")),
                    role=device_role(data,proof.get("device")),
                    running=busy_experiments(names) if registered else [])
    if action in ("archive_list", "experiment_prepare", "experiment_confirm"):
        result=lifecycle(action, args, REGISTRY, registry)
        if action=="experiment_confirm":
            activity_receipt(proof.get("device"),result["action"],"e:"+result["experiment"],
                             result["target"] if result["action"]=="delete_stage" else "e:"+result.get("target",""),REGISTRY)
        return result
    if action in ("list_workspaces", "register_workspace", "unregister_workspace"):
        return registry(action, args, proof)
    if action == "list_environments":
        return environments()
    if action in ("monitor_frame", "gpu_status", "dashboard", "list_sessions", "terminal_output"):
        def registered_id():
            roots = registry("list_workspaces", {})["workspaces"]
            return next((k for k, path in roots.items() if Path(path).resolve() == Path.cwd()), None)

        key = registered_id()
        if not key:
            raise ValueError("Select a registered workspace")
        result = {"id": key}
        # Preserve the combined CLI response. A panel can refresh each part
        # independently when the WSL driver is slow or temporarily unavailable.
        component = args.get("component") if action == "monitor_frame" else None
        if action in ("monitor_frame", "gpu_status", "dashboard") and component != "terminal":
            devices, processes = gpu_inventory(action == "monitor_frame")
            result.update(devices=devices, processes=processes)
        if action != "gpu_status" and component != "gpu":
            result.update(terminal_snapshot(args.get("session", ""),
                                             action in ("monitor_frame", "terminal_output"),
                                             args.get("experiment", "")))
        if registered_id() != key:
            raise ValueError("Select a registered workspace")
        return result
    if action in ("workspace_status", "panel_start"):
        data = lineage()
        root = Path.cwd()
        id_ = next(
            (
                k
                for k, v in registry("list_workspaces", {})["workspaces"].items()
                if Path(v).resolve() == root
            ),
            None,
        )
        pending=device_role(data,proof.get("device"))=="pending"
        names = [] if pending else experiment_names(data)
        initial = {}
        if action == "panel_start":
            initial = dict(versions=[] if pending else data["versions"], running=busy_experiments(names) if id_ and not pending else [])
        return dict(
            workspace=str(root),
            experiments=names,
            mainlineVersion=0 if pending else len(data["versions"]),
            syncService=sync_info(id_) if id_ else None,
            isAdmin=bool(data.get("admin") and data["admin"]==proof.get("device")),
            role=device_role(data,proof.get("device")),
            **initial,
            id=id_,
            system=os.getenv("WSL_DISTRO_NAME", "Linux"),
            writable=device_role(data,proof.get("device")) in ("full","experiment") and os.access(root, os.W_OK),
            **environments(),
        )
    if action == "published_inventory":
        key = registration()
        version = args.get("version", "")
        names, count = published_scope(version)
        selected = args.get("experiment")
        units = {}
        if selected in names and Path("outputs").exists():
            units = inventory(selected, "", lambda _: None, scope=names)
        return dict(id=key, experiments=names, units=units, versionCount=count)
    if action == "published_preview":
        import base64
        name, exp = args["path"], args["experiment"]
        path = Path("outputs") / name
        parts = Path(name).parts
        if (registration() != args["id"] or str(Path.cwd()) != args["workspace"]
                or exp not in published_scope(args.get("version"))[0] or len(parts)<2 or parts[0]!=exp
                or path.suffix.lower() not in _all_extensions(extensions)
                or any(part.startswith((".", "~")) or part.casefold() in ("raw", "__pycache__") for part in parts[1:])
                or path.resolve(strict=True) != Path.cwd() / path or not path.is_file()):
            raise ValueError("仅可预览当前实验的发布文件。")
        with path.open("rb") as f:
            st = os.fstat(f.fileno())
            if st.st_size > args["limit"] or [st.st_size,st.st_mtime_ns,st.st_ctime_ns,st.st_ino]!=args["meta"]:
                raise ValueError("文件已更新，请刷新列表。")
            data = f.read(st.st_size)
            if st.st_ctime_ns != os.fstat(f.fileno()).st_ctime_ns:
                raise ValueError("文件正在更新，请稍后重试。")
        return {"data":base64.b64encode(data).decode()}
    if action == "review_inventory":
        return review_inventory(args)
    if action == "review_text":
        return review_text(args, extensions)
    if action in ("list_files", "search_files", "read_file"):
        return files(action, args)
    return experiment(action, args)
