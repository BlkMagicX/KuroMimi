"""Device authorization and short-lived, single-use panel confirmations."""
import base64
import json
import secrets
import sqlite3
from contextlib import closing
import subprocess
import time
from . import api, server as conn
from .watch_outputs import device_role

_pending = {}
AREA = "server workspace id"
OPS = {
    "explore_state": ("", ""),
    "explore_device": ("", ""),
    "explore_draft": ("revision", ""),
    "explore_discard": ("revision ticket", ""),
    "explore_suggest": ("revision path instruction content", ""),
    "explore_read": ("version path", ""),
    "explore_files": ("version", ""),
    "explore_prepare": ("action content", ""),
    "explore_confirm": ("ticket confirm", ""),
}


def identity(create=False):
    directory=conn.ROOT/"private"
    key=directory/"publication"
    public=directory/"publication.pub"
    if directory.is_symlink() or key.is_symlink() or public.is_symlink():
        raise ValueError("请检查本机设备目录。")
    if create and not key.exists() and not public.exists():
        directory.mkdir(mode=0o700,exist_ok=True)
        subprocess.run(["ssh-keygen","-q","-t","ed25519","-C","kuromimi","-N","","-f",str(key)],
                       check=True,timeout=12,stdin=subprocess.DEVNULL,capture_output=True)
    if key.exists()!=public.exists():
        raise ValueError("本机发布密钥不完整，请先核对。")
    return " ".join(public.read_text().split()[:2]) if public.exists() else ""


def sign(payload, namespace):
    signed = subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(conn.ROOT/"private/publication"),
                             "-n", namespace], input=json.dumps(payload,sort_keys=True).encode(),
                            capture_output=True, check=True, timeout=15)
    return signed.stdout.decode()


def workspace_proof(action, args):
    from .watch_outputs import WORKSPACE_WRITES, WORKSPACE_READS
    if action not in WORKSPACE_WRITES | WORKSPACE_READS and action not in ("workspace_status", "panel_start", "list_experiments","explore_state"):
        return {}
    key = identity(action=="register_workspace")
    proof = dict(device=key)
    if key and action in WORKSPACE_WRITES | WORKSPACE_READS:
        proof.update(workspace=conn.PROFILE["project"], expires=int(time.time())+90)
        proof["signature"] = sign(dict(proof, action=action, arguments=args), "kuromimi-workspace")
    return proof


def _draft(scope, revision, *, save=None, discard=None):
    """Share only unconfirmed local suggestions between the two desktop processes."""
    path = conn.ROOT/"private/mainline-drafts.sqlite3"
    if path.is_symlink():
        raise ValueError("请检查本机草稿目录。")
    if save is None and not path.exists():
        return None
    key = json.dumps([scope[k] for k in AREA.split()] + [conn.PROFILE["host"], revision])
    with closing(sqlite3.connect(path, timeout=5)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS drafts (scope TEXT PRIMARY KEY, ticket TEXT, path TEXT, content TEXT, created REAL)")
        if discard:
            db.execute("DELETE FROM drafts WHERE scope=? AND ticket=?", (key, discard))
            return None
        if save:
            db.execute("DELETE FROM drafts WHERE created<?", (time.time()-7*86400,))
            if not db.execute("INSERT OR IGNORE INTO drafts VALUES (?,?,?,?,?)",
                    (key, secrets.token_urlsafe(18), *save, time.time())).rowcount:
                raise ValueError("已有待确认的草稿，请先在探索页处理。")
        row = db.execute("SELECT ticket,path,content FROM drafts WHERE scope=?", (key,)).fetchone()
        return dict(zip(("ticket","path","content"),row)) if row else None


def agent(name, args):
    scope = {k:args[k] for k in AREA.split()}
    if name == "mainline_read":
        return api.remote("explore_documents", scope)
    info = api.remote("explore_state", scope)
    if not info["versions"] or identity() not in info["devices"]:
        raise ValueError("请先建立主线并授权本机。")
    if info["revision"] != args["revision"]:
        raise ValueError("主线已变化，请重新读取。")
    path = args["path"]
    docs = api.remote("explore_documents", scope)
    if docs["revision"] != args["revision"] or path not in docs["documents"]:
        raise ValueError("请选择当前主线的现有文档。")
    text = args["content"]
    if not text.strip() or "\0" in text or text == docs["documents"][path] or len(text.encode())>24*1024*1024:
        raise ValueError("请提供有效且有变化的 Markdown 正文。")
    _draft(scope, args["revision"], save=(path,text))
    return dict(version=docs["version"], path=path, status="pending_user_review",
                message="草稿已保存在本机，请在探索页核对并确认。服务器尚未修改。")


def handle(name,args):
    api.validate(name,args)
    conn.select_server(args["server"],args["workspace"])
    scope={k:args[k] for k in AREA.split()}
    if name=="explore_discard":
        _draft(scope,args["revision"],discard=args["ticket"])
        return dict(discarded=True)
    if name in ("explore_suggest","explore_draft"):
        state=api.remote("explore_state",scope)
        if args["revision"]!=state["revision"] or identity() not in state["devices"]:
            raise ValueError("主线或授权已变化，请刷新。")
        if name=="explore_draft":
            return dict(draft=_draft(scope,args["revision"]))
        from .occam import suggest_edit
        doc=api.remote("explore_documents",scope)
        if doc["revision"]!=state["revision"] or args["path"] not in doc["documents"]:
            raise ValueError("主线已变化，请刷新。")
        return dict(content=suggest_edit(args["instruction"],args["content"]))
    if name=="explore_device":
        return dict(device=identity(True))
    if name=="explore_state":
        info=api.remote(name,args)
        key=identity()
        role=device_role(info,key)
        allowed=role=="full"
        admin=info.pop("admin",None)
        info["isAdmin"]=bool(key and admin==key)
        if not info["isAdmin"]:
            info.pop("members",None)
            info.pop("devices",None)
        info["role"]=role
        draft=_draft(scope,info["revision"]) if allowed and info["versions"] else None
        return {**info,"device":key,"allowed":allowed,"draft":draft["ticket"] if draft else None}
    if name in ("explore_read","explore_files"):
        return api.remote(name,args)
    for token, item in list(_pending.items()):
        if item[0]<time.monotonic():
            _pending.pop(token,None)
    if name=="explore_prepare":
        data=json.loads(args["content"])
        action=args["action"]
        if action not in ("publish","baseline","approve","inherit","revise") or not isinstance(data,dict):
            raise ValueError("无效的主线操作。")
        state=api.remote("explore_state",scope)
        if state["revision"]!=data["revision"]:
            raise ValueError("版本已变化，请刷新后重试。")
        key=identity(True)
        role = device_role(state, key)
        if role!="full" and not (action=="inherit" and role=="experiment"):
            raise ValueError("当前设备没有此操作的权限。")
        payload=dict(scope,device=key,revision=state["revision"],expires=int(time.time())+180,
            action=action,version=data["version"],target=data.get("target",""),
            experiment=data.get("experiment",""),files=data.get("files",{}),
            scope=data.get("scope"))
        if action=="approve":
            payload.update(role=data["role"],label=data.get("label","").strip())
            if key!=state.get("admin") or payload["target"]==key or payload["role"] not in ("full","experiment","read","revoke"):
                raise ValueError("请选择其他设备及有效权限。")
            if data.get("accessRevision","")!=state.get("accessRevision",""):
                raise ValueError("协作权限已变化，请刷新。")
        payload["accessRevision"]=state.get("accessRevision","")
        if action=="revise":
            if payload["version"]!=len(state["versions"]) or not state["versions"] or len(payload["files"])!=1:
                raise ValueError("只能修改当前版本。")
            file,value=next(iter(payload["files"].items()))
            docs=api.remote("explore_documents",scope)
            text=base64.b64decode(value,validate=True).decode("utf-8-sig")
            if docs["revision"]!=state["revision"] or file not in docs["documents"]:
                raise ValueError("文档已变化，请刷新。")
            if not text.strip() or "\0" in text or text==docs["documents"][file]:
                raise ValueError("请检查文档内容是否有变化。")
        if action in ("publish","baseline"):
            required=["mainline.md","baseline.md","evolution.md"] if state["versions"] else ["mainline.md"]
            if action=="baseline":
                required=["baseline.md"]
            for file in required:
                value=payload["files"].get(file)
                if not value or not base64.b64decode(value,validate=True).decode("utf-8-sig").strip():
                    raise ValueError("请提供非空的 "+file)
        token=secrets.token_urlsafe(24)
        confirm=action+"-"+str(data["version"])
        _pending[token]=(time.monotonic()+150,scope,conn.PROFILE,confirm,payload)
        return dict(ticket=token,confirm=confirm)
    record=_pending.pop(args["ticket"],None)
    if not record or record[1:4]!=(scope,conn.PROFILE,args["confirm"]):
        raise ValueError("确认已过期，请重新操作。")
    payload=record[-1]
    if payload["device"]!=identity():
        raise ValueError("本机设备已变化。")
    result=api.remote("explore_apply",dict(scope,payload=payload,signature=sign(payload,"kuromimi-explore")))
    # A local cache failure must never report a successful server write as failed.
    if payload["action"]=="revise":
        try:
            draft=_draft(scope,payload["revision"])
            if draft and draft["path"] in payload["files"]:
                _draft(scope,payload["revision"],discard=draft["ticket"])
        except (OSError,sqlite3.Error,ValueError):
            pass
    return result
