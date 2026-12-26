"""Exercise the production HTTPS client against a disposable Rust service."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode

base = Path(__file__).resolve().parents[1]
# Independent HTTPS fixture for checking the Rust client and server wire format.
from contextlib import contextmanager
from http.client import HTTPSConnection
import ssl,base64

class Probe:
    base="/v1/scope/"
    def __init__(self,root,port,key,device):
        self.context=ssl.create_default_context(cafile=str(root/"ca.pem"))
        self.context.verify_flags |= ssl.VERIFY_X509_STRICT
        self.port,self.key,self.device=port,key,device
        self.token=None

    def connection(self):
        return HTTPSConnection("127.0.0.1",self.port,context=self.context,timeout=10)

    def sign(self,value,domain):
        return subprocess.run(["ssh-keygen","-Y","sign","-f",self.key,"-n",domain],
             input=json.dumps(value,sort_keys=True).encode(),check=True,capture_output=True).stdout.decode()

    def login(self):
        if not self.token:
            with self.request("challenge",auth=False) as r: nonce=json.load(r)
            data=dict(nonce=nonce,device=self.device,signature=self.sign(nonce,"kuromimi-sync"))
            with self.request("login",body=json.dumps(data),auth=False) as r:self.token=json.load(r)
        return self.token

    @contextmanager
    def request(self,op,params=None,body=None,auth=True):
        conn=self.connection()
        try:
            url=self.base+op+("?"+urlencode(params) if params else "")
            conn.request("POST" if body else "GET",url,body,{"Authorization":"Bearer "+self.login()} if auth else {})
            with conn.getresponse() as response:
                if response.status != 200:raise ValueError(response.status)
                yield response
        finally:conn.close()

    def signed(self,action,**args):
        with self.request("challenge",auth=False) as response:args.update(nonce=json.load(response),action=action)
        body=base64.b64encode(json.dumps(args).encode()).decode()
        data=dict(body=body,device=self.device,signature=self.sign(body,"kuromimi-invite"))
        with self.request("invite",body=json.dumps(data),auth=False) as response:return json.load(response)

    def inventory(self,**args):
        with self.request("index",args) as r:data=json.load(r)
        assert data["workspace"]=="/isolated" and data["id"]=="scope"
        return data

    def read(self,path,meta):
        with self.request("file",dict(path=path,mtime=meta[1])) as response:return response.read()

    def changes(self,since):
        with self.request("events",dict(since=since,channel="files")) as response:
            for line in response:
                if line.startswith(b"data: "):yield line[6:].strip().decode("ascii")


def native(binary, root, port):
    """Exercise MCP and TLS together. Any Python runtime fallback fails the test."""
    import base64
    config=root/"home/config"
    config.mkdir(exist_ok=True,parents=True)
    (config/"servers.json").write_text(json.dumps(dict(test=dict(transport="shared",id="scope",workspace="/isolated"))))
    (config/"sync-test.json").write_text(json.dumps(dict(address="127.0.0.1",port=port,
        ca=(root/"ca.pem").read_text(),workspaces={"/isolated":"scope"})))
    area=dict(server="test",workspace="/isolated")
    view=dict(**area,id="scope",experiment="study")
    path="study/fig/one/plot.png"
    doc="study/notes.md"
    local=root/"home/workspaces/test/scope/outputs"
    client=[binary,"--plugin-dir",base/"plugins/kuromimi"]
    with subprocess.Popen(client,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as proc:
        def call(name,fail=False,**args):
            rpc=dict(id=1,method="tools/call",params=dict(name=name,arguments=args))
            proc.stdin.write((json.dumps(rpc)+"\n").encode())
            proc.stdin.flush()
            data=json.loads(proc.stdout.readline())
            assert "result" in data, (name,str(data)[:200])
            out=data["result"]
            assert bool(out.get("isError"))==fail,(name,str(out)[:260])
            return out.get("structuredContent")
        try:
            token="a"*32
            assert call("panel_session",panelSession=token,action="claim")["active"]
            assert call("panel_session",panelSession="b"*32,action="claim")["active"]
            assert call("panel_session",panelSession=token,action="release")["active"] is False
            assert "items" in call("activity_panel",**area)
            assert call("list_workspaces",server="test")["workspaces"]=={"scope":"/isolated"}
            shared=call("panel_start",**area)
            assert shared["role"]=="read" and shared["shared"] and not shared["writable"]
            assert not shared["overview"]["allowed"] and "devices" not in shared["overview"]
            assert call("explore_state",**area,id="scope",action="overview")["versions"]==shared["overview"]["versions"]
            assert call("conclusion_read",**area,id="scope",version="1",experiment="past")==dict(text="original",revision="readonly")
            assert call("sync_status",**area)["experiments"]==["study"]
            doc_args=dict(**area,id="scope",version="1",path="mainline.md")
            assert base64.b64decode(call("explore_read",**doc_args)["data"])==b"Intro"
            assert Path(call("native_preview",**doc_args)["path"]).read_bytes()==b"Intro"
            listing=call("published_files",**view)
            assert listing["files"]==[dict(path=path,pending=True,size=5,local=None,diff=False)]
            args=dict(**view,listing=listing["listing"],path=path)
            assert base64.b64decode(call("published_read",**args)["data"])==b"image"
            call("published_read",fail=True,**dict(args,path="study/raw/data.csv"))
            call("published_read",fail=True,**dict(args,experiment="past"))
            call("published_read",fail=True,**dict(args,id="other"))
            assert Path(call("native_preview",**args)["path"]).read_bytes()==b"image"
            assert call("review_sync",**area)["total"]==2
            call("preview_changes",**area)
            assert not local.exists()
            files=root/"workspace/outputs"
            part=os.urandom(530000)
            (files/"study/data.png").write_bytes(part)
            (files/doc).write_text("new text\n")
            (files/"study/table.csv").write_text("a,b\n")
            for _ in range(70):
                listed=call("published_files",**view)
                if len(listed["files"])==4:break
                time.sleep(.1)
            assert len(listed["files"])==4
            big=dict(**view,listing=listed["listing"],path="study/data.png")
            chunk=base64.b64decode(call("published_read",**big)["data"])
            assert len(chunk)==384<<10
            assert chunk+base64.b64decode(call("published_read",**big,start=len(chunk))["data"])==part
            (local/"study").mkdir(parents=True)
            (local/doc).write_text("old text\n")
            os.utime(local/doc,(1000,1000))
            patch=call("review_diff",**area,path=doc)["patch"]
            assert "+new text" in patch and "-old text" in patch
            patchfile=call("native_preview",**view,path=doc,action="diff",listing=listed["listing"])
            assert Path(patchfile["path"]).read_text()==patch
            assert "5 updates" in call("sync_outputs",**area)["output"]
            assert (local/path).read_bytes()==b"image" and (local/"study/data.png").read_bytes()==part
            assert not (local/"study/raw").exists() and (local/"past/report/conclusion.md").read_text()=="original"
            assert not call("review_sync",**area)["changes"]
            assert "0 updates" in call("sync_outputs",**area)["output"]
            (files/doc).unlink()
            for _ in range(70):
                if call("review_sync",**area)["total"]==4:break
                time.sleep(.1)
            assert call("review_sync",**area)["total"]==4
            call("published_read",fail=True,**view,listing=listed["listing"],path=doc)
            assert call("review_sync",**area)["removals"]==[doc]
            assert (local/doc).read_text()=="new text\n"
            call("sync_outputs",**area)
            assert not (local/doc).exists()
            assert not (root/"home/private/transfer.json").exists()
            # Run the native scheduled command in the same disposable profile.
            import shutil
            bundle=root/"client"
            bundle.mkdir()
            exe=bundle/"kuromimi-mcp"
            shutil.copy2(binary,exe)
            for rel in ("ui","plugin.json","assets"):
                src=base/"plugins/kuromimi"/rel
                shutil.copytree(src,bundle/rel) if src.is_dir() else shutil.copy2(src,bundle/rel)
            cmd=[exe,"--sync","test","/isolated","--watch"]
            def wait_for(predicate):
                for _ in range(100):
                    if predicate():return
                    if watch.poll() is not None:raise AssertionError("watcher exited")
                    time.sleep(.05)
                raise AssertionError("no sync event")
            watch=subprocess.Popen(cmd)
            try:
                import uuid
                tag=uuid.uuid5(uuid.NAMESPACE_URL,"test:/isolated").hex
                wait_for(lambda:(root/"home/cache"/("watch-"+tag+".lock")).exists())
                subprocess.run(cmd,check=True,timeout=5)
                for html in ("study/page.html", "study/fig/one/graph.HTML", "study/tab/sheet.htm", "study/report/index.html", "study/raw/hidden.html"):
                    (files/html).parent.mkdir(exist_ok=True,parents=True)
                    (files/html).write_text("<p>html</p>")
                    if "/raw/" not in html:
                        wait_for(lambda:(local/html).exists() and (local/html).read_text()=="<p>html</p>")
                assert not (local/"study/raw/hidden.html").exists()
                docs=call("published_files",**view)
                assert {f["path"] for f in docs["files"] if f["path"].lower().endswith((".htm",".html"))}=={"study/page.html","study/fig/one/graph.HTML","study/tab/sheet.htm","study/report/index.html"}
                (files/doc).write_text("updated after sync\n")
                wait_for(lambda:(local/doc).exists() and (local/doc).read_text()=="updated after sync\n")
                (files/doc).unlink()
                inventory=root/"home/private/sync-test-scope.files.json"
                wait_for(lambda:doc not in json.loads(inventory.read_text()))
                assert not (local/doc).exists()
                temp=files/"study/other"
                (temp/"empty").mkdir(parents=True)
                (temp/"raw").mkdir()
                (temp/"raw/no.dat").write_bytes(b"private")
                (temp/".hidden").write_bytes(b"hidden")
                (temp/"arbitrary.dat").write_bytes(b"contents")
                (temp/"no-extension").write_bytes(b"binary")
                target=local/"study/other"
                wait_for(lambda:(target/"empty").is_dir() and (target/"no-extension").exists())
                assert not (target/"raw").exists() and (target/".hidden").read_bytes()==b"hidden"
                assert (target/"arbitrary.dat").read_bytes()==b"contents"
                temp.rename(files/"study/moved")
                moved=local/"study/moved"
                wait_for(lambda:not target.exists() and (moved/"empty").is_dir())
                (files/"study/moved/no-extension").rename(files/"study/renamed")
                wait_for(lambda:(local/"study/renamed").is_file() and not (moved/"no-extension").exists())
                (moved/"local-only").write_text("keep")
                shutil.rmtree(files/"study/moved")
                wait_for(lambda:not (moved/"empty").exists() and not (moved/"arbitrary.dat").exists())
                assert (moved/"local-only").read_text()=="keep"
                print("PASS private mirror, nested raw exclusion, empty directories, moves and local-only protection")
                assert (local/"study/data.png").read_bytes()==part
            finally:
                watch.terminate()
                watch.wait(5)
            (files/"study/renamed").unlink()
            # A one-time experiment pull or a reconnect must reconcile offline deletions.
            for _ in range(100):
                if "study/renamed" in call("review_sync",**area)["removals"]:break
                time.sleep(.05)
            call("sync_outputs",**area,experiment="study")
            assert not (local/"study/renamed").exists()
            assert (local/"past/report/conclusion.md").read_text()=="original"
            (files/"study/data.png").unlink()
            time.sleep(.45)
            watch=subprocess.Popen(cmd)
            try:
                wait_for(lambda:not (local/"study/data.png").exists())
            finally:
                watch.terminate()
                watch.wait(5)
            # A filtered watch must neither erase other experiments' ledger entries nor
            # remove their local files, even with a new full snapshot on reconnect.
            selection=root/"home/private/sync-test-scope.automatic.json"
            selection.write_text(json.dumps(dict(scope=area,names=["study"])))
            (files/"past/report/conclusion.md").unlink()
            (files/"study/check").write_text("selected")
            time.sleep(.4)
            watch=subprocess.Popen(cmd)
            try:
                wait_for(lambda:(local/"study/check").exists())
                key="past/report/conclusion.md"
                assert key in json.loads(inventory.read_text()) and (local/key).is_file()
            finally:
                watch.terminate()
                watch.wait(5)
                selection.unlink()
            (files/"past/report/conclusion.md").write_text("original")
            (files/"study/check").unlink()
            time.sleep(.4)
            # An invalid local ledger prevents deletion. Restoring it allows reconciliation.
            saved=inventory.read_bytes()
            inventory.write_text("invalid")
            call("sync_outputs",fail=True,**area)
            assert (local/"study/check").read_text()=="selected"
            inventory.write_bytes(saved)
            call("sync_outputs",**area)
            assert not (local/"study/check").exists()
            print("PASS selected scope, reconnect, invalid index and manual reconciliation")
            print("native MCP sessions, scoped previews, batch and incremental sync passed")
        finally:
            proc.stdin.close()
            proc.wait(10)


def check(binary, root):
    os.environ["KUROMIMI_HOME"] = str(root / "home")
    key=root/"home/private/publication"
    key.parent.mkdir(parents=True)
    subprocess.run(["ssh-keygen","-q","-t","ed25519","-N","","-f",key],check=True)
    device=" ".join(key.with_suffix(".pub").read_text().split()[:2])
    path = root / "workspace"
    for name in ["experiments/study/one", "outputs/study/fig/one", "outputs/study/raw", ".explore/1", "experiments/past"]:
        (path/name).mkdir(parents=True)
    index = {"versions":[{"version":1,"experiments":["past"]},{"version":2}], "goal":"goal","revision":"A","devices":[device]}
    (path/".explore/index.json").write_text(json.dumps(index))
    (path/".explore/1/mainline.md").write_text("Intro")
    (path/"outputs/past/report").mkdir(parents=True)
    (path/"outputs/past/report/conclusion.md").write_text("original")
    (path/"outputs/study/raw/data.csv").write_text("private")
    name = "study/fig/one/plot.png"
    file = path/"outputs"/name
    file.write_bytes(b"image")
    (root/"access").mkdir()
    acl = dict(id="scope", workspace="/isolated", root=str(path), admin=device, accessRevision="r", members={})
    (root/"access/scope.json").write_text(json.dumps(acl))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen([binary,"-listen",f"127.0.0.1:{port}","-data",str(root)])
    try:
        for _ in range(100):
            if (root/"cert.pem").exists() or proc.poll() is not None:
                break
            time.sleep(.05)
        c = Probe(root,port,key,device)
        packet = c.inventory()
        assert packet["experiments"] == ["study"] and c.inventory(version=1)["experiments"] == ["past"]
        assert list(packet["units"]["study"]) == [name]
        meta = packet["units"]["study"][name]
        assert c.read(name,meta) == b"image"
        assert c.inventory(experiment="study",conclusion=1)["text"]==""
        assert c.inventory(experiment="past",version=1,conclusion=1)["text"]=="original"
        try:
            c.inventory(experiment="past",conclusion=1)
            raise AssertionError("wrong edition")
        except ValueError:
            pass
        connection=c.connection()
        url=c.base+"file?"+urlencode(dict(path=name,mtime=meta[1]))
        for part,status,payload in [("1-3",206,b"mag"),("-2",206,b"ge"),("5-",416,b"")]:
            connection.request("GET",url,headers={"Authorization":"Bearer "+c.login(),"Range":"bytes="+part})
            with connection.getresponse() as response:
                assert response.status==status and response.read()==payload
        connection.close()
        assert c.inventory(experiment="study",text=name)["text"]=="image"
        with c.request("batch",body=json.dumps([dict(path=name,mtime=meta[1],size=5)])) as r:
            assert r.read()==b"image"
        with c.request("document",dict(version=1,path="mainline.md")) as r:
            assert r.read()==b"Intro"
        with c.request("summary") as response:assert "devices" not in json.load(response)
        with c.request("activity") as r:
            view=json.load(r)
            assert view["folders"]["study/one"]["code"].count("-")==2
            visit=view["items"]["e:study"]["id"]
        with c.request("activity",body=json.dumps(dict(visit=visit))) as r:
            assert json.load(r)["items"]["e:study"]["people"]["0"]["viewed"]
        inv=c.signed("create",workspace="/isolated",role="read",profile={"server":"example"})
        assert c.signed("list",workspace="/isolated")["invites"][0]["invite"]==inv["invite"]
        c.signed("withdraw",workspace="/isolated",invite=inv["invite"])
        if len(sys.argv)>1:
            native(Path(sys.argv[1]).resolve(),root,port)
            packet=c.inventory()
        file.write_bytes(b"second")
        for _ in range(70):
            delta=c.inventory(since=packet["rev"])
            if delta["rev"]!=packet["rev"]:
                break
            time.sleep(.1)
        assert delta["partial"] and delta["units"]["study"][name][0]==6,delta
        try:
            c.read(name,meta)
            raise AssertionError("stale metadata accepted")
        except ValueError:
            pass
        assert next(c.changes(""))==delta["rev"]
        # Editing a policy cannot silently overwrite a newer revision. Explicit
        # exceptions are individually visible only through manual inventory.
        with c.request("policy") as reply:
            policy=json.load(reply)
        proposed=dict(revision=policy["revision"],policy=dict(extensions=["abc"],manual=["study/raw/data.csv","study/.notes.md"]))
        (path/"outputs/study/.notes.md").write_text("notes")
        (path/"outputs/study/custom.abc").write_text("custom")
        (path/"outputs/study/report.partial.csv").write_text("partial")
        with c.request("policy",body=json.dumps(proposed)) as reply:
            current=json.load(reply)
            assert current["revision"]!=policy["revision"]
        for invalid,status in [(proposed,409),
                (dict(revision=current["revision"],policy=dict(manual=["study/../past/record.md"])),400)]:
            try:
                with c.request("policy",body=json.dumps(invalid)):
                    raise AssertionError("invalid policy accepted")
            except ValueError as exc:
                assert exc.args[0]==status,exc
        expected={"study/.notes.md","study/raw/data.csv","study/report.partial.csv"}
        for _ in range(100):
            manual=c.inventory(experiment="study",manual=1)
            if set(manual["manual"])==expected:break
            time.sleep(.05)
        assert set(manual["manual"])==expected,manual
        ordinary=c.inventory(experiment="study")
        assert "study/custom.abc" in ordinary["units"]["study"]
        assert not expected.intersection(ordinary["units"]["study"])
        assert c.read("study/raw/data.csv",manual["units"]["study"]["study/raw/data.csv"])==b"private"
        print("publication policy revision, formats, manual exceptions and automatic exclusion passed")
    finally:
        proc.terminate()
        proc.wait(5)


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as tmp:
        check(base/"syncd/target/debug/kuromimi-sync", Path(tmp).resolve())
