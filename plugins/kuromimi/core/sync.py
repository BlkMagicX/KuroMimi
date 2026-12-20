"""Pull published experiment modules from a KuroMimi server to the local desktop."""

from contextlib import contextmanager
from . import windows
import json
import os
import plistlib
import re
import shlex
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path, PurePosixPath
from urllib.parse import quote

MODULES = ("fig", "tab", "report")
EXTENSIONS = {
    "fig": {".pdf", ".png", ".svg", ".jpg", ".jpeg", ".eps", ".tif", ".tiff", ".webp"},
    "tab": {".csv", ".json", ".jsonl"},
    "report": {".json", ".jsonl", ".md", ".markdown", ".pdf", ".html", ".htm", ".txt", ".docx", ".tex", ".rst", ".ipynb"},
}
ALL_EXTENSIONS = set().union(*EXTENSIONS.values())


def configure(parser):
    p = parser.add_parser("sync", help="Pull published results to this computer")
    p.add_argument("experiment", nargs="?")
    p.add_argument("module", choices=MODULES, nargs="?")
    modes = p.add_mutually_exclusive_group()
    modes.add_argument(
        "--enable", action="store_true", help="Watch registered workspace changes on this computer"
    )
    modes.add_argument("--watch", action="store_true", help="Watch changes in the foreground")
    modes.add_argument(
        "--disable", action="store_true", help="Stop automatic sync without deleting any results"
    )
    modes.add_argument("--dry-run", action="store_true", help="List the files rsync would update")


def schedule(root, server, workspace, disable):
    # The same OS task identity and lock are used by both desktop adapters.
    with transfer_lock(root):
        return _schedule(root, server, workspace, disable)


def _schedule(root, server, workspace, disable):
    if sys.platform == "win32":
        return windows.schedule(root, server, workspace, disable)
    prefix = "local.kuromimi.outputs." + server + "."
    label = prefix + quote(str(workspace), safe="")
    path = Path.home() / "Library/LaunchAgents" / (label + ".plist")
    path.parent.mkdir(exist_ok=True, parents=True)
    entries = [root / folder / "plugins/kuromimi/cli.py" for folder in ("clients/codex","clients/antigravity")]
    entries.append(Path(__file__).resolve().parents[1] / "cli.py")
    entry = next(p for p in entries if p.is_file())
    cmd = [
        "/usr/bin/python3",
        "-B",
        str(entry),
        "--server",
        server,
        "--workspace",
        str(workspace),
        "sync",
    ]
    domain = "gui/" + str(os.getuid())
    # Replace only an older job pinned to this exact server and path.
    old = path.with_name(prefix + workspace.name + ".plist")
    for job_path in (old, path):
        if not job_path.exists():
            continue
        spec = plistlib.loads(job_path.read_bytes())
        allowed = [cmd[:2]+[str(p)]+cmd[3:]+suffix for p in entries for suffix in ([],["--watch"])]
        if spec.get("ProgramArguments") not in allowed:
            if job_path == old:
                continue
            raise ValueError("This launch agent belongs to another workspace")
        service = domain + "/" + job_path.stem
        if subprocess.run(["launchctl", "print", service], capture_output=True).returncode == 0:
            subprocess.run(["launchctl", "bootout", service], check=True)
        job_path.unlink()
    if disable:
        print("Automatic sync disabled for", workspace)
        return
    job = dict(
        Label=label,
        ProgramArguments=cmd + ["--watch"],
        RunAtLoad=True,
        KeepAlive={"SuccessfulExit": False},
        ThrottleInterval=20,
        StandardErrorPath=str(root / "private" / (label + ".log")),
    )
    with path.open("xb") as stream:
        plistlib.dump(job, stream)
    subprocess.run(["launchctl", "bootstrap", domain, str(path)], check=True)
    print("Event-driven sync enabled for", workspace)


def save(path, value):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(value, f)
    os.replace(f.name, path)


def pull(args, root, server, profile, editor_host):
    if not args.watch:
        return _pull(args, root, server, profile, editor_host)
    # A direct CLI invocation and the OS scheduler can race. Only the owner
    # opens a stream. Process exit (including a crash) releases this lock.
    from .panels import try_lock
    import uuid
    name=uuid.uuid5(uuid.NAMESPACE_URL,server+":"+str(profile["project"])).hex
    with try_lock(root/"cache"/("watch-"+name+".lock")) as active:
        return _pull(args, root, server, profile, editor_host) if active else 0


def _pull(args, root, server, profile, editor_host):
    if sys.platform not in ("darwin","win32"):
        raise ValueError("Use macOS or Windows to receive published outputs")
    workspace = PurePosixPath(profile["project"])
    if (
        not workspace.is_absolute()
        or not workspace.name
        or ".." in workspace.parts
        or any(c in str(workspace) for c in "\r\n")
    ):
        raise ValueError("Choose an absolute project workspace")
    if args.experiment is not None and (
        not args.experiment or "/" in args.experiment or args.experiment.startswith(".")
    ):
        raise ValueError("Choose one experiment directory name")
    if (args.enable or args.disable or args.watch) and args.experiment is not None:
        raise ValueError("Automatic sync applies to the pinned workspace")
    if args.disable:
        schedule(root, server, workspace, True)
        return 0
    from .transport import endpoint
    client = endpoint(server,workspace)
    if client:
        return client.pull(args,root,server,workspace)
    host = profile["alias"]
    if profile.get("transport", "windows-wsl") == "windows-wsl":
        host = "kuromimi-wsl." + server
        if not (root / "private/vscode" / (server + ".conf")).is_file():
            host = editor_host()
    ssh = ["ssh", "-T", "-F", str(root / "private/ssh_config"), "-o", "BatchMode=yes", "-o", "ConnectTimeout=12"]
    watcher = (Path(__file__).with_name("watch_outputs.py")).read_text(encoding="utf-8")
    command = shlex.join(
        [
            "python3",
            "-I",
            "-B",
            "-c",
            watcher,
            str(workspace),
            "watch" if args.watch else "list",
            args.experiment or "",
            args.module or "",
        ]
    )
    with subprocess.Popen(ssh + [host, command], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        try:
            for line in proc.stdout:
                packet = json.loads(line)
                if "error" in packet:
                    if not args.watch:
                        raise ValueError(packet["error"])
                    # A revoked registration stops launchd retries.
                    print(packet["error"], file=sys.stderr)
                    return 0
                key = packet["id"]
                if not re.fullmatch(r"[\w-]+", key):
                    raise ValueError("Invalid workspace ID")
                if args.enable:
                    check_identity(root, server, workspace, key)
                    schedule(root, server, workspace, False)
                    return 0
                args.partial = args.watch and packet.get("partial", False)
                args.removed = packet.get("removed", [])
                transfer(args, root, server, workspace, key, ssh, host, packet["units"])
                if not args.watch:
                    return 0
            raise ValueError("Remote output stream disconnected")
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                proc.terminate()


def workspace_dir(root, server, key):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", server) or not re.fullmatch(r"[\w-]+", key or ""):
        raise ValueError("请先注册当前工作区")
    if sys.platform == "win32":
        windows.validate_part(server)
        windows.validate_part(key)
    folder = root / "workspaces" / server / key
    if folder.resolve() != folder:
        raise ValueError("同步目录不能使用链接")
    return folder


def check_identity(root, server, workspace, key):
    source = root / "private" / ("sync-" + server + "-" + key + ".json")
    identity = dict(server=server, workspace=str(workspace))
    if source.exists() and json.loads(source.read_text()) != identity:
        raise ValueError("This local output directory already belongs to a different workspace")
    return source, identity


def local_name(value):
    return unicodedata.normalize("NFC", value).casefold()


def exclusions(root, server, workspace, key):
    source, identity = check_identity(root, server, workspace, key)
    path = source.with_suffix(".excluded.json")
    if path.is_symlink() or source.is_symlink():
        raise ValueError("同步设置不能使用符号链接")
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    if data.get("scope") != identity or not isinstance(data.get("names"), list):
        raise ValueError("本地排除列表与当前工作区不匹配")
    return data["names"]


@contextmanager
def transfer_lock(root):
    if sys.platform == "win32":
        import msvcrt
        with (root / "private/sync.lock").open("a+b") as lock:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
            try:
                yield
            finally:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fd = os.open(root / "private", os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)


def mac_trash(path):
    # Use the operating system's Trash. Never fall back to permanent deletion.
    script = """ObjC.import('Foundation')
function run(args) {
    const url = $.NSURL.fileURLWithPath(args[0]);
    if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url, null, null))
        throw Error('Trash unavailable');
}"""
    subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", script, "--", str(path)],
                   check=True, capture_output=True)


def change_local_copy(root, server, workspace, key, name, remove):
    """Serialize removing a local copy with foreground and automatic pulls."""
    if sys.platform not in ("darwin", "win32"):
        raise ValueError("本地副本仅适用于 macOS 和 Windows")
    if sys.platform == "win32":
        windows.validate_part(name)
        windows.validate_part(key)
        windows.validate_part(server)
    if (not re.fullmatch(r"[\w-]+", key) or not name or name.startswith(".")
            or any(c in name for c in "/\\\0\r\n") or not workspace.startswith("/") or workspace == "/"):
        raise ValueError("无效的本地同步位置")
    with transfer_lock(root):
        source, identity = check_identity(root, server, workspace, key)
        names = exclusions(root, server, workspace, key)
        config = source.with_suffix(".excluded.json")
        dest = workspace_dir(root, server, key) / "outputs" / name
        if dest.resolve() != dest or dest.is_symlink() or dest.is_mount():
            raise ValueError("不能操作链接或挂载目录")
        if dest.exists() and (not source.exists() or not dest.is_dir()
                              or name not in os.listdir(dest.parent)):
            raise ValueError("无法核实本地实验文件夹的归属")
        others = [n for n in names if local_name(n) != local_name(name)]
        if not remove:
            save(config, dict(scope=identity, names=others))
            return dict(excluded=others, trashed=False)
        if len(others) != len(names):
            return dict(excluded=names, trashed=False)
        updated = sorted(others + [name])
        save(config, dict(scope=identity, names=updated))
        exists = dest.exists()
        try:
            if exists:
                (windows.recycle if sys.platform == "win32" else mac_trash)(dest)
        except Exception as error:
            save(config, dict(scope=identity, names=names))
            raise ValueError("无法移除本地副本，已恢复原同步设置。") from error
        return dict(excluded=updated, trashed=exists)


def _mirror_targets(root, scope):
    """Resolve only the confirmed experiment, never the project or a chat directory."""
    server, ws, key, name = (scope[k] for k in ("server", "workspace", "id", "experiment"))
    action = scope["action"]
    if action not in ("delete", "delete_stage") or ("target" in scope) != (action == "delete_stage"):
        raise ValueError("删除范围不明确。")
    parts = scope["target"].split("/") if action == "delete_stage" else []
    if parts and (len(parts) != 1 or parts[0].casefold() in ("raw", *MODULES)):
        raise ValueError("请指定一级子实验名。")
    for part in (name, *parts):
        if not part or part.startswith(".") or any(c in part for c in "/\\:\0\r\n"):
            raise ValueError("无效的实验路径。")
        if sys.platform == "win32":
            windows.validate_part(part)
    source, identity = check_identity(root, server, ws, key)
    excluded = exclusions(root, server, ws, key)
    cache = source.with_suffix(".files.json")
    if cache.is_symlink() or (cache.exists() and not cache.is_file()):
        raise ValueError("同步索引异常，请先核对。")
    base = workspace_dir(root, server, key)
    if parts:
        prefixes = [(name, *parts)]
        if parts[0] not in MODULES:
            prefixes.extend((name, module, *parts) for module in MODULES)
    else:
        prefixes = [(name,)]
    targets = {}
    for prefix in prefixes:
        path = base
        for part in ("outputs", *prefix):
            path /= part
            if path.is_symlink() or path.resolve() != path or path.is_mount():
                raise ValueError("本地同步目录含链接或挂载点，已停止删除。")
            if not path.exists():
                break
            if not path.is_dir() or not any(unicodedata.normalize("NFC", n) == unicodedata.normalize("NFC", part)
                                           for n in os.listdir(path.parent)):
                raise ValueError("本地目录与实验路径不一致，已停止删除。")
        else:
            if not source.is_file():
                raise ValueError("无法核实本地同步目录的归属，已停止删除。")
            st = path.stat()
            targets[path] = (st.st_dev, st.st_ino, st.st_mtime_ns)
    return targets, source, identity, excluded, tuple("/".join(p)+"/" for p in prefixes)


def deletion_preview(root, scope):
    with transfer_lock(root):
        return _mirror_targets(root, scope)[0]


def delete_with_mirror(root, scope, expected, commit):
    """Share the pull lock across both hosts. Only a verified server success permits local cleanup."""
    with transfer_lock(root):
        targets, source, identity, excluded, prefixes = _mirror_targets(root, scope)
        if targets != expected:
            raise ValueError("本地同步目录已变化，请重新确认。")
        cache = source.with_suffix(".files.json")
        before = json.loads(cache.read_text()) if cache.exists() else {}
        after = {k:v for k,v in before.items() if not k.startswith(prefixes)}
        result = commit()
        if any(result.get(k) != scope.get(k) for k in ("action", "experiment", "target")):
            raise ValueError("服务器未确认删除范围，本地副本已保留。")
        try:
            if _mirror_targets(root, scope)[0] != targets:
                raise ValueError("同步目录已变化")
            for path in targets:
                (windows.recycle if sys.platform == "win32" else mac_trash)(path)
                if path.exists() or path.is_symlink():
                    raise OSError("本地副本仍存在")
            if before != after:
                save(cache, after)
            if scope["action"] == "delete" and scope["experiment"] in excluded:
                excluded = [n for n in excluded if n != scope["experiment"]]
                save(source.with_suffix(".excluded.json"), dict(scope=identity, names=excluded))
        except Exception:
            # The server operation cannot be retried as though it had failed.
            return dict(result, localWarning="服务器已删除，但本地清理未完成。请检查同步目录和文件占用。")
        return dict(result, excluded=excluded, trashed=bool(targets))


def transfer(args, root, server, workspace, key, ssh, host, units=None, *, since=None):
    dest = workspace_dir(root, server, key) / "outputs"
    with transfer_lock(root):
        # Do not queue an old index behind a confirmed deletion and recreate its folders.
        if host is None and units is None:
            packet = ssh.inventory(experiment=args.experiment, module=args.module, since=since)
            args.partial, args.removed = packet["partial"], packet["removed"]
            units, since = packet["units"], packet["rev"]
        if not units and args.experiment:
            raise ValueError("No matching published modules. Check the experiment and run layout audit.")
        update(args, root, server, workspace, key, ssh, host, units, dest)
        return since


def plan(args, root, server, workspace, key, units, dest):
    source, identity = check_identity(root, server, workspace, key)
    cache = source.with_suffix(".files.json")
    previous = json.loads(cache.read_text()) if cache.exists() and source.exists() else {}
    excluded = {local_name(n) for n in exclusions(root, server, workspace, key)}
    if args.experiment and local_name(args.experiment) in excluded:
        raise ValueError("该实验已关闭本地同步，请先在实验页恢复同步。")
    current = {} if not args.experiment else dict(previous)
    if getattr(args, "partial", False):
        touched = set(units).union(args.removed)
        current = {
            k: v
            for k, v in previous.items()
            if k.split("/", 1)[0] not in touched and "/".join(k.split("/", 2)[:2]) not in touched
        }

    def safe_dir(p):
        if sys.platform == "win32" and (p.resolve() != p or not p.is_relative_to(dest)):
            raise ValueError("无效的本地同步目录。")
        for node in [p, *p.parents]:
            if node == root:
                break
            if node.is_symlink():
                raise ValueError("Refusing linked local directory: " + str(node))

    files = []
    folders = []
    skipped = 0
    seen = set()
    for unit, entries in units.items():
        parts = PurePosixPath(unit).parts
        legacy_mod = len(parts) == 2 and parts[1] in MODULES
        if (
            len(parts) not in (1, 2)
            or (len(parts) == 2 and not legacy_mod)
            or parts[0].startswith(".")
            or parts[0] == "/"
            or (args.experiment and parts[0] != args.experiment)
            or (legacy_mod and args.module and parts[1] != args.module)
        ):
            raise ValueError("Unexpected experiment unit")
        if local_name(parts[0]) in excluded:
            continue
        if sys.platform == "win32":
            for part in (server, key, *parts):
                windows.validate_part(part)
        folder = dest.joinpath(*parts)
        safe_dir(folder)
        folders.append(folder)
        allowed = EXTENSIONS[args.module] if args.module else (EXTENSIONS[parts[1]] if legacy_mod else ALL_EXTENSIONS)
        min_len = 3 if legacy_mod else 2
        for item, meta in entries.items():
            rel = PurePosixPath(item)
            if (
                len(rel.parts) < min_len
                or rel.parts[: len(parts)] != parts
                or any(
                    p.startswith((".", "~")) or p.casefold() in ("raw", "__pycache__")
                    for p in rel.parts[len(parts) :]
                )
                or rel.suffix.lower() not in allowed
                or rel.name.lower().endswith((".tmp.csv", ".partial.csv", ".tmp", ".partial"))
            ):
                skipped += 1
                continue
            if sys.platform == "win32":
                for part in rel.parts:
                    windows.validate_part(part)
            if str(rel).casefold() in seen:
                raise ValueError("Ambiguous local file names: " + item)
            seen.add(str(rel).casefold())
            safe_dir(dest / rel)
            local = dest / rel
            current[item] = meta
            if local.is_file():
                stat = local.stat()
                if (
                    stat.st_size == meta[0]
                    and int(stat.st_mtime) == meta[1] // 10**9
                    and (previous.get(item, meta) == meta or (meta[3]==0 and previous.get(item,[])[:2]==meta[:2]))
                ):
                    continue
            files.append(str(rel))
    return source, identity, cache, previous, current, folders, files, seen, skipped


@contextmanager
def recording(root, server, workspace, enabled=True):
    # Called only after selecting changed files under the shared transfer lock.
    if not enabled:
        yield
        return
    marker = root / "private/transfer.json"
    save(marker, dict(server=server, workspace=str(workspace)))
    try:
        yield
    finally:
        marker.unlink(missing_ok=True)


def transferring(root, server, workspace):
    marker = root / "private/transfer.json"
    try:
        if marker.is_symlink() or json.loads(marker.read_bytes()) != dict(server=server, workspace=workspace):
            return False
        # A crashed process releases its lock even if the marker survives.
        if sys.platform == "win32":
            import msvcrt
            with (root / "private/sync.lock").open("r+b") as stream:
                try:
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                except OSError:
                    return True
        else:
            import fcntl
            fd = os.open(root / "private", os.O_RDONLY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
            finally:
                os.close(fd)
    except (OSError, ValueError):
        pass
    return False


def update(args, root, server, workspace, key, ssh, host, units, dest):
    source, identity, cache, previous, current, folders, files, seen, skipped = plan(
        args, root, server, workspace, key, units, dest
    )
    if not args.dry_run:
        if not source.exists():
            save(source, identity)
        for folder in folders:
            folder.mkdir(parents=True, exist_ok=True)
    with recording(root, server, workspace, files and not args.dry_run):
        if files and host is None:
            if not args.dry_run:
                ssh.download(dest, files, current)
        elif files and sys.platform == "win32":
            if not args.dry_run:
                windows.download(ssh, host, workspace, key, dest, files, current)
        elif files:
            cmd = [
                "/usr/bin/rsync",
                "-tRI",
                "--itemize-changes",
                "--from0",
                "--files-from=-",
                "-e",
                shlex.join(ssh),
                "--timeout=120",
            ]
            if args.dry_run:
                cmd.append("--dry-run")
            cmd += [host + ":" + shlex.quote(str(workspace / "outputs") + "/"), str(dest) + "/"]
            subprocess.run(cmd, input=b"".join(os.fsencode(f) + b"\0" for f in files), check=True)
    if not args.dry_run and current != previous:
        save(cache, current)
    print(
        f"{len(units)} units, {len(seen)} eligible, {len(files)} updates, {skipped} excluded. Destination {dest}",
        flush=True,
    )
