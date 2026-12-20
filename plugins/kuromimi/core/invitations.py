"""Panel-only invitations. Pending credentials never enter chat or process arguments."""
import base64
import hashlib
import hmac
import http.client
import ipaddress
import json
from pathlib import Path, PurePosixPath
import re
import ssl
import subprocess
import sys
import tempfile
import time

from . import api, publication, sync, transport, workspace
from . import server as conn
from .watch_outputs import frozen_experiments, resolve_inclusion

ROOT=conn.ROOT
QUEUE=ROOT/"private"/("join-"+conn.CLIENT+".url" if sys.platform=="win32" else "join.url")
PENDING=ROOT/"private/join-pending.json"
ADMIN=("create","accept","reject","list","withdraw")
PREFIX="kuromimi://join/"


def pin(ca):
    if not re.fullmatch(r"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----",ca.strip()):
        raise ValueError("无效的服务器证书。")
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(ca)).digest()[:16]


def encode(c,ca,secret):
    raw=(ipaddress.IPv4Address(c.address).packed+c.port.to_bytes(2,"big")+pin(ca)
         +base64.urlsafe_b64decode(secret+"==")+c.key.encode())
    text=base64.b32encode(raw).decode().rstrip("=")
    return "KM-"+"-".join(text[n:n+8] for n in range(0,len(text),8))


def decode(text):
    match=re.fullmatch(r"(?:kuromimi://join/)?KM-([A-Z2-7-]{63,360})/?",text.strip(),re.I)
    if match:
        try:
            body=match[1].upper().replace("-","")
            raw=base64.b32decode(body+"="*(-len(body)%8))
            ip=ipaddress.IPv4Address(raw[:4])
            port=int.from_bytes(raw[4:6],"big")
            key=raw[38:].decode()
            if (port and re.fullmatch(r"[\w-]{1,64}",key)
                and any(ip in ipaddress.ip_network(n) for n in ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","100.64.0.0/10"))
                and base64.b32encode(raw).decode().rstrip("=")==body):
                return str(ip),port,raw[6:22],base64.urlsafe_b64encode(raw[22:38]).decode().rstrip("="),key
        except (ValueError,UnicodeError):
            pass
    raise ValueError("请粘贴完整的工作区邀请链接或 KM 邀请码。")


def issuer(host,port,expected):
    # This single public bootstrap request sends no identity, cookie or secret.
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname=False
    ctx.verify_mode=ssl.CERT_NONE
    peer=http.client.HTTPSConnection(host,port,context=ctx,timeout=6)
    try:
        peer.request("GET","/v1/issuer")
        with peer.getresponse() as r:
            ca=r.read(8193).decode("ascii")
            if r.status!=200 or len(ca)>8192 or not hmac.compare_digest(pin(ca),expected):
                raise ValueError("服务器证书与邀请不匹配，已停止接入。")
            return ca
    finally:
        peer.close()


def signed(c,action,**data):
    with c.request("challenge",auth=False) as r:
        data.update(nonce=json.load(r),action=action)
    body=base64.b64encode(json.dumps(data).encode()).decode()
    proof=dict(device=publication.identity(True),body=body,signature=publication.sign(body,"kuromimi-invite"))
    with c.request("invite",body=json.dumps(proof),auth=False) as r:
        return json.load(r)


def team(c,server):
    p=api.profiles()["servers"][server]
    p.setdefault("transport","windows-wsl")
    p.setdefault("port",22)
    addr=p["host"] if p["port"]==22 else "[{}]:{}".format(p["host"],p["port"])
    scan=subprocess.run(["ssh-keygen","-F",addr,"-f",str(ROOT/"private/known_hosts")],
                        capture_output=True,text=True,timeout=4)
    keys=[l.split()[2] for l in scan.stdout.splitlines() if len(l.split())>=3 and l.split()[1]=="ssh-ed25519"]
    prefs=ROOT/"config/environments.json"
    env=json.loads(prefs.read_bytes()).get(server+":"+c.workspace,"system") if prefs.exists() else "system"
    if p["transport"]=="linux":
        p={k:p[k] for k in ("host","port","user","transport")}
    return dict(schema="kuromimi/1",server=server,profile=p,workspace=c.workspace,id=c.key,
                environment=env,host_key="ssh-ed25519 "+keys[0] if len(set(keys))==1 else "")


def manage(action,scope,d):
    server,ws=scope["server"],scope["workspace"]
    conn.select_server(server,ws)
    c=transport.endpoint(server,ws)
    if not c or conn.PROFILE.get("transport")=="shared":
        raise ValueError("请先通过 SSH 打开已注册的工作区。")
    fields={k:d[k] for k in ("role","invite","request") if k in d}
    if action=="create":
        ca=json.loads((ROOT/"config"/("sync-"+server+".json")).read_bytes())["ca"]
        decode(encode(c,ca,"A"*22))
        fields["profile"]=team(c,server)
    out=signed(c,action,workspace=ws,**fields)
    if action=="create":
        code=encode(c,ca,out.pop("secret"))
        out.update(code=code,link=PREFIX+code)
    return out


def summary(c):
    with c.request("summary") as r:
        data=json.load(r)
    if data["id"]!=c.key or data["workspace"]!=c.workspace:
        raise ValueError("服务器返回的工作区不匹配。")
    return data


def shared(action,args):
    p=conn.PROFILE
    if action=="list_workspaces":
        return dict(workspaces={p["id"]:p["workspace"]})
    if p["project"]!=p["workspace"] or args.get("id",p["id"])!=p["id"]:
        raise ValueError("请重新选择已授权的工作区。")
    c=transport.endpoint(conn.SERVER,p["workspace"])
    if action=="explore_conclusion_read":
        exp=args["experiment"]
        v=args.get("version")
        units=c.inventory(experiment=exp,version=v)["units"]
        flat={k:m for group in units.values() for k,m in group.items()}
        name=exp+"/conclusion.md" if (exp+"/conclusion.md") in flat else exp+"/report/conclusion.md"
        meta=flat.get(name)
        text=c.read(name,meta,v,24004).decode("utf-8-sig") if meta else ""
        return dict(text=text,revision="readonly")
    if action not in ("list_experiments","workspace_status","panel_start","explore_state","list_environments"):
        raise ValueError("此连接仅支持查看与同步，开发需独立的 SSH 授权。")
    if action=="list_environments":
        return {"system":"python3"}
    data=summary(c)
    resolve_inclusion(data.get("leaves", {}), frozen_experiments(data))
    data.update(shared=True,grantedRole=data["role"],role="read",isAdmin=False,devices=[],members={},
                environment="system",environments={"system":"python3"},system="KuroMimi",running=[],
                mainlineVersion=len(data["versions"]),archived=[],writable=False)
    return data


def editor(profile,server,descriptor,identity=None):
    # Run the existing SSH preflight in this isolated worker only. No remote
    # authorized_keys changes and no local credential received from the issuer.
    import contextlib
    import importlib.util
    import io
    path=ROOT/"clients"/conn.CLIENT/"onboard.py"
    if not path.is_file():
        path=conn.PACKAGE.parents[1]/"onboard.py"
    spec=importlib.util.spec_from_file_location("onboard",path)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if profile["profile"]["host"]!=descriptor["address"]:
        raise ValueError("SSH 主机与邀请不一致。")
    with tempfile.TemporaryDirectory(dir=ROOT/"private") as directory:
        manifest=Path(directory)/"team.json"
        conn.write_private(manifest,json.dumps(dict(profile,server=server)))
        with contextlib.redirect_stdout(io.StringIO()):
            module.apply_profile(ROOT,manifest,identity,expected=descriptor)


def attach(c,ca,data,develop):
    ws=data["workspace"]
    doc=data["profile"]
    server=doc["server"]
    if (not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_-]{0,63}",server) or not ws.startswith("/")
            or not PurePosixPath(ws).name or str(PurePosixPath(ws))!=ws or ".." in PurePosixPath(ws).parts
            or any(ord(ch)<32 for ch in ws) or doc["workspace"]!=ws or doc["id"]!=c.key):
        raise ValueError("无效的工作区信息。")
    c.workspace=ws
    role=summary(c)["role"]
    desc=dict(address=c.address,port=c.port,ca=ca)
    suffix=hashlib.sha256((c.address+str(c.port)+ca+c.key).encode()).hexdigest()[:10]
    alternate=server+"-"+suffix
    config=ROOT/"config/servers.json"
    development=role in ("experiment","full") and develop
    if server in conn.SERVERS:
        file=ROOT/"config"/("sync-"+server+".json")
        existing=json.loads(file.read_bytes()) if file.exists() else {}
        if (any(existing.get(k)!=v for k,v in desc.items()) or
                existing.get("workspaces",{}).get(ws)!=c.key):
            server=alternate
    if server==alternate and server in conn.SERVERS:
        cfg=json.loads((ROOT/"config"/("sync-"+server+".json")).read_bytes())
        if any(cfg.get(k)!=v for k,v in desc.items()) or cfg.get("workspaces",{}).get(ws)!=c.key:
            raise ValueError("本机已有不同的工作区。")
    if development and conn.SERVERS.get(server,{}).get("transport","shared")=="shared":
        try:
            editor(doc,server,desc)
            return dict(server=server,workspace=ws,role=role,shared=False)
        except (OSError,ValueError,subprocess.SubprocessError):
            conn.SERVERS=json.loads(config.read_bytes())
            if conn.SERVERS.get(server,{}).get("transport","shared")!="shared":
                raise ValueError("开发环境配置有变，请重新打开工作区。")
    with sync.transfer_lock(ROOT):
        servers=json.loads(config.read_bytes())
        path=ROOT/"config"/("sync-"+server+".json")
        info=dict(desc,workspaces={ws:c.key})
        if path.exists():
            old=json.loads(path.read_bytes())
            if any(old.get(k)!=v for k,v in desc.items()) or old["workspaces"].get(ws)!=c.key:
                raise ValueError("本机已存在不同的服务器，请检查设置。")
        elif server in servers:
            raise ValueError("服务器名称已被占用。")
        else:
            conn.write_private(path,json.dumps(info,indent=2))
        if server not in servers or servers[server].get("transport")=="shared":
            conn.write_private(ROOT/"private"/("join-"+server+".json"),json.dumps(doc))
            servers[server]=dict(host=c.address,port=c.port,transport="shared",workspace=ws,id=c.key)
        conn.write_private(config,json.dumps(servers,indent=2)+"\n")
        conn.SERVERS=servers
        conn.select_server(server,ws)
        workspace.save_selection(ws)
    return dict(server=server,workspace=ws,role=role,shared=servers[server].get("transport")=="shared")


def local():
    if QUEUE.is_symlink() or PENDING.is_symlink():
        raise ValueError("请检查邀请目录。")
    pending=json.loads(PENDING.read_bytes()) if PENDING.exists() else {}
    link=QUEUE.read_text() if QUEUE.is_file() and QUEUE.stat().st_size<=380 else ""
    return pending,link


def inbox():
    pending,link=local()
    return dict(link=link,pending=[dict(id=k,workspace=v["workspace"],expires=v["expires"]) for k,v in pending.items()])


def handle(args):
    action=args["action"]
    d=json.loads(args.get("content","{}"))
    if action in ADMIN:
        return manage(action,args,d)
    tasks,link=local()
    if action=="develop":
        name,ws=args["server"],args["workspace"]
        conn.select_server(name,ws)
        if conn.PROFILE.get("transport")!="shared" or conn.PROFILE["workspace"]!=ws:
            raise ValueError("请重新选择工作区。")
        c=transport.endpoint(name,ws)
        role=summary(c)["role"]
        if role not in ("experiment","full"):
            raise ValueError("请先向管理员申请开发权限。")
        doc=json.loads((ROOT/"private"/("join-"+name+".json")).read_bytes())
        if doc["workspace"]!=ws or doc["id"]!=c.key:
            raise ValueError("工作区信息已变更。")
        cfg=json.loads((ROOT/"config"/("sync-"+name+".json")).read_bytes())
        try:
            path=Path(d["identity"]).expanduser() if d.get("identity") else None
            editor(doc,name,{k:cfg[k] for k in ("address","port","ca")},path)
        except (ValueError,subprocess.SubprocessError,OSError):
            raise ValueError("开发连接未通过验证。请核对 SSH 主机、密钥和两端登录权限。") from None
        return dict(server=name,workspace=ws,role=role,shared=False,state="accepted")
    if action=="dismiss":
        with sync.transfer_lock(ROOT):
            _,link=local()
            if link and link==d.get("code"):
                QUEUE.unlink(missing_ok=True)
                return dict(claimed=True)
            return dict(claimed=False)
    if action=="forget":
        with sync.transfer_lock(ROOT):
            tasks,_=local()
            tasks.pop(d["id"],None)
            conn.write_private(PENDING,json.dumps(tasks))
        return {}
    if action not in ("preview","apply","status"):
        raise ValueError("未知操作。")
    if action=="status":
        if d["id"] not in tasks:
            return dict(state="handled")
        d=tasks[d["id"]]
    code=d["code"]
    if action=="status" and d["expires"]<=int(time.time()):
        with sync.transfer_lock(ROOT):
            current,_=local()
            current.pop(json.loads(args["content"])["id"],None)
            conn.write_private(PENDING,json.dumps(current))
        return dict(state="expired")
    host,port,expected,secret,key=decode(code)
    task=hashlib.sha256(secret.encode()).hexdigest()
    ca=issuer(host,port,expected)
    c=transport.Client(host,port,ca,key,"",ROOT)
    with sync.transfer_lock(ROOT):
        publication.identity(True)
    response=signed(c,action,secret=secret)
    response["host"]=host
    if action=="preview":
        response.pop("profile",None)
        return response
    if response["state"]=="accepted":
        result=dict(state="accepted",**attach(c,ca,response,d.get("develop") is True))
    else:
        result=response
    with sync.transfer_lock(ROOT):
        tasks,_=local()
        if result["state"]=="pending":
            tasks[task]=dict(code=code,workspace=result["workspace"],expires=result["expires"],develop=d.get("develop") is True)
        else:
            tasks.pop(task,None)
        conn.write_private(PENDING,json.dumps(tasks))
    return result


def invoke(args):
    if args["action"]=="inbox":
        return inbox()
    # Isolate the global SSH selection from foreground chat and preview calls.
    proc=subprocess.run([sys.executable,"-B","-X","utf8","-m","core.invitations"],cwd=conn.PACKAGE,
                        input=json.dumps(args).encode(),capture_output=True,timeout=100)
    if proc.returncode:
        raise ValueError("接入未完成，请检查网络和本机设备身份。")
    data=json.loads(proc.stdout)
    if "error" in data:
        raise ValueError(data["error"])
    return data


if __name__=="__main__":
    try:
        print(json.dumps(handle(json.load(sys.stdin))))
    except ValueError as exc:
        print(json.dumps(dict(error=str(exc) if type(exc) is ValueError else "邀请格式错误。")))
    except (OSError,http.client.HTTPException):
        print(json.dumps(dict(error="无法连接邀请服务器，请检查专网连接。")))
