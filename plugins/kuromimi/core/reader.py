"""Panel-only reader for published results. A preview never writes to the sync folder."""
import base64
import os
import time
import secrets
from types import SimpleNamespace
from pathlib import Path
import tempfile
import re

from . import api, desktop, sync
from . import server as conn

LIMIT = 24 * 1024 * 1024
CHUNK = 384 * 1024
_index = {}
_buffer = None


def index(args):
    now = time.monotonic()
    for key, value in list(_index.items()):
        if value[0] < now:
            del _index[key]
    if len(_index) >= 16:
        _index.pop(next(iter(_index)))
    exp = args.get("experiment")
    version = args.get("version")
    if version and not re.fullmatch("[1-9][0-9]*", version):
        raise ValueError("无效的历史版本。")
    packet = api.remote("published_inventory", {k:args[k] for k in ("experiment","version") if k in args})
    key = packet["id"]
    if not key or key != args["id"]:
        raise ValueError("工作区已变化，请重新打开。")
    state = api.sync_state(key)
    result = dict(state, id=key, experiments=packet["experiments"], files=[],
                  versionCount=packet["versionCount"], historical=bool(version))
    if exp not in result["experiments"] or (not version and exp in state["excluded"]):
        return result
    if version:
        records = {}
        for entries in packet["units"].values():
            for name,meta in entries.items():
                parts=Path(name).parts
                if (len(parts)<2 or parts[0]!=exp or Path(name).suffix.lower() not in sync.ALL_EXTENSIONS
                        or any(s.startswith((".","~")) or s.casefold() in ("raw","__pycache__") for s in parts[1:])):
                    continue
                records[name]=(meta,None)
                result["files"].append(dict(path=name,size=meta[0],pending=False))
        return listed(now,args,records,result,0)
    dest = desktop.destination(key)
    scope = SimpleNamespace(experiment=exp, module=None)
    plan = sync.plan(scope, conn.ROOT, conn.SERVER, args["workspace"], key, packet["units"], dest)
    changes, seen, skipped = plan[6:]
    changes = set(changes)
    records = {}
    for files in packet["units"].values():
        for name, meta in files.items():
            if name.casefold() not in seen:
                continue
            path = dest / name
            local = path if path.is_file() else None
            dirty = name in changes
            st = local.stat() if local else None
            result["files"].append(dict(path=name, size=meta[0], pending=dirty,
                local=str(local) if local else None,
                diff=bool(dirty and st and path.suffix.lower() in desktop.TEXT
                          and max(meta[0], st.st_size) <= 1048576)))
            records[name] = (meta, None if dirty or not st else (st.st_size, st.st_mtime_ns, st.st_ino))
    return listed(now,args,records,result,skipped)


def listed(now,args,records,result,skipped):
    token = secrets.token_urlsafe(18)
    _index[token] = (now+900, dict(args), conn.PROFILE, records)
    return dict(result, listing=token, skipped=skipped)


def preview(args, native=False):
    global _buffer
    scope = {k:args[k] for k in ("server","workspace","id","experiment")}
    token, name = args["listing"], args["path"]
    item = _index.get(token)
    if item and "version" in item[1]:
        scope["version"]=item[1]["version"]
    if (not item or item[0] < time.monotonic() or item[1] != scope or item[2] != conn.PROFILE
            or name not in item[3] or ("version" not in scope and scope["experiment"] in api.sync_state(scope["id"])["excluded"])):
        raise ValueError("文件列表已过期，请刷新后重试。")
    meta, stamp = item[3][name]
    offset = args.get("start", 0)
    if not offset:
        data = None
        if stamp:
            path = desktop.destination(scope["id"]) / name
            if path.resolve() == path and path.is_file():
                with path.open("rb") as f:
                    st = os.fstat(f.fileno())
                    if (st.st_size, st.st_mtime_ns, st.st_ino) == stamp:
                        if native:
                            return dict(path=str(path), uri=path.as_uri())
                        data = f.read(LIMIT+1)
                        if os.fstat(f.fileno()).st_mtime_ns != st.st_mtime_ns:
                            data = None
        if meta[0] > LIMIT:
            raise ValueError("远程预览上限为 24 MiB。")
        if data is None:
            response = api.remote("published_preview",dict(scope,path=name,meta=meta,limit=LIMIT))
            data = base64.b64decode(response["data"], validate=True)
        if len(data) != meta[0]:
            raise ValueError("文件已更新，请刷新。")
        if native:
            return stage(name,data)
        _buffer = (token, name, data)
    if not _buffer or _buffer[:2] != (token, name) or offset > meta[0]:
        raise ValueError("预览已切换，请重新打开。")
    block = _buffer[2][offset:offset+CHUNK]
    if offset+len(block) >= meta[0]:
        _buffer = None
    return dict(data=base64.b64encode(block).decode(), size=meta[0])


def handle(name, args):
    api.validate(name, args)
    conn.select_server(args["server"], args["workspace"])
    if name in ("conclusion_read", "conclusion_save"):
        return api.remote("explore_" + name, args)
    if name=="native_preview":
        return native_file(args)
    return (index if name=="published_files" else preview)(args)


def stage(name, data):
    """Give Codex an isolated local path. Never overwrite or index a sync target."""
    if len(data)>LIMIT:
        raise ValueError("远程预览上限为 24 MiB。")
    filename = Path(name).name
    sync.windows.validate_part(filename)
    suffix = Path(filename).suffix.lower()
    if suffix not in set().union(*sync.EXTENSIONS.values(), {".diff", ".markdown"}):
        # Arbitrary attachments must never become runnable local files.
        data.decode("utf-8-sig")
        if b"\0" in data:
            raise ValueError("此附件暂不支持原生预览。")
        filename += ".txt"
    base = conn.ROOT / "cache" / "previews"
    if base.resolve()!=base:
        raise ValueError("临时预览目录异常。")
    base.mkdir(parents=True,exist_ok=True,mode=0o700)
    expire = time.time()-86400
    for folder in base.iterdir():
        try:
            if (not re.fullmatch(r"view-[a-z0-9_]{8}",folder.name) or folder.resolve()!=folder
                    or not folder.is_dir()):
                continue
            if folder.stat().st_mtime >= expire:
                previous = folder / filename
                if (not previous.is_symlink() and previous.is_file() and
                        previous.stat().st_size == len(data) and previous.read_bytes() == data):
                    return dict(path=str(previous), uri=previous.as_uri())
                continue
            children=list(folder.iterdir())
            if len(children)==1:
                old=children[0]
                if old.is_symlink() or not old.is_file() or old.stat().st_mtime>=expire:
                    continue
                if os.name=="nt":
                    old.chmod(0o600)
                old.unlink()
                folder.rmdir()
        except OSError:
            continue
    path = Path(tempfile.mkdtemp(prefix="view-",dir=base))/filename
    with path.open("xb") as f:
        f.write(data)
    path.chmod(0o400)
    return dict(path=str(path), uri=path.as_uri())


def native_file(args):
    keys=set(args)-{"server","workspace","id","path"}
    name=args["path"]
    if keys=={"experiment","listing"}:
        return preview(args, native=True)
    if keys=={"version","action"} and args["action"]=="compare" and name=="mainline.md":
        n=int(args["version"])
        if n<2:
            raise ValueError("首版没有上个版本。")
        docs=[]
        for number in (n-1,n):
            item=api.remote("explore_read",dict(args,version=str(number)))
            text=base64.b64decode(item["data"],validate=True).decode("utf-8-sig")
            docs.append(f"# 主线 {number}\n\n{text}")
        return stage(f"主线 {n-1} 与 {n}.md","\n\n---\n\n".join(docs).encode())
    if keys=={"version"}:
        item=api.remote("explore_read",args)
        return stage(name,base64.b64decode(item["data"],validate=True))
    if keys=={"content"} and name in ("mainline.md","evolution.md","baseline.md","conclusion.md","comparison.md"):
        data=base64.b64decode(args["content"],validate=True)
        data.decode("utf-8-sig")
        return stage(name,data)
    if keys=={"action","experiment","listing"} and args["action"]=="diff":
        entry=_index.get(args["listing"])
        scope={k:args[k] for k in ("server","workspace","id","experiment")}
        if (not entry or entry[0]<time.monotonic() or entry[1]!=scope or entry[2]!=conn.PROFILE
                or name not in entry[3]):
            raise ValueError("文件列表已过期，请刷新。")
        diff=desktop.diff(name,api.remote)
        if diff["limited"] or not diff["patch"]:
            raise ValueError("请在面板中核对差异。")
        return stage(name+".diff",diff["patch"].encode())
    raise ValueError("请选择有效的预览文件。")
