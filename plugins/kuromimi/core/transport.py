"""Authenticated read-only output transport. No SSH fallback after enrollment."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from functools import lru_cache
import http.client
import json
import os
from pathlib import Path
import ssl
import tempfile
import threading
import time
from urllib.parse import quote, urlencode

from . import server as conn


class StaleSubject(ValueError):
    pass


def endpoint(server, workspace):
    path = conn.ROOT / "config" / ("sync-" + server + ".json")
    if not path.exists():
        return None
    cfg = json.loads(path.read_text(encoding="utf-8"))
    key = cfg["workspaces"].get(str(workspace))
    if key is None:
        raise ValueError("请先在同步配置中登记工作区。")
    return cached(cfg["address"], cfg["port"], cfg["ca"], key, str(workspace), conn.ROOT)


@lru_cache(maxsize=16)
def cached(address, port, ca, key, workspace, root):
    return Client(address, port, ca, key, workspace, root)


class Client:
    def __init__(self, address, port, ca, key, workspace, root):
        self.address, self.port, self.key = address, port, key
        self.workspace, self.root = workspace, root
        self.context = ssl.create_default_context(cadata=ca)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.base = "/v1/" + quote(key, safe="") + "/"
        self.lock = threading.Lock()
        self.local = threading.local()
        self.until = 0
        self.token = ""

    def connection(self):
        return http.client.HTTPSConnection(self.address, self.port, context=self.context, timeout=40)

    def login(self):
        from .publication import identity, sign
        with self.lock:
            if self.until > time.monotonic():
                return self.token
            if conn.ROOT != self.root:
                raise ValueError("设备身份已切换。")
            with self.request("challenge", auth=False) as response:
                nonce = json.load(response)
            proof = dict(nonce=nonce, device=identity(True), signature=sign(nonce, "kuromimi-sync"))
            with self.request("login", body=json.dumps(proof), auth=False) as response:
                self.token = json.load(response)
            self.until = time.monotonic() + 840
            return self.token

    @contextmanager
    def request(self, op, params=None, *, body=None, auth=True):
        url = self.base + op + ("?" + urlencode(params) if params else "")
        for attempt in range(2):
            token = self.login() if auth else ""
            headers = {"Authorization": "Bearer " + token} if auth else {}
            client = getattr(self.local, "client", None)
            if client is None:
                client = self.local.client = self.connection()
            try:
                client.request("POST" if body else "GET", url, body, headers)
                response = client.getresponse()
            except (ConnectionError, http.client.HTTPException):
                client.close()
                if attempt:
                    raise
                continue
            if response.status == 401 and not attempt and auth:
                response.read()
                self.until = 0
                continue
            if response.status != 200:
                client.close()
                if op=="activity" and response.status==410:
                    raise StaleSubject("已删除的项目")
                if op=="invite":
                    raise ValueError("邀请无效、已过期或次数已用完。" if response.status==409 else "设备无权执行此操作，请核对授权。")
                raise ValueError({401:"设备授权已失效。",403:"请向工作区管理员申请同步权限。",
                                  409:"文件已更新，请刷新。"}.get(response.status,"同步服务暂不可用，请检查工作区。"))
            try:
                yield response
            finally:
                if not response.isclosed():
                    client.close()
                response.close()
            return
        raise ValueError("同步连接已失效。")

    def inventory(self, **query):
        with self.request("index", {k:v for k,v in query.items()
                                     if v and k in ("experiment","version","module","since","names")}) as response:
            packet = json.load(response)
        if packet["workspace"] != self.workspace or packet["id"] != self.key:
            raise ValueError("同步工作区与当前选择不符。")
        return packet

    def read(self, name, meta, version=None, limit=24<<20):
        if meta[0] > limit:
            raise ValueError("文件超出预览上限。")
        with self.request("file", dict(path=name,mtime=meta[1],version=version or 0)) as response:
            if response.length != meta[0]:
                raise ValueError("文件已更新，请刷新。")
            data = response.read()
        if len(data) != meta[0]:
            raise ValueError("文件已更新，请刷新。")
        return data

    def download(self, dest, files, current):
        def save(response, name):
            target = dest/name
            target.parent.mkdir(parents=True, exist_ok=True)
            size, mtime = current[name][:2]
            temp = None
            try:
                with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as out:
                    temp = out.name
                    while out.tell() < size:
                        chunk = response.read(min(256*1024,size-out.tell()))
                        if not chunk or out.write(chunk)!=len(chunk):
                            raise ValueError("文件传输不完整。")
                os.utime(temp,ns=(mtime,mtime))
                os.replace(temp,target)
            finally:
                if temp:
                    Path(temp).unlink(missing_ok=True)

        def fetch(group):
            if len(group)==1:
                name = group[0]
                request = self.request("file",dict(path=name,mtime=current[name][1]))
            else:
                items = [dict(path=n,size=current[n][0],mtime=current[n][1]) for n in group]
                request = self.request("batch",body=json.dumps(items))
            with request as response:
                if response.length != sum(current[n][0] for n in group):
                    raise ValueError("文件长度不符，请刷新。")
                for name in group:
                    save(response,name)
                response.read()

        groups, small, total = [], [], 0
        for name in files:
            size = current[name][0]
            if size > 256*1024:
                groups.append([name])
                continue
            if total+size > 2*1024*1024 or len(small)==48:
                groups.append(small)
                small, total = [], 0
            small.append(name)
            total += size
        if small:
            groups.append(small)
        with ThreadPoolExecutor(max_workers=min(4,len(groups))) as pool:
            list(pool.map(fetch,groups))

    def changes(self, since, *, activity=False):
        # Hold the stream on its own connection, never a worker's download socket.
        token = self.login()
        client = self.connection()
        try:
            client.request("GET",self.base+"events?"+urlencode(dict(since=since,channel="activity" if activity else "files")),
                           headers={"Authorization":"Bearer "+token})
            with client.getresponse() as response:
                if response.status != 200:
                    self.until = 0
                    raise ConnectionError("事件流中断。")
                for line in response:
                    if activity and line.startswith(b":"):
                        yield None
                    if line.startswith(b"data: "):
                        yield line[6:].strip().decode("ascii")
        finally:
            client.close()

    def pull(self, args, root, server, workspace):
        from . import sync
        delay = 1
        while True:
            try:
                if args.enable:
                    self.inventory(experiment=args.experiment,module=args.module)
                    sync.check_identity(root,server,workspace,self.key)
                    sync.schedule(root,server,workspace,False)
                    return 0
                def apply(since=None):
                    return sync.transfer(args,root,server,workspace,self.key,self,None,since=since)
                revision = apply()
                if not args.watch:
                    return 0
                delay = 1
                for event in self.changes(revision):
                    if event != revision:
                        revision = apply(revision)
                self.until = 0
            except (OSError, http.client.HTTPException, ValueError) as exc:
                if not args.watch:
                    raise
                print("同步暂停重试", str(exc), flush=True)
            time.sleep(delay)
            delay = min(delay*2,60)


def dispatch(action,args):
    """Keep the existing MCP payloads for both host applications."""
    client = endpoint(conn.SERVER,conn.PROFILE["project"])
    if client is None:
        return None
    if args.get("id",client.key) != client.key or args.get("workspace",client.workspace)!=client.workspace:
        raise ValueError("请重新选择工作区。")
    if action in ("review_inventory","published_inventory"):
        return client.inventory(names=int(action=="published_inventory" and not args.get("experiment")),**args)
    name = args["path"]
    if action=="explore_read":
        if name not in ("mainline.md","baseline.md","evolution.md"):
            return None
        with client.request("document",dict(version=args["version"],path=name)) as response:
            if response.length is None or response.length > 24<<20:
                raise ValueError("文档超过预览上限。")
            data = response.read()
    elif action=="review_text":
        units = client.inventory(experiment=args["experiment"])["units"]
        meta = (units.get(args["experiment"]) or {}).get(name)
        if meta is None and args.get("module"):
            meta = (units.get(args["experiment"]+"/"+args["module"]) or {}).get(name)
        if meta is None:
            raise ValueError("文件已变更，请刷新同步列表。")
        return dict(id=client.key,text=client.read(name,meta,limit=1<<20).decode())
    else:
        if name.split("/")[0]!=args["experiment"]:
            raise ValueError("实验不匹配。")
        data = client.read(name,args["meta"],args.get("version"),args["limit"])
    return dict(data=base64.b64encode(data).decode())


def enroll(server, workspace, key, descriptor):
    """Learn the endpoint from a pinned SSH connection or a verified invitation."""
    from .sync import transfer_lock
    path = conn.ROOT/"config"/("sync-"+server+".json")
    config = {field:descriptor[field] for field in ("address","port","ca")}
    config["workspaces"] = {}
    def unchanged():
        if path.exists():
            previous = json.loads(path.read_text(encoding="utf-8"))
            config["workspaces"] = previous["workspaces"]
            if previous == config and config["workspaces"].get(workspace) == key:
                return True
        return False
    if unchanged():
        return
    with transfer_lock(conn.ROOT):
        if not unchanged():
            config["workspaces"][workspace] = key
            conn.write_private(path,json.dumps(config,indent=2))
