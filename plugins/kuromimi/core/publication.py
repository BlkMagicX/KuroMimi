"""Device authorization and short-lived, single-use panel confirmations."""
import base64
import json
import secrets
import subprocess
import time
from . import api, server as conn

_pending = {}
AREA = "server workspace id"
OPS = {
    "explore_state": ("", ""),
    "explore_device": ("", ""),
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


def handle(name,args):
    api.validate(name,args)
    conn.select_server(args["server"],args["workspace"])
    scope={k:args[k] for k in AREA.split()}
    if name=="explore_device":
        return dict(device=identity(True))
    if name=="explore_state":
        info=api.remote(name,args)
        key=identity()
        return {**info,"device":key,"allowed":not info["versions"] or key in info["devices"]}
    if name in ("explore_read","explore_files"):
        return api.remote(name,args)
    for token, item in list(_pending.items()):
        if item[0]<time.monotonic():
            _pending.pop(token,None)
    if name=="explore_prepare":
        data=json.loads(args["content"])
        action=args["action"]
        if action not in ("publish","baseline","approve","inherit") or not isinstance(data,dict):
            raise ValueError("无效的主线操作。")
        state=api.remote("explore_state",scope)
        if state["revision"]!=data["revision"]:
            raise ValueError("版本已变化，请刷新后重试。")
        key=identity(True)
        if state["versions"] and key not in state["devices"]:
            raise ValueError("请先授权此设备。")
        payload=dict(scope,device=key,revision=state["revision"],expires=int(time.time())+180,
            action=action,version=data["version"],target=data.get("target",""),
            experiment=data.get("experiment",""),files=data.get("files",{}),
            adopt=data.get("adopt"),scope=data.get("scope"))
        if action in ("publish","baseline"):
            required=["mainline.md","baseline.md","evolution.md"] if state["versions"] else ["mainline.md"]
            if action=="baseline":
                required=["baseline.md"]
            for file in required:
                value=payload["files"].get(file) or (payload["adopt"] if file=="mainline.md" else "")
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
    signed=subprocess.run(["ssh-keygen","-Y","sign","-f",str(conn.ROOT/"private/publication"),
        "-n","kuromimi-explore"],input=json.dumps(payload,sort_keys=True).encode(),
        capture_output=True,check=True,timeout=15)
    return api.remote("explore_apply",dict(scope,payload=payload,signature=signed.stdout.decode()))
