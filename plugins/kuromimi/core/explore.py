"""Panel-only linear history on the registered Linux host. Streamed alongside lifecycle."""
import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
if __package__:
    from .watch_outputs import (registration, directory, all_experiments, experiment_names,
        frozen_experiments, inventory, lineage, REGISTRY)
    from .watch_outputs import device_role, workspace_access, store_access, access_guard
    from .lifecycle import _folder, _idle, _move, _unused, KEEP
import fcntl
import secrets
import datetime

HISTORY = Path(".explore")
REQUIRED_DOCS = ("mainline.md", "baseline.md", "evolution.md")
SOURCE_SUFFIXES = set(".py .pyi .r .m .jl .sh .bash .ps1 .c .cc .cpp .h .hpp .cu .cuh .rs .go .java .js .ts .lua .scala .ipynb".split())
CONFIG_SUFFIXES = set(".toml .yaml .yml .ini .cfg .json .txt .conf .xml".split())


def _document(data):
    text = data.decode("utf-8-sig")
    if not text.strip() or "\0" in text:
        raise ValueError("必需的 Markdown 文档不能为空。")
    return text


def _physical(path):
    if path.resolve(strict=True) != Path.cwd()/path or not path.is_file():
        raise ValueError("只能读取项目内的普通文件。")
    return path


def _archive_names():
    base = Path(".archive")
    if not _folder(base, optional=True):
        return []
    if any(p.name.startswith(".pending-") for p in base.iterdir()):
        raise ValueError("存在未完成的归档，请先核对。")
    return sorted(p.name for p in base.iterdir() if directory(p))


def _overview(data):
    versions = data["versions"]
    active = experiment_names(data)
    reserved=frozen_experiments(data)
    archived = [n for n in _archive_names() if n.casefold() not in reserved]
    if len({n.casefold() for n in active+archived})!=len(active)+len(archived):
        raise ValueError("实验名与其他实验或归档重复，请核对。")
    if versions:
        versions = [*versions[:-1], dict(versions[-1], experiments=active, archived=archived)]
    return dict(versions=versions, revision=data["revision"], devices=data["devices"],
                admin=data.get("admin"),members=data.get("members",{}), accessRevision=data.get("accessRevision",""),
                experiments=active, archived=archived)


def _version(data, number):
    if type(number)!=int or not 1 <= number <= len(data["versions"]):
        raise ValueError("主线版本不存在。")
    return data["versions"][number-1]


def _evidence(data, number, extensions):
    v = _version(data, number)
    names = experiment_names(data) if number == len(data["versions"]) else v["experiments"]
    if not names or not Path("outputs").exists():
        return {}
    units = inventory("", "", lambda p: None, historical=True)
    return {name:meta[0] for group in units.values() for name,meta in group.items()
            if name.split("/")[0] in names and Path(name).suffix.lower() in extensions[name.split("/")[1]]
            and not any(p.lower()=="raw" or p.startswith((".", "~")) for p in Path(name).parts[2:])}


def _read_version(data, number, name, extensions):
    v = _version(data, number)
    root = HISTORY / str(number)
    if name in REQUIRED_DOCS:
        return root / name
    if name in ("attachments/"+n for n in v["attachments"]):
        return root / name
    if name.startswith("outputs/") and name[8:] in _evidence(data, number, extensions):
        return Path(name)
    raise ValueError("只能阅读本版文档和已发布的实验成果。")


def _verify(data, payload, signature):
    key = payload["device"]
    if payload["action"]=="approve" and (not key or key!=data.get("admin")):
        raise ValueError("仅工作区管理员可授权。")
    role = device_role(data,key)
    if role!="full" and not (role=="experiment" and payload["action"]=="inherit"):
        raise ValueError("当前设备未获授权。")
    if __package__:
        from . import remote
    verify = remote.verify_device if __package__ else verify_device
    verify(key,payload,signature,"kuromimi-explore")
    if payload.get("accessRevision","")!=data.get("accessRevision",""):
        raise ValueError("协作权限已变化，请刷新后重试。")
    if (payload["revision"]!=data["revision"] or payload["workspace"]!=str(Path.cwd())
            or payload["id"]!=registration() or payload["expires"] < time.time()):
        raise ValueError("主线已更新或确认已过期，请刷新。")


def _snapshot(source, dest, config=False):
    if not _folder(source, optional=True):
        return
    dest.mkdir()
    for p in source.rglob("*"):
        rel = p.relative_to(source)
        if (any(k.startswith(".") or k in {"__pycache__","node_modules","venv","raw","models","outputs","data"}
                for k in rel.parts) or p.is_symlink() or not p.is_file()):
            continue
        if p.suffix.lower() not in SOURCE_SUFFIXES | (CONFIG_SUFFIXES if config else set()):
            continue
        _physical(p)
        out = dest / rel
        out.parent.mkdir(parents=True,exist_ok=True)
        if p.suffix.lower()==".ipynb":
            doc=json.loads(p.read_text(encoding="utf-8"))
            for cell in doc["cells"]:
                cell.pop("attachments",None)
                if cell.get("cell_type")=="code":
                    cell.update(outputs=[],execution_count=None)
            out.write_text(json.dumps(doc,ensure_ascii=False),encoding="utf-8")
        else:
            shutil.copyfile(p,out)


def _inherit(data, payload, stage, moves):
    version = payload["version"]
    name, new = payload["experiment"],payload["target"]
    if (version==len(data["versions"]) or name not in _version(data,version)["experiments"]
            or name not in all_experiments() or not re.fullmatch(r"\w[\w -]{0,79}",new)
            or new.endswith(" ") or new.startswith("__") or new.casefold() in frozen_experiments()):
        raise ValueError("请选择历史实验并使用不同的新实验名。")
    for root in ("experiments","outputs",".archive"):
        if _folder(Path(root),optional=root==".archive"):
            _unused(Path(root)/new)
    _idle(new,[(Path.cwd()/root/new) for root in ("experiments","outputs")])
    _snapshot(Path("experiments")/name,stage/"code")
    if not any(p.is_file() for p in (stage/"code").rglob("*")):
        raise ValueError("未找到可继承的代码文件。")
    for m in ("raw",*KEEP):
        (stage/"out"/m).mkdir(parents=True)
    moves.extend([(stage/"code",Path("experiments")/new),(stage/"out",Path("outputs")/new)])


def _publish(data, payload, stage, moves):
    files = payload["files"]
    versions = data["versions"]
    n = len(versions)+1
    if payload["version"]!=n:
        raise ValueError("只能从最新版本继续。")
    if n>1 and not versions[-1]["baseline"]:
        raise ValueError("请先补齐首版基线。")
    doc = stage/"edition"
    doc.mkdir()
    attachments = []
    for name, value in files.items():
        if (not name or name in (".","..") or re.search(r"[/\\\x00-\x1f]",name)
                or name.casefold() in {k.casefold() for k in files if k!=name}):
            raise ValueError("附件名称无效或重复。")
        raw=base64.b64decode(value,validate=True)
        if name in REQUIRED_DOCS:
            _document(raw)
            target=doc/name
        else:
            attachments.append(name)
            (doc/"attachments").mkdir(exist_ok=True)
            target=doc/"attachments"/name
        with target.open("xb") as f:
            f.write(raw)
    if n==1 and "evolution.md" in files:
        raise ValueError("首版没有上个版本。")
    if not (doc/"mainline.md").exists() or (n>1 and not set(REQUIRED_DOCS)<=set(files)):
        raise ValueError("请补齐发布文档。")
    text = _document((doc/"mainline.md").read_bytes())
    if n>1 and text.strip()==_document(_physical(HISTORY/str(n-1)/"mainline.md").read_bytes()).strip():
        raise ValueError("新版本的总纲需有实质变化。")
    current=_overview(data)
    if [current["experiments"],current["archived"]]!=payload["scope"]:
        raise ValueError("实验列表已变化，请重新确认。")
    if n>1:
        last=versions[-1]
        last.update(experiments=current["experiments"],archived=current["archived"])
        last["experiments"]+=last["archived"]
        for name in current["experiments"]:
            _idle(name,[Path.cwd()/folder/name for folder in ("experiments","outputs")])
        for folder in ("core","configs"):
            _snapshot(Path(folder),stage/folder,folder=="configs")
            if (stage/folder).exists():
                moves.append((stage/folder,HISTORY/str(n-1)/folder))

    moves.append((doc,HISTORY/str(n)))
    versions.append(dict(version=n,date=datetime.date.today().isoformat(),
        title=next((l.lstrip("# ").strip()[:120] for l in text.splitlines() if l.startswith("# ")),""),
        baseline="baseline.md" in files,attachments=attachments))


def _revise(data, payload, stage):
    """Stage one signed document change without advancing the edition."""
    number = payload["version"]
    v = _version(data, number)
    files = payload["files"]
    if number != len(data["versions"]) or len(files) != 1:
        raise ValueError("只能修改当前主线的一份文档。")
    name, encoded = next(iter(files.items()))
    if name not in REQUIRED_DOCS or (name == "evolution.md" and number == 1):
        raise ValueError("当前版本没有这份文档。")
    raw = base64.b64decode(encoded, validate=True)
    text = _document(raw)
    if len(raw) > 24*1024*1024:
        raise ValueError("主线文档不能超过 24 MiB。")
    target = HISTORY / str(number) / name
    previous = _physical(target).read_bytes()
    if previous == raw:
        raise ValueError("文档没有变化。")
    if name == "mainline.md":
        v["title"] = next((s[2:].strip()[:120] for s in text.splitlines() if s.startswith("# ")), "")
    (stage/"saved.md").write_bytes(previous)
    (stage/"revision.md").write_bytes(raw)
    v["updated"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return target


def _apply(data, p):
    action=p["action"]
    initial=not data["versions"]
    if initial and action not in ("publish","approve"):
        raise ValueError("请先建立主线。")
    moved=[]
    with tempfile.TemporaryDirectory(prefix=".pending-",dir=Path.cwd() if initial else HISTORY) as tmp:
        stage=Path(tmp)
        moves=[]
        revision_target = None
        if action=="revise":
            revision_target = _revise(data,p,stage)
        elif action=="publish":
            _publish(data,p,stage,moves)
        elif action=="baseline":
            if len(data["versions"])!=1 or data["versions"][0]["baseline"] or set(p["files"])!={"baseline.md"}:
                raise ValueError("仅可补齐首版缺少的 baseline.md。")
            raw=base64.b64decode(p["files"]["baseline.md"],validate=True)
            _document(raw)
            (stage/"baseline.md").write_bytes(raw)
            moves.append((stage/"baseline.md",HISTORY/"1/baseline.md"))
            data["versions"][0].update(baseline=True,updated=datetime.datetime.now(datetime.timezone.utc).isoformat())
        elif action=="approve":
            key, role, label = p["target"], p["role"], p["label"]
            if (not data.get("admin") or p["device"]!=data["admin"] or key==p["device"] or not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]{68}",key)
                    or not base64.b64decode(key.split()[1],validate=True).startswith(b"\0\0\0\x0bssh-ed25519\0\0\0 ")):
                raise ValueError("请提供其他设备的有效公钥。")
            if role not in ("full","experiment","read","revoke") or len(label)>48 or not all(c.isprintable() for c in label):
                raise ValueError("请检查权限和设备备注。")
            with access_guard(p["id"]):
                acl=workspace_access(p["id"])
                if not acl or acl["admin"]!=p["device"] or acl["accessRevision"]!=p["accessRevision"]:
                    raise ValueError("请重新核对授权。")
                if role=="revoke":
                    if not acl["members"].pop(key,None):
                        raise ValueError("该设备未授权。")
                else:
                    acl["members"][key]=dict(role=role,label=label)
                acl["accessRevision"]=secrets.token_hex(16)
                store_access(p["id"],acl)
            return {"version":len(data["versions"])}
        elif action=="inherit":
            _inherit(data,p,stage,moves)
        else:
            raise ValueError("无效的主线操作。")
        data["revision"]=secrets.token_hex(16)
        # Keep collaborator data outside of edition history.
        data["devices"]=[data.pop("admin")]
        data.pop("members",None)
        data.pop("accessRevision",None)
        index=stage/"index.json"
        index.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding="utf-8")
        revised=False
        if initial:
            HISTORY.mkdir()
        try:
            for src,dst in moves:
                _move(src,dst)
                moved.append((src,dst))
            if revision_target:
                if _physical(revision_target).read_bytes() != (stage/"saved.md").read_bytes():
                    raise ValueError("原文已变化，请重新核对。")
                shutil.copymode(revision_target,stage/"revision.md")
                os.replace(stage/"revision.md", revision_target)
                revised=True
            if not initial:
                shutil.copymode(HISTORY/"index.json",index)
            os.replace(index,HISTORY/"index.json")
        except Exception:
            if revised:
                shutil.copymode(revision_target,stage/"saved.md")
                os.replace(stage/"saved.md",revision_target)
            for src,dst in reversed(moved):
                _move(dst,src)
            if initial:
                HISTORY.rmdir()
            raise
    return {"version":len(data["versions"])}


def _conclusion(data, args, save):
    """A short user-authored report. The report module follows the experiment lifecycle."""
    name = args["experiment"]
    versions = data["versions"]
    version = int(args.get("version") or 0)
    if version:
        edition = _version(data, version)
        if save or version >= len(versions) or name in edition.get("archived", []):
            raise ValueError("历史实验只能阅读。")
        allowed = edition["experiments"]
    else:
        allowed = experiment_names(data)
    if name not in allowed or name not in all_experiments():
        raise ValueError("实验归属已变化，请刷新。")
    root = Path("outputs")
    report = root / name / "report"
    path = report / "conclusion.md"
    for folder in (root, root/name, report):
        _folder(folder, optional=True)
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError("实验结论路径异常。")
    if not path.exists() and report.is_dir():
        _unused(path)
    def stamp(file):
        s = file.stat()
        return f"{s.st_dev}:{s.st_ino}:{s.st_mtime_ns}:{s.st_ctime_ns}:{s.st_size}"
    def revision():
        exp = (Path("experiments")/name).stat()
        token = stamp(path) if path.exists() else "new"
        return f"{len(versions)}:{exp.st_dev}:{exp.st_ino}:{token}"
    rev = revision()
    if not save:
        if path.exists() and path.stat().st_size > 24004:
            raise ValueError("已有同名报告超过结论长度限制，请从同步页查看。")
        text = _document(_physical(path).read_bytes()).replace("\r\n","\n").replace("\r","\n") if path.exists() else ""
        if len(text)>1500:
            raise ValueError("已有同名报告超过 1500 字符，请从同步页查看。")
        return dict(text=text, revision=rev)
    text = args["content"].replace("\r\n","\n").replace("\r","\n")
    if not text.strip() or "\0" in text or len(text)>1500:
        raise ValueError("结论不能为空，且不能超过 1500 个字符。")
    if rev != args["revision"]:
        raise ValueError("结论或实验已变化，请重新打开后核对。")
    report.mkdir(parents=True,exist_ok=True)
    temp = report / (".conclusion-" + secrets.token_hex(12))
    # Respect the workspace umask on creation and preserve permissions on edits.
    with temp.open("x", encoding="utf-8") as out:
        try:
            out.write(text)
            out.close()
            if path.is_symlink() or revision() != rev:
                raise ValueError("结论已变化，请重新打开后核对。")
            if path.exists():
                os.chmod(temp, path.stat().st_mode & 0o777)
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)
    return dict(text=text, revision=revision())


def explore(action,args,extensions,proof=None):
    # Different SSH users have distinct registries. Serialize on the shared project too.
    fd=os.open(REGISTRY.parent,os.O_RDONLY)
    project_fd=None
    try:
        project_fd=os.open(".",os.O_RDONLY)
        lock = fcntl.LOCK_EX if action in ("explore_apply", "explore_conclusion_save") else fcntl.LOCK_SH
        fcntl.flock(fd,lock)
        fcntl.flock(project_fd,lock)
        if registration()!=args["id"] or str(Path.cwd())!=args["workspace"]:
            raise ValueError("请重新选择已注册工作区。")
        data=lineage()
        if action=="explore_conclusion_save":
            if __package__:
                from . import remote
            authorize = remote.require_write if __package__ else require_write
            authorize(action,args,proof or {},data)
        if action in ("explore_conclusion_read", "explore_conclusion_save"):
            return _conclusion(data, args, action=="explore_conclusion_save")
        if action in ("explore_documents", "explore_chat"):
            if action == "explore_chat" and "experiment" in args:
                # Check membership and read the head while holding the same project lock.
                exp = args["experiment"]
                if args["head"] != len(data["versions"]):
                    raise ValueError("主线已演进，请刷新后再新建对话。")
                if args["create"]:
                    if exp.casefold() in frozen_experiments(data):
                        raise ValueError("同名实验已随历史主线冻结。")
                    if any(name.casefold() == exp.casefold() for name in all_experiments()):
                        raise ValueError("实验已存在，请展开该实验并新建对话。")
                    if any(name.casefold() == exp.casefold() for name in _archive_names()):
                        raise ValueError("同名实验已归档，请从归档列表恢复。")
                elif exp not in experiment_names(data):
                    raise ValueError("当前主线中找不到该实验，请刷新。")
                n = len(data["versions"])
                if not n:
                    return dict(version=0, revision=data["revision"], current=True,
                                updated="", documents={}, attachments=[])
            else:
                n=int(args.get("version") or len(data["versions"]))
            v=_version(data,n)
            names=["mainline.md"]+(["baseline.md"] if v["baseline"] else [])+(["evolution.md"] if n>1 else [])
            docs={k:_document(_physical(HISTORY/str(n)/k).read_bytes()) for k in names}
            result = dict(version=n, revision=data["revision"], current=n==len(data["versions"]),
                          updated=v.get("updated",""), documents=docs)
            if action == "explore_documents":
                return result
            remaining = []
            for name in v["attachments"]:
                key = "attachments/" + name
                if Path(name).suffix.lower() in (".md", ".txt", ".tex", ".rst", ".markdown", ".json", ".csv", ".yaml", ".yml"):
                    path = _physical(_read_version(data, n, key, extensions))
                    if path.stat().st_size > 640000:
                        raise ValueError("主线文本附件过长，无法完整加入对话。")
                    docs[key] = _document(path.read_bytes())
                else:
                    remaining.append(key)
            return dict(result, attachments=remaining)
        if action=="explore_state":
            if device_role(data,(proof or {}).get("device"))=="pending":
                return dict(versions=[],experiments=[],archived=[],devices=[],members={},
                            admin=data["admin"],revision="pending",accessRevision="")
            result=_overview(data)
            if data.get("admin") and data["admin"]==(proof or {}).get("device"):
                acl=workspace_access(args["id"])
                result["pendingCount"]=sum(1 for i in (acl or {}).get("invitations",{}).values()
                    if i.get("Issued") and i["Expires"]>time.time() for v in i["Applications"].values()
                    if v["State"]=="pending" and v["Device"] not in data.get("members",{}))
            return result
        if action=="explore_apply":
            _verify(data,args["payload"],args["signature"])
            return _apply(data,args["payload"])
        number=int(args["version"])
        if action=="explore_files":
            return dict(files=_evidence(data,number,extensions))
        if action=="explore_read":
            file=_physical(_read_version(data,number,args["path"],extensions))
            if file.stat().st_size>24*1024*1024:
                raise ValueError("预览上限为 24 MiB。")
            return dict(data=base64.b64encode(file.read_bytes()).decode())
        raise ValueError("未知的主线操作。")
    finally:
        if project_fd is not None:
            os.close(project_fd)
        os.close(fd)
