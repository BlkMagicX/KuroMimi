"""Experiment lifecycle on the pinned Linux filesystem, streamed over SSH."""
import ctypes
import errno
import os
import re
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
    if path.is_symlink() or path.exists() or any(
        p.name.casefold() == path.name.casefold() for p in path.parent.iterdir()
    ):
        raise ValueError("存在同名目录，无法覆盖。请先核对实验和归档。")


def _idle(name, targets):
    # Never stop, detach or rename a user's process.
    if shutil.which("tmux"):
        result = subprocess.run(["tmux", "list-panes", "-a", "-F",
            "#{session_name}\t#{pane_dead}"], text=True, capture_output=True,
            env=dict(os.environ, LC_ALL="C"), timeout=5)
        if result.returncode and not any(s in result.stderr.lower() for s in
                ("no server running", "no such file or directory", "no sessions")):
            raise ValueError("无法核实 tmux 状态，请稍后重试。")
        if name + "\t0" in result.stdout.splitlines():
            raise ValueError("同名 tmux 会话仍在运行，请先确认任务已结束。")
    roots = [str(p) for p in targets]
    def inside(path):
        return any(path == root or path.startswith(root + "/") for root in roots)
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
            # A process may have exited or belong to another user.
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


def _change(action, archive, saved, code, out):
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
        if action == "restore":
            move(saved, stage / "saved")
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
                for mod in KEEP:
                    src = stage / "outputs" / mod
                    if src.exists():
                        move(src, bundle / mod)
                    else:
                        mkdir(bundle / mod)
                if (stage / "outputs").exists() and any(
                        p.name != "raw" for p in (stage / "outputs").iterdir()):
                    raise ValueError("输出目录已变化，请重新核对。")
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
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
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
            return {"archives": sorted(p.name for p in entries if not p.name.startswith(".")
                    and not p.is_symlink() and p.is_dir() and p.name.casefold() not in frozen),
                    "pending": any(p.name.startswith(".pending-") for p in entries)}
        name, action = args["experiment"], args["action"]
        if name.casefold() in frozen or args.get("target","").casefold() in frozen:
            raise ValueError("历史实验只读，请在当前主线中使用新名称。")
        if (not re.fullmatch(r"[\w][\w .-]*", name) or name.startswith("__")
                or name.endswith((" ", ".")) or action not in
                ("archive", "restore", "delete", "delete_archive", "rename")):
            raise ValueError("无效的实验名称或操作。")
        code, out, saved = root / "experiments" / name, root / "outputs" / name, archive / name
        _folder(code.parent)
        _folder(out.parent)
        if action=="rename":
            target=args["target"]
            if not re.fullmatch(r"\w[\w -]{0,79}",target) or target.startswith("__") or target.endswith(" "):
                raise ValueError("无效的新实验名。")
            for parent in (code.parent,out.parent,archive):
                if parent.exists():
                    _unused(parent/target)
            _idle(target,[code.parent/target,out.parent/target])
        if action in ("restore", "delete_archive"):
            _folder(saved)
            if name not in {p.name for p in entries} or {p.name for p in saved.iterdir()} != {"code", *KEEP}:
                raise ValueError("归档结构异常，请先核对。")
            paths = [saved, *(saved / k for k in ("code", *KEEP))]
            if action == "restore":
                _unused(code)
                _unused(out)
        else:
            _folder(code)
            if name not in {p.name for p in code.parent.iterdir()}:
                raise ValueError("实验名已变化，请刷新。")
            if exists and action == "archive":
                _unused(saved)
            paths = [code]
            if _folder(out, optional=True):
                if any(p.name not in ("raw", *KEEP) for p in out.iterdir()):
                    raise ValueError("输出目录含非标准文件或目录，请先核对。")
                paths.extend([out, *sorted(out.iterdir())])
        for p in paths:
            _folder(p)
        # Include the three boundaries, even when the target is currently absent.
        if any(os.path.ismount(p) for p in (code.parent, out.parent, archive)):
            raise ValueError("实验目录跨越挂载点，已停止操作。")
        # Refuse nested mounts, including bind mounts on the same filesystem.
        for line in Path("/proc/self/mountinfo").read_text().splitlines():
            mount = Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4]))
            if any(p == mount or p in mount.parents for p in paths):
                raise ValueError("实验包含挂载目录，已停止操作。")
        for path in roots.values():
            other = Path(path).resolve()
            if any(other == p or p in other.parents for p in (code, out, archive)):
                raise ValueError("目标目录包含其他已注册工作区，已停止操作。")
        _idle(name, [saved] if action == "delete_archive" else [code, out, saved])
        revision = []
        for p in paths:
            st = p.lstat()
            revision.append([str(p.relative_to(root)), st.st_dev, st.st_ino, st.st_ctime_ns, st.st_mtime_ns])
        if request == "experiment_prepare":
            return {"revision": revision}
        if request != "experiment_confirm" or revision != args.get("revision"):
            raise ValueError("实验已变化，请重新确认。")
        if action=="rename":
            # Expose the new experiment only after its complete output tree is in place.
            moved=out.exists()
            if moved:
                _move(out,out.parent/target)
            try:
                _move(code,code.parent/target)
            except Exception:
                if moved:
                    _move(out.parent/target,out)
                raise
            return dict(action=action,experiment=name,target=target)
        _change(action, archive, saved, code, out)
        return {"action": action, "experiment": name}
    finally:
        os.close(fd)
