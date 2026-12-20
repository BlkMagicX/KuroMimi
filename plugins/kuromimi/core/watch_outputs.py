"""Remote KuroMimi output inventory and native filesystem notifications over SSH."""

import base64
import ctypes
import json
import os
import re
import select
import struct
import stat
import subprocess
import sys
import time
from pathlib import Path

REGISTRY = Path.home() / ".local/share/kuromimi/workspaces.json"
CONCLUSION_LABELS = ("support", "refute", "anomaly")
MODULES = ("fig", "tab", "report")
KIND_EXTENSIONS = {
    "fig": {".pdf", ".png", ".svg", ".jpg", ".jpeg", ".eps", ".tif", ".tiff", ".webp"},
    "tab": {".csv", ".json", ".jsonl"},
    "report": {".json", ".jsonl", ".md", ".markdown", ".pdf", ".html", ".htm", ".txt", ".docx", ".tex", ".rst", ".ipynb"},
}
SYNC_EXTENSIONS = set().union(*KIND_EXTENSIONS.values())


def registration():
    try:
        roots = {}
        data = json.loads(REGISTRY.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError
        for key, value in data.items():
            if not (
                re.fullmatch(r"[\w-]+", key) and isinstance(value, str) and Path(value).is_absolute()
            ):
                raise ValueError
            path = Path(value).resolve(strict=True)
            if path == Path("/") or not path.is_dir() or path in roots:
                raise ValueError
            roots[path] = key
        return roots[Path.cwd()]
    except (KeyError, ValueError, OSError, RuntimeError):
        print(json.dumps({"error": "Workspace not registered or invalid KuroMimi registry"}), flush=True)
        raise SystemExit(0)


def directory(p):
    if p.name.startswith("."):
        return False
    try:
        return stat.S_ISDIR(p.lstat().st_mode)
    except (FileNotFoundError, NotADirectoryError):
        return False


def all_experiments():
    """Only direct physical experiment directories define an experiment."""
    root = Path("experiments")
    if not directory(root):
        return []
    # DrvFS often supplies the file type with the directory listing.
    with os.scandir(root) as entries:
        return sorted(p.name for p in entries
                      if not p.name.startswith((".", "__")) and p.is_dir(follow_symlinks=False))


# Workspace ownership is independent of mainline editions.
EXPERIMENT_WRITES = frozenset({
    "explore_conclusion_save", "explore_leaf_save", "experiment_prepare", "experiment_confirm",
    "occam_ensure", "occam_apply", "start_experiment", "resume_experiment", "stop_experiment",
})
WORKSPACE_WRITES = EXPERIMENT_WRITES | {
    "explore_goal_save", "access_check", "register_workspace", "unregister_workspace",
}


WORKSPACE_READS = frozenset({
    "explore_documents","explore_chat","explore_conclusion_read","explore_read","explore_files",
    "published_preview","published_inventory","review_text","review_inventory","list_files","read_file",
    "search_files","monitor_frame","gpu_status","dashboard","list_sessions","terminal_output",
    "archive_list","occam_scan","experiment_status","read_check",
})


def device_role(data, device):
    if device and device in data["devices"]:
        return "full"
    if device and data.get("members", {}).get(device, {}).get("role") == "experiment":
        return "experiment"
    if data.get("admin") and device not in data.get("members",{}):
        return "pending"
    return "read"


def access_file(key):
    if not re.fullmatch(r"[\w-]+",key):
        raise ValueError("Invalid workspace id")
    pointer=REGISTRY.parent/"access-root"
    base=Path(pointer.read_text().strip()) if pointer.exists() else REGISTRY.parent/"access"
    if not base.is_absolute():
        raise ValueError("Invalid workspace access path")
    return base/(key+".json")


from contextlib import contextmanager

@contextmanager
def access_guard(key):
    lock=access_file(key).with_name("."+key+".lock")
    lock.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError:
        raise ValueError("权限正在更新，请稍后重试。") from None
    try:
        yield
    finally:
        lock.rmdir()


def store_access(key,record):
    import tempfile
    target=access_file(key)
    target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile("w",dir=target.parent,delete=False) as tmp:
        json.dump(record,tmp)
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        os.replace(tmp.name,target)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def activity_receipt(actor, action, name, target="", registry=None):
    """Queue only metadata on the server after a verified, successful mutation."""
    import base64, hashlib, json, os, secrets, sys, time
    from pathlib import Path
    def digest(text):
        return base64.urlsafe_b64encode(hashlib.sha256(text.encode()).digest()).decode().rstrip("=")
    registry = registry or Path.home()/".local/share/kuromimi/workspaces.json"
    try:
        if not actor or not registry.is_file():
            return
        ws = str(Path.cwd())
        key = next((k for k,v in json.loads(registry.read_bytes()).items() if v==ws), None)
        if not key or Path(key).name!=key:
            return
        pointer=registry.parent/"access-root"
        base=Path(pointer.read_text().strip()) if pointer.exists() else registry.parent/"access"
        if not base.is_absolute() or base.is_relative_to(Path.cwd()):
            return
        acl=json.loads((base/(key+".json")).read_bytes())
        if acl["workspace"]!=ws or acl["id"]!=key:
            return
        if actor!=acl["admin"] and acl["members"].get(actor,{}).get("role") not in ("full","experiment"):
            return
        folder=base.parent/"activity"/digest("\n".join((key,ws,acl["admin"])))/"inbox"
        folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        now=time.time_ns()
        tag=str(now)+"-"+secrets.token_hex(8)
        tmp=folder/("."+tag)
        try:
            with tmp.open("x") as f:
                json.dump(dict(actor=digest(actor),action=action,name=name,target=target,at=now//10**9),f)
            os.replace(tmp,folder/(tag+".json"))
        finally:
            tmp.unlink(missing_ok=True)
    except (OSError, ValueError, KeyError, TypeError):
        print("KuroMimi: unable to store participation metadata",file=sys.stderr)


def member_order(acl):
    import hashlib
    slots=acl.setdefault("memberOrder",[])
    ids={k:base64.urlsafe_b64encode(hashlib.sha256(k.encode()).digest()).decode().rstrip("=")
         for k in acl["members"]}
    slots.extend(sorted(set(ids.values())-set(slots)))
    return {k:slots.index(v)+1 for k,v in ids.items()}


def workspace_access(key):
    path=access_file(key)
    if not path.exists():
        return None
    record=json.loads(path.read_text())
    if (record["id"]!=key or record["workspace"]!=str(Path.cwd()) or
            not record["admin"] or record["admin"] in record["members"]):
        raise ValueError("工作区管理员记录不匹配。")
    return record


def lineage():
    data=read_history()
    mapping=json.loads(REGISTRY.read_text()) if REGISTRY.exists() else {}
    key=next((k for k,v in mapping.items() if Path(v).resolve()==Path.cwd()),None)
    if key:
        record=workspace_access(key)
        if record:
            data.update({k:record[k] for k in ("admin","members","accessRevision")})
            data["devices"]=[record["admin"]]+[k for k,v in record["members"].items() if v["role"]=="full"]
        else:
            # A missing ACL must not restore a revoked legacy publisher.
            raise ValueError("工作区缺少管理员记录，请先由原管理员迁移。")
    return data


def read_history():
    root = Path(".explore")
    try:
        mode = root.lstat().st_mode
    except FileNotFoundError:
        return {"versions": [], "devices": [], "revision": "initial", "goal": "", "leaves": {}}
    if not stat.S_ISDIR(mode):
        raise ValueError("主线目录异常。")
    file = root / "index.json"
    if file.is_symlink() or not file.is_file():
        raise ValueError("主线索引缺失，请先检查 .explore。")
    data = json.loads(file.read_text(encoding="utf-8"))
    versions = data.get("versions")
    if not isinstance(versions, list) or not data.get("devices") or not data.get("revision"):
        raise ValueError("主线索引异常。")
    goal = data.setdefault("goal", "")
    leaves = data.setdefault("leaves", {})
    if not isinstance(goal, str) or "\0" in goal or not isinstance(leaves, dict):
        raise ValueError("科研树索引元数据异常。")
    reserved = set()
    for i, v in enumerate(versions, 1):
        if i < len(versions):
            names = v["experiments"]
            if (not isinstance(names, list) or any(not n or Path(n).name != n or n.startswith(".") for n in names)
                    or any(n.casefold() in reserved for n in names)):
                raise ValueError("历史实验归属异常。")
            reserved.update(n.casefold() for n in names)
        if v["version"] != i or (root / str(i)).is_symlink():
            raise ValueError("主线版本异常。")
        if not isinstance(v.get("summary", ""), str) or not isinstance(v.get("basis", []), list):
            raise ValueError("主线版本摘要或依据异常。")
    resolve_inclusion(leaves, reserved)
    if versions:
        outline = root / str(len(versions)) / "mainline.md"
        if outline.is_symlink() or not outline.is_file():
            raise ValueError("当前主线缺少有效的 .explore 总纲。")
    return data


def resolve_inclusion(leaves, reserved):
    # Resolve legacy membership before a publish freezes the current edition.
    # Reads stay side-effect free. The next index write records explicit exclusions.
    for name, leaf in leaves.items():
        if not isinstance(leaf, dict):
            raise ValueError("实验节点记录异常。")
        leaf["included"] = (leaf.get("verdict") in CONCLUSION_LABELS
                            and leaf.get("included", name.casefold() in reserved) is True)


def frozen_experiments(data=None):
    if data is None:
        data = lineage()
    return {n.casefold() for v in data["versions"][:-1] for n in v["experiments"]}


def experiment_names(data=None):
    frozen = frozen_experiments(data)
    return [n for n in all_experiments() if n.casefold() not in frozen]


def inventory(experiment, module, listen, historical=False, *, scope=None):
    roots = Path("experiments"), Path("outputs")
    units = {}
    for root in roots:
        if not directory(root):
            raise ValueError("Expected experiments/ and outputs/ in the registered workspace")
        listen(root)
    # Check actual spelling even on a case-insensitive Windows mount.
    outputs = {p.name for p in roots[1].iterdir()}
    if scope is None:
        scope = all_experiments() if historical else experiment_names()
    allowed_exts = KIND_EXTENSIONS[module] if module else SYNC_EXTENSIONS
    for exp in scope:
        if (experiment and experiment != exp) or exp not in outputs:
            continue
        out = roots[1] / exp
        if not directory(out):
            continue
        results = units[exp] = {}
        listen(out)
        for parent, dirs, files in os.walk(out, onerror=lambda e: sys.exit(str(e))):
            dirs[:] = [
                d
                for d in dirs
                if d.casefold() not in ("raw", "__pycache__", "node_modules", "venv")
                and not d.startswith((".", "~"))
                and directory(Path(parent) / d)
            ]
            for d in dirs:
                listen(Path(parent) / d)
            for f in sorted(files):
                if f.startswith((".", "~")) or f.lower().endswith((".tmp.csv", ".partial.csv", ".tmp", ".partial")):
                    continue
                if Path(f).suffix.lower() not in allowed_exts:
                    continue
                path = Path(parent) / f
                try:
                    st = path.lstat()
                except FileNotFoundError:
                    continue
                if not stat.S_ISREG(st.st_mode):
                    continue
                results[path.relative_to(roots[1]).as_posix()] = [
                    st.st_size,
                    st.st_mtime_ns,
                    st.st_ctime_ns,
                    st.st_ino,
                ]
    return units


# DrvFS does not reliably report Windows-originated writes via Linux inotify.
# The Windows helper only emits wakeups. It exits on EOF from the WSL parent.
WINDOWS = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text.RegularExpressions;
public class KuroMimiEvents {
    static bool Match(string path) {
        string norm = path.Replace('\\','/');
        return !Regex.IsMatch(norm, @"(^|/)(?:[\.~]|raw(?:/|$)|__pycache__(?:/|$))", RegexOptions.IgnoreCase);
    }
    static void Signal() { Console.WriteLine("event"); }
    static FileSystemWatcher Listen(string folder, bool recursive) {
        var watcher = new FileSystemWatcher(folder);
        watcher.IncludeSubdirectories = recursive;
        watcher.NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName |
            NotifyFilters.Size | NotifyFilters.LastWrite;
        FileSystemEventHandler change = (s,e) => {
            if (Match(e.Name) && (e.ChangeType != WatcherChangeTypes.Changed ||
                    (recursive && e.Name.Contains("\\")))) Signal();
        };
        watcher.Created += change;
        watcher.Deleted += change;
        watcher.Changed += change;
        watcher.Renamed += (s,e) => { if (Match(e.Name) || Match(e.OldName)) Signal(); };
        watcher.Error += (s,e) => Environment.Exit(2);
        watcher.EnableRaisingEvents = true;
        return watcher;
    }
    public static void Run(string root) {
        using (var a = Listen(Path.Combine(root,"outputs"),true))
        using (var b = Listen(Path.Combine(root,"experiments"),false)) {
            Console.WriteLine("ready");
            Console.ReadLine();
        }
    }
}
'@
[KuroMimiEvents]::Run([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('ROOT64')))
"""


def windows_events():
    root = subprocess.check_output(["wslpath", "-w", str(Path.cwd())]).rstrip(b"\r\n")
    script = WINDOWS.replace("ROOT64", base64.b64encode(root).decode())
    cmd = [
        "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        base64.b64encode(script.encode("utf-16le")).decode(),
    ]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)


def watch(workspace, key):
    win = "microsoft" in os.uname().release.lower() and re.match(r"^/mnt/[a-z]/", str(Path.cwd()))
    # Watch the registry directory as well, including atomic registry replacements.
    libc = ctypes.CDLL(None, use_errno=True)
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if fd < 0:
        raise OSError(ctypes.get_errno(), "Cannot open inotify")

    def add(p):
        # close_write, moved_from/to, create, delete, delete_self, move_self, onlydir, dont_follow
        wd = libc.inotify_add_watch(fd, os.fsencode(p), 0x03000FC8)
        if wd < 0:
            raise OSError(ctypes.get_errno(), str(p))
        return wd

    registry_wd = add(REGISTRY.parent)
    helper = windows_events() if win else None
    try:
        inputs = [0, fd]
        if helper:
            if helper.stdout.readline().strip() != b"ready":
                raise RuntimeError("Windows filesystem notifications unavailable")
            inputs.append(helper.stdout.fileno())
        previous = None
        while True:
            if Path(workspace).resolve(strict=True) != Path.cwd() or registration() != key:
                print(json.dumps({"error": "Workspace registration changed"}), flush=True)
                return
            units = inventory("", "", (lambda p: None) if win else add)
            if units != previous:
                # Full reconciliation on connection. Later events carry changed units only.
                packet = {"id": key, "units": units}
                if previous is not None:
                    packet.update(partial=True, removed=sorted(previous.keys()-units.keys()),
                                  units={k:v for k,v in units.items() if previous.get(k)!=v})
                print(json.dumps(packet,separators=(",",":")), flush=True)
                previous = units
            # Block indefinitely when idle. Coalesce bursts after a real event.
            deadline = None
            while True:
                delay = None if deadline is None else max(0, deadline - time.monotonic())
                ready = select.select(inputs, [], [], delay)[0]
                if not ready:
                    break
                if 0 in ready:
                    return
                if fd in ready:
                    buf = os.read(fd, 65536)
                    pos = 0
                    while pos < len(buf):
                        wd, mask, _, length = struct.unpack_from("iIII", buf, pos)
                        pos += 16
                        name = buf[pos : pos + length].split(b"\0", 1)[0]
                        pos += length
                        if wd != registry_wd or name == b"workspaces.json" or mask & 0x0C00:
                            deadline = deadline or time.monotonic() + 0.45
                if helper and helper.stdout.fileno() in ready:
                    if not os.read(helper.stdout.fileno(), 65536):
                        raise RuntimeError("Windows filesystem watcher stopped")
                    deadline = deadline or time.monotonic() + 0.45
                if deadline and time.monotonic() >= deadline:
                    break
    finally:
        os.close(fd)
        if helper:
            helper.stdin.close()
            try:
                helper.wait(timeout=4)
            except subprocess.TimeoutExpired:
                helper.terminate()


def main():
    workspace, action, experiment, module = sys.argv[1:]
    os.chdir(workspace)
    key = registration()
    if (access_file(key).parent.parent/"service.json").is_file():
        print(json.dumps({"error":"Open the workspace once to enroll HTTPS sync."}),flush=True)
        return
    if action == "watch":
        watch(workspace, key)
    else:
        print(json.dumps({"id": key, "units": inventory(experiment, module, lambda p: None)}))


if __name__ == "__main__":
    main()
