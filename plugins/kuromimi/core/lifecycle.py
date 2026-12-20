"""Experiment lifecycle on the pinned Linux filesystem, streamed over SSH."""
import ctypes
import errno
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
from pathlib import Path

if __package__:
    from .watch_outputs import frozen_experiments

KEEP = ("fig", "tab", "report")


def _folder(path, optional=False):
    if path.is_symlink() or (path.exists() and not path.is_dir()):
        raise ValueError(f"目录异常，已停止操作：{path.name}")
    if not path.exists() and not optional:
        raise ValueError("实验目录已变化，请刷新。")
    return path.exists()


def _unused(path):
    if path.is_symlink() or path.exists() or (
        path.parent.exists() and any(p.name.casefold() == path.name.casefold() for p in path.parent.iterdir())
    ):
        raise ValueError("存在同名目录，无法覆盖。请先核对实验和归档。")


def _idle(name, targets):
    # Never stop, detach or rename a user's process.
    if shutil.which("tmux"):
        result = subprocess.run(
            ["tmux", "list-panes", "-a", "-F", "#{session_name}\t#{pane_dead}"],
            text=True,
            capture_output=True,
            env=dict(os.environ, LC_ALL="C"),
            timeout=5,
        )
        if result.returncode and not any(
            s in result.stderr.lower() for s in ("no server running", "no such file or directory", "no sessions")
        ):
            raise ValueError("无法核实 tmux 状态，请稍后重试。")
        if name + "\t0" in result.stdout.splitlines():
            raise ValueError("同名 tmux 会话仍在运行，请先确认任务已结束。")
    roots = [str(p) for p in targets]

    def inside(path):
        return any(path == root or path.startswith(root + "/") for root in roots)

    if not Path("/proc").is_dir():
        return
    for pid in Path("/proc").iterdir():
        if not pid.name.isdecimal() or pid.name == str(os.getpid()):
            continue
        try:
            cwd = os.readlink(pid / "cwd")
            if inside(cwd):
                raise ValueError("仍有进程在实验目录中运行。")
            for arg in (pid / "cmdline").read_bytes().split(b"\0"):
                value = os.fsdecode(arg).split("=", 1)[-1]
                if "/" in value and inside(os.path.normpath(os.path.join(cwd, value))):
                    raise ValueError("仍有进程在使用实验路径。")
            for handle in (pid / "fd").iterdir():
                try:
                    if inside(os.readlink(handle)):
                        raise ValueError("仍有进程在使用实验文件。")
                except OSError:
                    continue
        except OSError:
            continue


def _move(src, dst):
    # Linux RENAME_NOREPLACE also protects empty destinations racing a restore.
    rename = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    if not rename or rename(-100, os.fsencode(src), -100, os.fsencode(dst), 1):
        err = ctypes.get_errno() if rename else errno.ENOSYS
        if err not in (errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP):
            raise OSError(err, os.strerror(err), str(src))
        # WSL DrvFS lacks renameat2 flags. Check again under the registry lock.
        _unused(dst)
        src.rename(dst)


def _stage_paths(code, out, relative):
    """Resolve one direct child across code, direct outputs and legacy modules."""
    parts = relative.split("/")
    if len(parts) != 1 or relative.casefold() in (*KEEP, "raw"):
        raise ValueError("请指定一级子实验名。")
    if any(
        not part
        or part.startswith((".", "__", "~"))
        or part.endswith((" ", "."))
        or part in ("node_modules", "venv")
        or part.casefold() == "raw"
        or any(c in part for c in "\\:\r\n\0")
        for part in parts
    ):
        raise ValueError("子实验路径无效。")
    bases = [code, out]
    # Legacy 2.5.0 compatibility: if outputs/<exp>/<mod>/<relative> also exists (when relative[0] is not itself a module), clean it too.
    if parts[0] not in KEEP and _folder(out, optional=True):
        for mod in (*KEEP, "raw"):
            if _folder(out / mod, optional=True):
                bases.append(out / mod)
    paths = []
    for base in bases:
        current = base
        if not _folder(current, optional=base != code):
            continue
        for part in parts:
            child = current / part
            if not _folder(child, optional=True):
                break
            if part not in {p.name for p in current.iterdir()}:
                raise ValueError("子实验名称大小写不一致，请检查目录。")
            current = child
        else:
            if current not in paths:
                paths.append(current)
    if not paths:
        raise ValueError("子实验已变化，请刷新。")
    return paths


def _delete_snapshot(root, paths):
    result = []
    for path in paths:
        st = path.lstat()
        count = total = 0
        latest = st.st_ctime_ns
        changes = 0
        stack = [path]
        while stack:
            with os.scandir(stack.pop()) as entries:
                for entry in entries:
                    if entry.is_symlink():
                        raise ValueError("待删除目录包含符号链接，请先核对。")
                    meta = entry.stat(follow_symlinks=False)
                    latest = max(latest, meta.st_ctime_ns)
                    changes += meta.st_ctime_ns + meta.st_mtime_ns
                    count += 1
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(entry.path)
                    else:
                        total += meta.st_size
        result.append(
            [
                path.relative_to(root).as_posix(),
                st.st_dev,
                st.st_ino,
                st.st_ctime_ns,
                st.st_mtime_ns,
                count,
                total,
                latest,
                changes,
            ]
        )
    return result


def _collect_raw_dirs(base):
    """Find every raw/ directory inside outputs/<exp>/ (top-level and nested subexperiments)."""
    found = []
    if not base.exists():
        return found
    stack = [base]
    while stack:
        current = stack.pop()
        for entry in sorted(current.iterdir()):
            if entry.is_symlink():
                raise ValueError("输出目录包含符号链接，已停止操作。")
            if entry.is_dir():
                if entry.name.casefold() == "raw":
                    found.append(entry)
                else:
                    stack.append(entry)
    return found


def _sync_leaf_index(root, action, name, target=""):
    """Keep .explore/index.json leaves consistent with confirmed rename or active deletion."""
    index_path = root / ".explore/index.json"
    if not index_path.is_file() or index_path.is_symlink():
        return
    data = json.loads(index_path.read_text(encoding="utf-8"))
    leaves = data.get("leaves")
    if not isinstance(leaves, dict) or name not in leaves:
        return
    entry = leaves.pop(name)
    if action == "delete_stage":
        prefixes = tuple(f"outputs/{name}/{mod}{target}/" for mod in ("", "fig/", "tab/", "report/"))
        filtered = [p for p in entry.get("evidence", []) if not p.startswith(prefixes)]
        if filtered == entry.get("evidence", []):
            return
        leaves[name] = dict(entry, evidence=filtered)
    if action == "rename" and target:
        old_prefix = f"outputs/{name}/"
        new_prefix = f"outputs/{target}/"
        if isinstance(entry, dict) and isinstance(entry.get("evidence"), list):
            entry = dict(
                entry,
                evidence=[
                    (new_prefix + item[len(old_prefix):] if isinstance(item, str) and item.startswith(old_prefix) else item)
                    for item in entry["evidence"]
                ],
            )
        leaves[target] = entry
    data["revision"] = secrets.token_hex(16)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=index_path.parent, prefix=".index-", delete=False) as tmp:
        temp = Path(tmp.name)
        json.dump(data, tmp, ensure_ascii=False, indent=2)
        tmp.flush()
        os.fsync(tmp.fileno())
    shutil.copymode(index_path, temp)
    os.replace(temp, index_path)


def _change(action, archive, saved, code, out, targets=()):
    archive.mkdir(mode=0o700, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".pending-", dir=archive))
    undo = []

    def move(src, dst):
        _move(src, dst)
        undo.append((_move, (dst, src)))

    def mkdir(path):
        path.mkdir()
        undo.append((path.rmdir, ()))

    try:
        if action == "delete_stage":
            for i, source in enumerate(reversed(targets)):
                move(source, stage / str(i))
        elif action == "restore":
            move(saved, stage / "saved")
            saved_members = {p.name for p in (stage / "saved").iterdir()}
            if saved_members == {"code", "outputs"}:
                move(stage / "saved/outputs", out)
                if not (out / "raw").exists():
                    mkdir(out / "raw")
            else:
                # Legacy 2.5.0 archive format: .archive/<exp>/{code,fig,tab,report}/
                mkdir(out)
                mkdir(out / "raw")
                for mod in KEEP:
                    move(stage / "saved" / mod, out / mod)
            move(stage / "saved/code", code)
        elif action == "delete_archive":
            move(saved, stage / "saved")
        else:
            move(code, stage / "code")
            if out.exists():
                move(out, stage / "outputs")
            if action == "archive":
                bundle = stage / "bundle"
                mkdir(bundle)
                move(stage / "code", bundle / "code")
                if (stage / "outputs").exists():
                    # Detach every raw/ directory into stage/discard-* before moving retained outputs.
                    raw_stage = stage / "raw_discard"
                    mkdir(raw_stage)
                    for idx, raw_dir in enumerate(_collect_raw_dirs(stage / "outputs")):
                        move(raw_dir, raw_stage / str(idx))
                    move(stage / "outputs", bundle / "outputs")
                else:
                    mkdir(bundle / "outputs")
                move(bundle, saved)
    except Exception:
        try:
            for func, args in reversed(undo):
                func(*args)
            stage.rmdir()
        except Exception as error:
            raise ValueError(f"未完全回退，请人工核对 .archive/{stage.name}。") from error
        raise
    # Only purge after all reversible moves have succeeded.
    try:
        if action == "restore":
            (stage / "saved").rmdir()
            stage.rmdir()
        else:
            shutil.rmtree(stage)
    except OSError as error:
        raise ValueError(f"目录已移动，清理未完成，请核对 .archive/{stage.name}。") from error


def lifecycle(request, args, registry_path, registry):
    import fcntl

    fd = os.open(registry_path.parent, os.O_RDONLY)
    project = None
    try:
        project = os.open(".", os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(project, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("正在处理其他工作区操作，请稍后重试。") from error
        roots = registry("list_workspaces", {})["workspaces"]
        root = Path.cwd()
        if roots.get(args["id"]) != str(root) or args["workspace"] != str(root):
            raise ValueError("请重新打开已注册的工作区。")
        archive = root / ".archive"
        exists = _folder(archive, optional=True)
        entries = list(archive.iterdir()) if exists else []
        frozen = frozen_experiments()
        if request == "archive_list":
            return {
                "archives": sorted(
                    p.name
                    for p in entries
                    if not p.name.startswith(".") and not p.is_symlink() and p.is_dir() and p.name.casefold() not in frozen
                ),
                "pending": any(p.name.startswith(".pending-") for p in entries),
            }
        name, action = args["experiment"], args["action"]
        if action not in ("rename", "delete_stage") and "target" in args:
            raise ValueError("请重新确认实验范围。")
        if name.casefold() in frozen or (action == "rename" and args.get("target", "").casefold() in frozen):
            raise ValueError("历史实验只读，请在当前主线中使用新名称。")
        if (
            not re.fullmatch(r"[\w][\w .-]*", name)
            or name.startswith("__")
            or name.endswith((" ", "."))
            or action not in ("archive", "restore", "delete", "delete_archive", "rename", "delete_stage")
        ):
            raise ValueError("无效的实验名称或操作。")
        code, out, saved = root / "experiments" / name, root / "outputs" / name, archive / name
        _folder(code.parent)
        _folder(out.parent, optional=action in ("delete", "delete_stage", "archive"))
        if action in ("delete", "delete_stage") and name not in {p.name for p in code.parent.iterdir()}:
            raise ValueError("实验名不匹配，请刷新。")
        if action in ("delete", "delete_stage") and _folder(out, optional=True) and name not in {
            p.name for p in out.parent.iterdir()
        }:
            raise ValueError("输出目录名称不匹配，请刷新。")
        if action == "rename":
            target = args["target"]
            if not re.fullmatch(r"\w[\w -]{0,79}", target) or target.startswith("__") or target.endswith(" "):
                raise ValueError("无效的新实验名。")
            for parent in (code.parent, out.parent, archive):
                if parent.exists():
                    _unused(parent / target)
            _idle(target, [code.parent / target, out.parent / target])
        if action == "delete_stage":
            _folder(code)
            paths = _stage_paths(code, out, args.get("target", ""))
        elif action in ("restore", "delete_archive"):
            _folder(saved)
            members = {p.name for p in saved.iterdir()} if saved.is_dir() else set()
            if name not in {p.name for p in entries} or members not in ({"code", "outputs"}, {"code", *KEEP}):
                raise ValueError("归档结构异常，请先核对。")
            paths = [saved, *(saved / k for k in sorted(members))]
            if action == "restore":
                _unused(code)
                if out.parent.exists():
                    _unused(out)
        else:
            _folder(code)
            if name not in {p.name for p in code.parent.iterdir()}:
                raise ValueError("实验名已变化，请刷新。")
            if exists and action == "archive":
                _unused(saved)
            paths = [code]
            if _folder(out, optional=True):
                for entry in sorted(out.iterdir()):
                    if entry.is_symlink():
                        raise ValueError("输出目录包含符号链接，请先核对。")
                paths.append(out)
                paths.extend([p for p in sorted(out.iterdir()) if p.is_dir()])
        for p in paths:
            _folder(p)
        if any(os.path.ismount(p) for p in (code.parent, out.parent, archive) if p.exists()):
            raise ValueError("实验目录跨越挂载点，已停止操作。")
        if Path("/proc/self/mountinfo").is_file():
            for line in Path("/proc/self/mountinfo").read_text().splitlines():
                mount = Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4]))
                if any(p == mount or p in mount.parents for p in (code, out, saved, *paths)):
                    raise ValueError("实验包含挂载目录，已停止操作。")
        for path in roots.values():
            other = Path(path).resolve()
            if any(other == p or p in other.parents for p in (code, out, archive)):
                raise ValueError("目标目录包含其他已注册工作区，已停止操作。")
        active = paths if action == "delete_stage" else [saved] if action == "delete_archive" else [code, out, saved]
        _idle(name, active)
        revision = []
        for p in paths:
            st = p.lstat()
            revision.append([str(p.relative_to(root)), st.st_dev, st.st_ino, st.st_ctime_ns, st.st_mtime_ns])
        if action in ("delete", "delete_archive", "delete_stage"):
            targets = (
                paths
                if action == "delete_stage"
                else [saved]
                if action == "delete_archive"
                else [p for p in (code, out) if p.exists()]
            )
            revision = _delete_snapshot(root, targets)
        if request == "experiment_prepare":
            return {"revision": revision}
        if request != "experiment_confirm" or revision != args.get("revision"):
            raise ValueError("实验已变化，请重新确认。")
        if action == "rename":
            moved = out.exists()
            if moved:
                _move(out, out.parent / target)
            try:
                _move(code, code.parent / target)
            except Exception:
                if moved:
                    _move(out.parent / target, out)
                raise
            _sync_leaf_index(root, "rename", name, target)
            return dict(action=action, experiment=name, target=target)
        if action == "restore" and not out.parent.exists():
            out.parent.mkdir(parents=True, exist_ok=True)
        _change(action, archive, saved, code, out, paths)
        if action == "delete":
            _sync_leaf_index(root, "delete", name)
        if action == "delete_stage":
            _sync_leaf_index(root, action, name, args["target"])
            return dict(action=action, experiment=name, target=args["target"])
        return {"action": action, "experiment": name}
    finally:
        if project is not None:
            os.close(project)
        os.close(fd)
