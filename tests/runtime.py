"""Exercise the native dispatcher with an isolated SSH stdio transport."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

base = Path(__file__).resolve().parents[1]
binary = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp).resolve()
    home=root/"local"
    workspace=root/"project"
    registry=root/".local/share/kuromimi"
    for directory in (workspace,registry/"access",home/"private",home/"config"):
        directory.mkdir(parents=True)
    acl=dict(id="demo",workspace=str(workspace),admin="test",members={},accessRevision="r")
    (registry/"access/demo.json").write_text(json.dumps(acl))
    (home/"config/servers.json").write_text(json.dumps({"alias":{"transport":"linux"}}))
    (home/"private/ssh_config").touch()
    ssh=root/"ssh"
    ssh.write_text("""#!/bin/sh
echo started >> "$HOME/count"
if test -f "$HOME/snapshot"; then
    echo ready
    while read -r request; do cat "$HOME/snapshot"; echo; done
    exit
fi
for arg do command=$arg; done
# Execute the same helper built for this test host, never the bundled Linux ELF.
mode=--read
case "$command" in *--once) mode=--once;; esac
if test -f "$HOME/disconnect"; then mode=--once; fi
command="$(printf '%s\\n' "$command" | sed '$d') && exec \"$TEST_HELPER\" $mode"
exec /bin/sh -c "$command"
""")
    ssh.chmod(0o700)
    subprocess.run(["cargo","build","--locked","--manifest-path",base/"backend/agent/Cargo.toml"],check=True)
    env=dict(os.environ,TEST_HELPER=str(base/"backend/agent/target/debug/kuromimi-agent"),HOME=str(root),KUROMIMI_HOME=str(home),PATH=str(root)+os.pathsep+os.environ["PATH"])
    plugin=base/"plugins/kuromimi"
    other=root/"second"
    other.mkdir()
    (registry/"workspaces.json").write_text(json.dumps({"demo":str(workspace),"second":str(other)}))
    (registry/"access/second.json").write_text(json.dumps(dict(acl,id="second",workspace=str(other))))
    # No real desktop, agent, user identity or account participates in these checks.
    fake=root/"advisor"
    fake.write_text("""#!/bin/sh
while test "$#" -gt 0; do
    if test "$1" = --output-last-message; then
        cat >/dev/null
        printf '%s\\n' '{"content": "[\\"0\\"]"}' > "$2"
        exit 0
    fi
    shift
done
exit 1
""")
    fake.chmod(0o700)
    proc=subprocess.Popen([binary,"--plugin-dir",plugin],env=env,text=True,
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE)
    def send(i,method,params=None):
        print(json.dumps(dict(id=i,jsonrpc="2.0",method=method,params=params or {})),file=proc.stdin,flush=True)
    def receive():
        msg=json.loads(proc.stdout.readline())
        assert "result" in msg and not msg["result"].get("isError"),msg
        return msg
    try:
        send(1,"initialize")
        assert receive()["result"]["serverInfo"]["name"]=="kuromimi"
        send(2,"tools/list")
        assert receive()["result"]["tools"]
        args=dict(server="alias",workspace=str(workspace),id="demo",action="overview")
        for i in range(3,6):
            send(i,"tools/call",dict(name="explore_state",arguments=args))
            msg=receive()
            assert msg["result"]["structuredContent"]["role"]=="pending",msg
        assert (root/"count").read_text().splitlines()==["started"]
        send(6,"tools/call",dict(name="explore_state",arguments=args))
        send(7,"ping")
        assert {receive()["id"],receive()["id"]}=={6,7}
        send(8,"tools/call",dict(name="panel_start",arguments=dict(server="alias",workspace=str(workspace))))
        status=receive()["result"]["structuredContent"]
        assert status["overview"]["role"]=="pending" and status["overview"]["experiments"]==[]
        assert (root/"count").read_text().splitlines()==["started","started"]
        send(9,"tools/call",dict(name="explore_state",arguments=dict(args,workspace=str(other),id="second")))
        assert receive()["result"]["structuredContent"]["role"]=="pending"
        assert len((root/"count").read_text().splitlines())==3
        # Two identical requests sent while the first is waiting on SSH must share one read.
        for i in range(10,12):
            send(i,"tools/call",dict(name="explore_state",arguments=args))
        assert {receive()["id"],receive()["id"]}=={10,11}
        assert len((root/"count").read_text().splitlines())==4
        # A reused interpreter must check the current ACL and proof on every read.
        key=home/"private/publication"
        subprocess.run(["ssh-keygen","-q","-t","ed25519","-N","","-f",key],check=True,env=env)
        public=" ".join(key.with_suffix(".pub").read_text().split()[:2])
        access=registry/"access/demo.json"
        access.write_text(json.dumps(dict(acl,admin=public)))
        send(12,"tools/call",dict(name="explore_state",arguments=args))
        assert receive()["result"]["structuredContent"]["role"]=="full"
        assert len((root/"count").read_text().splitlines())==4
        (workspace/"paper.md").write_text("result")
        read=dict(name="read_file",arguments=dict(server="alias",workspace=str(workspace),path="paper.md"))
        (root/"disconnect").touch()
        send(13,"tools/call",read)
        assert receive()["result"]["structuredContent"]["text"]=="result"
        (root/"disconnect").unlink()
        send(14,"tools/call",read)
        assert receive()["result"]["structuredContent"]["text"]=="result"
        assert len((root/"count").read_text().splitlines())==6
        access.write_text(json.dumps(acl))
        send(15,"tools/call",read)
        assert json.loads(proc.stdout.readline())["result"]["isError"]
        assert len((root/"count").read_text().splitlines())==6
        # Host failures and ID mismatches cannot erase or hide local bindings.
        import sqlite3
        launcher=root/"codex"
        for name in ["open","xdg-open"]:
            stub=root/name
            stub.write_text("#!/bin/sh\nexit 0\n")
            stub.chmod(0o700)
        launcher.write_text("""#!/usr/bin/env python3
import sys,json,os
from pathlib import Path
root=Path(os.environ["HOME"])
uid="6ddac85f-6ba5-4606-844c-590d381db073"
loaded=False
for raw in sys.stdin:
    q=json.loads(raw)
    if "id" not in q:continue
    reply={"id":q["id"],"result":{}}
    if q["method"]=="thread/start":
        loaded=True
        if (root/"continuation-chat").exists(): uid="38c74a24-d81e-447a-9991-30a816a1ec62"
        if q["params"].get("sandbox")=="read-only": uid="71cac85f-6ba5-4606-844c-590d381db074"
        (root/"cwd").write_text(q["params"]["cwd"])
        reply["result"]={"thread":{"id":uid,"cwd":q["params"]["cwd"],"projectId":None},"sandbox":{"type":"readOnly"},"approvalPolicy":"never"}
    elif q["method"]=="thread/resume":
        tid=q["params"]["threadId"]
        assert q["params"]["excludeTurns"]
        if (root/"writer").exists():
            reply={"id":q["id"],"error":{"code":-32600,"message":"thread "+tid+" "+(root/"writer").read_text()}}
        else:
            loaded=True
            if "cwd" in q["params"]: (root/"cwd").write_text(q["params"]["cwd"])
            reply["result"]={"thread":{"id":tid,"cwd":(root/"cwd").read_text()},"sandbox":{"type":"readOnly"},"approvalPolicy":"never"}
    elif q["method"]=="thread/inject_items":
        assert loaded
        with (root/"deliveries").open("a") as f:print(json.dumps(q["params"],ensure_ascii=False),file=f)
    elif q["method"]=="project/list":
        reply["result"]={"data":[{"id":"rebuilt","roots":[{"path":(root/"cwd").read_text()}]}]}
    elif q["method"]=="thread/read":
        tid=q["params"]["threadId"]
        assert q["params"]["includeTurns"] is False
        if tid in (uid,"71cac85f-6ba5-4606-844c-590d381db074"):
            uid=tid
            cwd=(root/"cwd").read_text()
            reply["result"]={"thread":{"id":uid,"cwd":cwd,"projectId":None if (root/"no-project").exists() else "rebuilt","status":{"type":"idle"}}}
        elif tid=="gone":reply={"id":q["id"],"error":{"code":-32600,"message":"thread not found: gone"}}
        elif tid=="busy":reply={"id":q["id"],"error":{"code":-32001,"message":"timeout"}}
        else:reply["result"]={"thread":{"id":tid if tid!="mismatch" else "other","archived":tid!="live"}}
    print(json.dumps(reply),flush=True)
""")
        launcher.chmod(0o700)
        area=dict(server="alias",workspace=str(workspace))
        send(16,"tools/call",dict(name="chat_list",arguments=area))
        assert receive()["result"]["structuredContent"]["chats"]==[]
        db=sqlite3.connect(home/"conversations/chats.sqlite3")
        db.execute("CREATE TABLE IF NOT EXISTS codex_chats(server TEXT,workspace TEXT,experiment TEXT,version TEXT,binding TEXT PRIMARY KEY,thread TEXT,environment TEXT,state TEXT)")
        for tid in ("live","gone","archived","mismatch","busy","deleted"):
            db.execute("INSERT INTO codex_chats VALUES(?,?,?,?,?,?,?,?)",("alias",str(workspace),"study","note:"+tid,tid,tid,None,"deleted" if tid=="deleted" else "ready"))
        db.commit()
        send(17,"tools/call",dict(name="panel_pin",arguments=dict(**area,experiment="study",binding="live",action="pin")))
        assert receive()["result"]["structuredContent"]["chat"]==["live"]
        send(18,"tools/call",dict(name="chat_list",arguments=area))
        view=receive()["result"]["structuredContent"]
        assert view["pins"]["chat"]==["live"]
        assert [x["note"] for x in view["chats"]]==["busy","mismatch","archived","gone","live"],view
        assert all("thread" not in x for x in view["chats"])
        assert db.execute("SELECT count(*) FROM codex_chats").fetchone()[0]==6
        db.close()
        # Compare the exact omitted sources for long, multi-edition trees.
        # No user profile, live host or actual research files participate.
        os.environ["KUROMIMI_HOME"]=str(home)
        snapshot=dict(versions=[],devices=[],members={},admin=None,leaves={},conclusions={},
                      goal="goal",revision="isolated",archived=[])
        for number in range(1,11):
            experiments=[f"e-{number}-{n}" for n in range(8)]
            snapshot["experiments"]=experiments
            snapshot["versions"].append(dict(version=number,summary='中文 "abc" '*(400 if number>4 else 5),
                basis=[f"e-{number-1}-1"],experiments=experiments,archived=[experiments[-1]]))
            for n,name in enumerate(experiments):
                snapshot["leaves"][name]=dict(verdict="refute",included=n!=3,hypothesis="目标 🌱"*120)
                snapshot["conclusions"][name]="# 校验。后续推导"
        expect=json.loads((base/"tests/context-limits.json").read_bytes())
        assert expect and expect["10"]["byFocus"]
        (root/"snapshot").write_text(json.dumps(snapshot))
        send(19,"tools/call",dict(name="explore_state",arguments=dict(args,id="second",workspace=str(other))))
        assert receive()["result"]["structuredContent"]["contextLimits"]==expect
        (root/"snapshot").unlink()
        # Exercise real signing, one-shot commits and draft isolation in the disposable workspace.
        import base64
        access.write_text(json.dumps(dict(acl,admin=public)))
        account=dict(**area,id="demo")
        def request(name,fail=False,**extra):
            send(21,"tools/call",dict(name=name,arguments=dict(**account,**extra)))
            msg=json.loads(proc.stdout.readline())
            assert bool(msg["result"].get("isError"))==fail,(name,str(msg)[:210])
            return msg["result"].get("structuredContent")
        state=request("explore_state")
        def prepare(action,body):
            change=dict(version=1,revision=state["revision"],scope=[state["experiments"],state["archived"]],
                        files={"mainline.md":base64.b64encode(body.encode()).decode()})
            if action=="publish":
                change["files"]["sample.csv"]=base64.b64encode(b"score\\n1").decode()
            return request("explore_prepare",action=action,content=json.dumps(change))
        publish=prepare("publish","# 初代研究")
        assert not (workspace/".explore/1/mainline.md").exists()
        request("explore_confirm",**publish)
        request("explore_confirm",fail=True,**publish)
        native=request("native_preview",path="attachments/sample.csv",version="1")
        assert Path(native["path"]).read_bytes()==b"score\\n1" and native["uri"].startswith("file:")
        request("native_preview",path="attachments/missing.csv",version="1",fail=True)
        print("PASS authorized native attachment and missing file rejection")
        assert (workspace/".explore/1/mainline.md").read_text()=="# 初代研究"
        state=request("explore_state")
        request("mainline_propose",revision=state["revision"],path="mainline.md",content="# 修订\n😀")
        draft=request("explore_draft",revision=state["revision"])["draft"]
        assert draft["content"]=="# 修订\n😀"
        assert (workspace/".explore/1/mainline.md").read_text()=="# 初代研究"
        request("mainline_propose",revision=state["revision"],path="mainline.md",content="# 第二份草稿")
        pending_drafts=request("explore_draft",revision=state["revision"])["drafts"]
        assert [item["content"] for item in pending_drafts]==[draft["content"],"# 第二份草稿"]
        edit=prepare("revise",draft["content"])
        request("explore_confirm",**edit)
        assert request("mainline_read")["documents"]["mainline.md"]==draft["content"]
        latest=request("explore_state")
        pending_drafts=request("explore_draft",revision=latest["revision"])["drafts"]
        assert len(pending_drafts)==1 and pending_drafts[0]["stale"]
        request("explore_discard",revision=latest["revision"],ticket=pending_drafts[0]["ticket"])
        assert request("explore_state")["draft"] is None
        print("PASS native read dispatch, binding visibility, context limits, signed publication and revision")
        for name in ["experiments/study/one","experiments/study/two","outputs/study/one","outputs/study/tab/one","outputs/study/raw/one","experiments/other/one"]:
            (workspace/name).mkdir(parents=True,exist_ok=True)
        assert request("conclusion_read",experiment="study")["text"]==""
        revision=request("conclusion_read",experiment="study")["revision"]
        request("conclusion_save",experiment="study",content="结果",revision=revision)
        request("conclusion_save",fail=True,experiment="study",content="覆盖",revision=revision)
        request("explore_leaf_save",experiment="study",hypothesis="测试目的",verdict="support")
        request("explore_leaf_save",experiment="study",included=True)
        assert request("explore_state")["leaves"]["study"]["included"]
        for folder in ("one","two"):
            (workspace/"outputs/study"/folder).mkdir(exist_ok=True)
            (workspace/"outputs/study"/folder/"plot.png").write_bytes(b"test")
        request("explore_leaf_save",experiment="study",evidence=["one/plot.png","two/plot.png"])
        request("delete_subexperiment",fail=True,experiment="study",target="one/nested")
        request("delete_subexperiment",fail=True,experiment="study",target="..")
        assert (workspace/"experiments/study/one").is_dir()
        request("delete_subexperiment",experiment="study",target="one")
        assert request("explore_state")["leaves"]["study"]["evidence"]==["outputs/study/two/plot.png"]
        assert not (workspace/"experiments/study/one").exists()
        assert not (workspace/"outputs/study/raw/one").exists()
        assert (workspace/"experiments/other/one").is_dir()
        assert (workspace/"experiments/study/two").is_dir()
        pending=request("experiment_prepare",experiment="other",action="delete")
        request("experiment_confirm",fail=True,experiment="other",action="delete",ticket=pending["ticket"],confirm="study")
        request("experiment_confirm",fail=True,experiment="other",action="delete",ticket=pending["ticket"],confirm="other")
        assert (workspace/"experiments/other/one").exists()
        for action in ["archive","restore"]:
            token=request("experiment_prepare",experiment="other",action=action)["ticket"]
            request("experiment_confirm",experiment="other",action=action,ticket=token,confirm="other")
        assert (workspace/"experiments/other/one").exists()
        for name,target in [("other","renamed"),("renamed","other")]:
            scope=dict(experiment=name,action="rename",target=target)
            ticket=request("experiment_prepare",**scope)["ticket"]
            request("experiment_confirm",ticket=ticket,confirm=name,**scope)
            assert not (workspace/"experiments"/name).exists()
            assert (workspace/"experiments"/target/"one").is_dir()
        print("PASS independent inclusion, stale edits, scoped subexperiment removal, archive and restore")
        import shutil
        bundle=root/"cli"
        bundle.mkdir()
        for rel in ["assets","ui","plugin.json","skills"]:
            src=plugin/rel
            if src.is_dir():shutil.copytree(src,bundle/rel)
            else:shutil.copy2(src,bundle/rel)
        exe=bundle/"kuromimi-mcp"
        shutil.copy2(binary,exe)
        payload=bytes(range(256))*4101
        (workspace/"samples.bin").write_bytes(payload)
        assert subprocess.check_output([exe,"--cli","--server","alias","--workspace",workspace,"read","samples.bin","--raw"],env=env,timeout=15)==payload
        assert len(list((root/".cache/kuromimi").glob("agent-*")))==1
        def host(name,fail=False,**kwargs):
            send(27,"tools/call",dict(name=name,arguments=dict(**area,**kwargs)))
            reply=json.loads(proc.stdout.readline())["result"]
            assert bool(reply.get("isError"))==fail,(name,str(reply)[:260])
            return reply.get("structuredContent")
        # A concurrent panel in a different process used to reject both reads.
        if os.name == "posix":
            import fcntl
            for component in ("gpu","terminal"):
                with (home/f"cache/active-codex-{component}.lock").open("a") as lock:
                    fcntl.flock(lock,fcntl.LOCK_EX)
                    snapshot=host("monitor_frame",component=component)
                    assert ("devices" if component=="gpu" else "frames") in snapshot
            print("PASS independent monitor snapshots while another client holds legacy locks")
        # Use a private socket even when a developer already has a live study session.
        tmux = shutil.which("tmux")
        if tmux and os.name == "posix":
            import shlex,time
            socket = root/"tmux.sock"
            wrapper = root/"tmux"
            wrapper.write_text("#!/bin/sh\nexec "+shlex.join([tmux,"-S",str(socket),"-f","/dev/null"])+' "$@"\n')
            wrapper.chmod(0o700)
            try:
                unit=dict(experiment="study")
                def frame(running,text):
                    for _ in range(60):
                        data=host("monitor_frame",component="terminal",**unit)
                        if data["running"]==running and data["frames"] and text in data["frames"][0]["text"]:
                            return
                        time.sleep(.1)
                    raise AssertionError(data)
                assert host("start_experiment",command="echo first; exec sleep 25",**unit)["state"]=="started"
                frame(True,"first")
                # Never silently substitute the default terminal for a requested pane.
                current=host("monitor_frame",component="terminal",**unit)
                assert current["pane"] and current["frames"]
                gone=host("monitor_frame",component="terminal",pane="%9999999",**unit)
                assert not gone["pane"] and not gone["frames"]
                assert host("experiment_status",**unit)["sessions"]["study"][0]["managed"]
                for action in ("archive","delete"):
                    request("experiment_prepare",**unit,action=action,fail=True)
                assert host("resume_experiment",command="echo duplicate",**unit)["state"]=="running"
                host("stop_experiment",**unit)
                frame(False,"first")
                assert host("resume_experiment",command="echo second; exec sleep 25",**unit)["state"]=="resumed"
                frame(True,"second")
                resumed=host("monitor_frame",component="terminal",**unit)
                assert resumed["pane"]==current["pane"] and len(resumed["tasks"])==1
                assert host("start_experiment",command="echo duplicate",**unit)["state"]=="running"
                host("stop_experiment",**unit)
                print("PASS isolated tmux task, terminal, lifecycle guard and resume")
            finally:
                if socket.is_socket():
                    subprocess.run([tmux,"-S",socket,"kill-server"],env=env,timeout=5)
                wrapper.unlink()
        scope=dict(experiment="study",note="new")
        receipt=host("chat_prepare",action="add",environment="system",**scope)
        opened=host("chat_confirm",**scope,ticket=receipt["ticket"],confirm=receipt["title"])
        assert opened["opened"]
        binding=opened["binding"]
        deliveries=root/"deliveries"
        assert "测试目的" in deliveries.read_text() and "结果" in deliveries.read_text()
        host("chat_open",binding=binding,**scope)
        assert len(deliveries.read_text().splitlines())==1
        request("explore_leaf_save",experiment="study",hypothesis="修正目标")
        host("chat_open",binding=binding,**scope)
        assert len(deliveries.read_text().splitlines())==2 and "修正目标" in deliveries.read_text()
        request("explore_leaf_save",experiment="study",hypothesis="测试目的")
        cwd=(root/"cwd").read_text()
        # A foreign project must fail before any recovery prompt. Projectless
        # threads with a moved cwd can return to the original folder in place.
        (root/"cwd").write_text(str(root))
        host("chat_open",fail=True,binding=binding,**scope)
        (root/"no-project").touch()
        for changed in (root, root/"missing-dir"):
            (root/"cwd").write_text(str(changed))
            assert host("chat_open",binding=binding,**scope)==dict(unavailable=True,workspaceChanged=True)
            assert len(deliveries.read_text().splitlines())==2
        # A stale panel must never replace a thread that still exists.
        stale=host("chat_prepare",action="rebuild",binding=binding,**scope)
        host("chat_confirm",fail=True,**scope,ticket=stale["ticket"],confirm=stale["title"])
        assert (root/"cwd").read_text()==str(root/"missing-dir")
        repair=host("chat_prepare",action="repair",binding=binding,**scope)
        assert host("chat_confirm",**scope,ticket=repair["ticket"],confirm=repair["title"])["binding"]==binding
        assert (root/"cwd").read_text()==cwd
        (root/"no-project").unlink()
        with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
            assert db.execute("SELECT thread FROM codex_chats n JOIN binding b ON b.local=n.binding WHERE b.id=?",[binding]).fetchone()==("6ddac85f-6ba5-4606-844c-590d381db073",)
            db.execute("UPDATE conversation SET version='note:peer' WHERE id=?",[binding])
        db.close()
        # panel_start can expose the peer name before the first chat_list poll.
        assert host("chat_open",binding=binding,experiment="study",note="peer")["opened"]
        assert not host("chat_list")["reconcile"]
        # Legacy experiment titles are valid only for the same note and workspace.
        with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
            local=db.execute("SELECT local FROM binding WHERE id=? AND agent='codex'",[binding]).fetchone()[0]
        db.close()
        marker=home/"conversations/codex"/local/"AGENTS.md"
        original=marker.read_text()
        legacy=original.replace("KuroMimi-study-peer","Lapen-study-peer")
        assert legacy!=original
        marker.write_text(legacy)
        assert host("chat_open",binding=binding,experiment="study",note="peer")["opened"]
        marker.write_text(legacy.replace('"note":"peer"','"note":"other"'))
        host("chat_open",fail=True,binding=binding,experiment="study",note="peer")
        marker.write_text(original)
        print("PASS Codex RPC double, null and rebuilt project IDs, context refresh and offline rename")
        # The desktop and a fresh app-server do not share loaded threads.
        theory=dict(experiment="@mainline-1", note="reopen")
        ticket=host("chat_prepare",action="add",environment="只读",**theory)
        theory["binding"]=host("chat_confirm",**theory,ticket=ticket["ticket"],confirm=ticket["title"])["binding"]
        assert host("chat_open",**theory)["opened"]
        writer=root/"writer"
        writer.write_text("already has an active writer")
        assert host("chat_open",**theory)["opened"]
        with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
            tid,local=db.execute("SELECT thread,binding FROM codex_chats WHERE experiment='@mainline-1'").fetchone()
            db.execute("UPDATE codex_chat_context SET cursor='{}' WHERE binding=?",[local])
            db.execute("DELETE FROM reference WHERE id=?",[theory["binding"]])
            db.execute("INSERT INTO message(id,agent,origin,external,role,body,attachments) VALUES(?,'antigravity','peer','m','user','history-item','[]')",[theory["binding"]])
        evidence="outputs/study/quote.md"
        (workspace/evidence).write_text("quoted text only")
        assert host("chat_cite",**theory,path=evidence)["deferred"]
        assert host("chat_cite",**theory,path="outputs/study/two/plot.png")["deferred"]
        for _ in range(2):
            assert host("chat_open",**theory)["opened"]
        assert not db.execute("SELECT 1 FROM reference WHERE id=?",[theory["binding"]]).fetchone()
        assert not db.execute("SELECT 1 FROM received WHERE local=?",[local]).fetchone()
        def receipts():
            return next(c for c in host("chat_list")["chats"] if c["binding"]==theory["binding"])["agents"]["codex"]
        assert receipts()["waiting"]==3 and receipts()["stale"]==0
        def submit(path):
            e=dict(session_id=tid,turn_id="next",hook_event_name="UserPromptSubmit",prompt="question",cwd=str(path))
            return json.loads(subprocess.check_output([binary,"--codex-hook"],input=json.dumps(e).encode(),env=env))
        def outdated_marker(agent, key):
            path=home/"conversations"/agent/key/"AGENTS.md"
            current=path.read_text()
            assert "save_markdown" in current
            path.write_text("# KuroMimi theory (read-only)\n"+current.splitlines()[1]+"\nNever use other tools, run commands, modify files, delegate or execute experiments.\n")
            return path,current
        assert not submit(root)
        update=submit((root/"cwd").read_text())["hookSpecificOutput"]["additionalContext"]
        assert update.count("Current causal context")==1 and "history-item" in update
        assert update.count("quoted text only")==1 and "Image snapshot saved at:" in update
        assert receipts()["waiting"]==0 and receipts()["stale"]==0
        assert db.execute("SELECT source FROM reference WHERE id=? AND kind='manual' ORDER BY source",[theory["binding"]]).fetchall()==[("f:"+evidence,),("f:outputs/study/two/plot.png",)]
        assert db.execute("SELECT origin FROM context_event WHERE id=? AND source=?",[theory["binding"],"f:"+evidence]).fetchone()==("user",)
        assert not submit((root/"cwd").read_text())
        def edit_attachment(change, files):
            args=dict(version=1,revision=request("explore_state")["revision"],change=change,files=files,
                      source="" if change=="add" else "fresh.md")
            ticket=request("explore_prepare",action="attachments",content=json.dumps(args))
            assert not request("explore_confirm",**ticket).get("contextWarning")
        edit_attachment("add",{"fresh.md":"YWJj"})
        edit_attachment("replace",{"fresh.md":"ZGVm"})
        assert receipts()["waiting"]==1
        update=submit((root/"cwd").read_text())["hookSpecificOutput"]["additionalContext"]
        assert "fresh.md" in update and "attachmentsNotLoaded" in update and "attachmentRevision" in update
        stamp=request("explore_state")["versions"][0]["attachmentRevision"]
        edit_attachment("replace",{"fresh.md":"Z2hp"})
        update=submit((root/"cwd").read_text())["hookSpecificOutput"]["additionalContext"]
        assert "fresh.md" in update and stamp not in update
        edit_attachment("delete",{})
        update=submit((root/"cwd").read_text())["hookSpecificOutput"]["additionalContext"]
        assert "fresh.md" not in update and receipts()["waiting"]==0
        print("PASS mainline attachment updates coalesce and refresh next turn, including same-name replacements")
        old,current=outdated_marker("codex",local)
        direct=submit((root/"cwd").read_text())["hookSpecificOutput"]["additionalContext"]
        assert "save_markdown" in direct and "quoted text only" not in direct
        old.write_text(current)
        assert host("chat_cite",**theory,path=evidence)["deferred"]
        (workspace/evidence).write_text("not the selected revision")
        assert not submit((root/"cwd").read_text())
        assert db.execute("SELECT COUNT(*) FROM context_event WHERE id=? AND source=?",[theory["binding"],"f:"+evidence]).fetchone()==(1,)
        assert receipts()["waiting"]==0 and receipts()["stale"]==1
        assert db.execute("SELECT payload FROM chat_injections WHERE binding=? AND delivered<0",["codex:"+local]).fetchone()==("",)
        (workspace/evidence).write_text("quoted text only")
        assert db.execute("SELECT 1 FROM reference WHERE id=? AND turn='next'",[theory["binding"]]).fetchone()
        # A directory lookup is not a receipt. Retrying a file read in a turn is idempotent.
        def theory_read(**kwargs):
            send(28,"tools/call",dict(name="theory_read",arguments=dict(**area,**kwargs),_meta=dict(threadId=tid,turnId="read-again")))
            return receive()["result"]["structuredContent"]
        assert theory_read(operation="documents",view="catalog")["view"]=="catalog"
        assert not db.execute("SELECT 1 FROM context_event WHERE turn='read-again'").fetchone()
        for _ in range(2):
            assert theory_read(operation="read",path=evidence)["text"]=="quoted text only"
        assert db.execute("SELECT count(*) FROM context_event WHERE turn='read-again'").fetchone()==(1,)
        refs=receipts()
        def origins(mode):
            return sorted(e["origin"] for r in refs[mode] if r["source"]=="f:"+evidence for e in r["events"])
        assert origins("current")==["agent","user"] and origins("latest")==["agent"],refs
        print("PASS queued and stale citations, directory without receipts, distinct origins, turn retries")
        with db:
            db.execute("UPDATE codex_chat_context SET cursor='{}' WHERE binding=?",[local])
        before=len(deliveries.read_text().splitlines())
        assert host("chat_open",**theory)["opened"]
        assert len(deliveries.read_text().splitlines())==before
        writer.unlink()
        assert host("chat_open",**theory)["opened"]
        assert len(deliveries.read_text().splitlines())==before+1
        assert not submit((root/"cwd").read_text())
        def drop_old_context(agent,key,db):
            with db:
                db.execute(f"DELETE FROM {agent}_chat_context WHERE binding=?",[key])
                db.execute("UPDATE conversation SET edition=NULL,registration=NULL WHERE id=(SELECT id FROM binding WHERE local=? AND agent=?)",[key,agent])
        drop_old_context("codex",local,db)
        assert "Reopen" in str(submit((root/"cwd").read_text()))
        assert host("chat_open",**theory)["opened"]
        assert db.execute("SELECT edition FROM conversation WHERE id=?",[theory["binding"]]).fetchone()==(1,)
        db.close()
        writer.write_text("some other failure")
        host("chat_open",fail=True,**theory)
        writer.unlink()
        print("PASS desktop writer conflict, deferred context, sparse history, unrelated errors")
        if tmux and os.name == "posix":
            wrapper.write_text("#!/bin/sh\nexec "+shlex.join([tmux,"-S",str(socket),"-f","/dev/null"])+' "$@"\n')
            wrapper.chmod(0o700)
            try:
                host("start_experiment",command="echo inspection; exec sleep 25",**unit)
                frame(True,"inspection")
                for operation in ("gpu","status","terminal"):
                    args=dict(**area,operation=operation)
                    if operation!="gpu":args.update(unit)
                    send(31,"tools/call",dict(name="theory_manage",arguments=args,_meta=dict(threadId=tid)))
                    res=receive()["result"]["structuredContent"]
                    if operation=="terminal":assert "inspection" in res["frames"][0]["text"]
                    if operation=="status":assert res["sessions"]["study"]
                assert host("experiment_status",**unit)["sessions"]["study"][0]["managed"]
                host("stop_experiment",**unit)
                print("PASS bound mainline reads GPU, status and isolated live terminal")
            finally:
                if socket.is_socket():subprocess.run([tmux,"-S",socket,"kill-server"],env=env,timeout=5)
                wrapper.unlink()
        # An imported read-only label is not an interpreter. Exercise both AGY opens
        # against a private host double, including reuse of the native thread ID.
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from threading import Thread
        methods=[]
        class Conversation(BaseHTTPRequestHandler):
            def log_message(self,*args): pass
            def do_POST(self):
                body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                methods.append(self.path.rsplit("/",1)[-1])
                if methods[-1]=="GetConversation": assert body["conversationId"]=="native"
                self.send_response(200)
                self.end_headers()
                ident="experiment-native" if "kuromimi-experiment" in body.get("tags",[]) else "native"
                self.wfile.write(json.dumps({"conversation":{"id":ident}}).encode())
        (bundle/"mcp_config.json").write_text("{}")
        with HTTPServer(("127.0.0.1",0),Conversation) as api:
            Thread(target=api.serve_forever,daemon=True).start()
            mock=dict(env,ANTIGRAVITY_LS_ADDRESS="127.0.0.1:"+str(api.server_port),ANTIGRAVITY_CSRF_TOKEN="fixture")
            with subprocess.Popen([exe],env=mock,text=True,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as agy:
                def chat(name,fail=False,metadata=None,**args):
                    print(json.dumps(dict(id=1,method="tools/call",params=dict(name=name,arguments={**area,**args},_meta=metadata if metadata is not None else ({"conversationId":"native"} if name=="theory_manage" else {})))),file=agy.stdin,flush=True)
                    reply=json.loads(agy.stdout.readline())["result"]
                    assert bool(reply.get("isError"))==fail,(name,str(reply)[:250])
                    return reply.get("structuredContent")
                for exp in ("study","@mainline-1"):
                    args=dict(experiment=exp,note="theory-check")
                    t=chat("chat_prepare",**args,action="add",environment="只读")
                    opened=chat("chat_confirm",**args,ticket=t["ticket"],confirm=t["title"])
                    if exp=="study":assert opened["conversationId"]=="experiment-native"
                assert opened["conversationId"]=="native"
                assert chat("chat_open",**args,binding=opened["binding"])["conversationId"]=="native"
                access.write_text(json.dumps(acl))
                chat("chat_open",**args,binding=opened["binding"],fail=True)
                access.write_text(json.dumps(dict(acl,admin=public)))
                assert methods==["CreateConversation","CreateConversation","GetConversation"]
                # A lazy Antigravity invocation reads the host schema, passes
                # through PreToolUse, then dispatches the inner MCP call.
                server="kuromimi_kuromimi"
                schema_dir=root/".gemini/antigravity/mcp"/server
                schema_dir.mkdir(parents=True)
                def guard(name,fields,decision="allow",thread="native",**extra):
                    event=dict(hookEventName="PreToolUse",conversationId=thread,toolCall=dict(name=name,args=fields))
                    outcome=json.loads(subprocess.check_output([exe,"--agy-hook"],env=dict(mock,**extra),input=json.dumps(event).encode()))
                    assert outcome["decision"]==decision,(name,outcome)
                    return outcome.get("overwrite",{})
                def lazy(**params):
                    fields=dict(ServerName=json.dumps(server),ToolName=json.dumps("theory_manage"),
                                Arguments=json.dumps({**area,**params}))
                    fields.update(guard("call_mcp_tool",fields))
                    return chat(json.loads(fields["ToolName"]),metadata={},**json.loads(fields["Arguments"]))
                for tool in ("theory_manage","theory_read","math_check","workspace_status"):
                    schema=schema_dir/(tool+".json")
                    schema.write_text(json.dumps({"name":tool}))
                    guard("read_file",dict(Path=json.dumps(str(schema))))
                    guard("call_mcp_tool",dict(ServerName=server,ToolName=tool,Arguments={}))
                    guard("call_mcp_tool",dict(ServerName=json.dumps(server),ToolName=json.dumps(tool),Arguments="{}"))
                    guard("mcp__kuromimi__"+tool,{})
                for target in ("run_command","call_mcp_tool","theory_manage_extra"):
                    guard("call_mcp_tool",dict(ServerName=server,ToolName=target,Arguments={"ToolName":"theory_manage"}),"deny")
                for fields in (dict(ToolName="theory_manage"),dict(ServerName=server),
                               dict(ServerName=server,ToolName=['theory_manage']),
                               dict(ServerName=server,ToolName='"theory_manage'),
                               dict(ServerName="elsewhere",ToolName="theory_manage"),
                               dict(ServerName=server,ToolName="theory_manage",toolName="run_command")):
                    guard("call_mcp_tool",fields,"deny")
                guard("call_mcp_tool",dict(ServerName=server,ToolName="theory_manage"),"deny",KUROMIMI_ANALYSIS_ONLY="1",KUROMIMI_DRAFT_IMAGES="[]")
                for path in (root/"theory_manage.json",schema_dir/"run_command.json",schema_dir.parent/"other/theory_manage.json"):
                    path.parent.mkdir(exist_ok=True)
                    path.write_text("{}")
                    guard("read_file",dict(Path=str(path)),"deny")
                (schema_dir/"math_check.json").unlink()
                (schema_dir/"math_check.json").symlink_to(root/"theory_manage.json")
                guard("read_file",dict(Path=str(schema_dir/"math_check.json")),"deny")
                guard("read_file",dict(Path=str(schema_dir/"theory_manage.json"),path=str(root/"theory_manage.json")),"deny")
                print("PASS AGY lazy tools, encoded selectors, schema reads, scope and analysis restrictions")
                read_args=dict(**area,operation="documents",view="catalog")
                chat("theory_read",metadata={},fail=True,**read_args)
                chat("theory_manage",metadata={},fail=True,operation="list")
                def receipt(tool,body):
                    params=dict(serverName=server,toolName=tool,arguments=body)
                    return guard("call_mcp_tool",params)["arguments"]
                def restricted():
                    return receipt("theory_read",read_args)
                # Do not merge the fixture's default area into unscoped requests.
                def bare(tool,body,meta=None,fail=False):
                    print(json.dumps(dict(id=101,method="tools/call",params=dict(name=tool,arguments=body,_meta=meta or {}))),file=agy.stdin,flush=True)
                    reply=json.loads(agy.stdout.readline())["result"]
                    assert bool(reply.get("isError"))==fail,(tool,str(reply)[:170])
                    return reply.get("structuredContent")
                print(json.dumps(dict(id=102,method="tools/list",params={})),file=agy.stdin,flush=True)
                schemas={t['name']: t['inputSchema'] for t in json.loads(agy.stdout.readline())['result']['tools']}
                for t in ("theory_read","theory_manage","workspace_status"):
                    assert not {'server','workspace'}.intersection(schemas[t]['required'])
                for partial in ({},{"server":area['server']},{"workspace":area['workspace']}):
                    arg=dict(**partial,operation='documents',view='catalog')
                    filled=receipt('theory_read',arg)
                    assert filled['workspace']==area['workspace'] and filled['server']==area['server']
                    assert bare('theory_read',filled)['view']=='catalog'
                    assert bare('theory_read',arg,dict(conversationId='native'))['view']=='catalog'
                    bare('theory_read',arg,fail=True)
                q=dict(operation='documents',view='card',experiment='study')
                encoded=guard("call_mcp_tool",dict(ServerName=json.dumps(server),ToolName=json.dumps("theory_read"),Arguments=json.dumps(q)))
                assert bare('theory_read',json.loads(encoded["Arguments"]))['view']=='card'
                assert bare('theory_manage',receipt('theory_manage',dict(operation="list")))['edition']==1
                assert bare('workspace_status',guard('workspace_status',{}))['scope']=='bound_mainline'
                assert bare('workspace_status',guard("call_mcp_tool",dict(ServerName=server,ToolName="workspace_status"))["Arguments"])['scope']=='bound_mainline'
                bare('workspace_status',{},dict(conversationId='no-such-chat'),fail=True)
                guard("theory_read",dict(q,server='wrong'),"deny")
                guard("theory_read",dict(q,workspace='/wrong'),"deny")
                print("PASS no implicit fixture scope, bound AGY card, metadata, planning and status")
                first,second=restricted(),restricted()
                assert first["kmCall"]!=second["kmCall"]
                chat("theory_read",metadata={"conversationId":"experiment-native"},fail=True,**restricted())
                chat("theory_read",metadata={},fail=True,**dict(restricted(),scope="peers"))
                chat("theory_read",metadata={},fail=True,**dict(restricted(),workspace=str(other)))
                guard("call_mcp_tool",dict(serverName=server,toolName="theory_read",arguments=read_args,args=read_args),"deny")
                guard("theory_read",dict(read_args,kmCall="fake"),"deny")
                for authorized in (second,first):
                    assert chat("theory_read",metadata={},**authorized)["view"]=="catalog"
                    chat("theory_read",metadata={},fail=True,**authorized)
                direct=guard("mcp__kuromimi__theory_read",read_args)
                assert chat("theory_read",metadata={},**read_args,**direct)["view"]=="catalog"
                stale=restricted()
                with sqlite3.connect(home/"conversations/chats.sqlite3") as ticket_db:
                    ticket_db.execute("UPDATE agy_call SET expires=0 WHERE nonce=?",[stale["kmCall"]])
                ticket_db.close()
                chat("theory_read",metadata={},fail=True,**stale)
                assert "chats" in lazy(operation="list")
                print("PASS AGY missing MCP metadata, bound reads and planning, concurrent receipts, replay, expiry and mismatches")
                def scoped_receipt(tool,body):
                    params=dict(serverName=server,toolName=tool,arguments=body)
                    return guard("call_mcp_tool",params,thread="experiment-native")["arguments"]
                own=scoped_receipt("theory_manage",dict(operation="list"))
                assert {c["experiment"] for c in bare("theory_manage",own)["chats"]}=={"study"}
                bare("theory_manage",own,fail=True)
                bare("theory_manage",scoped_receipt("theory_manage",dict(operation="goal",content="invalid")),fail=True)
                bad=dict(**area,path="experiments/other/wrong.py",content="rejected")
                scoped=scoped_receipt("write_file",bad)
                assert scoped["kmCall"]
                bare("write_file",scoped,fail=True)
                print("PASS Antigravity experiment binding, ownership, one-use receipt and planning isolation")
                staged=chat("theory_manage",operation="create_chat",note="AGY planning",task="Task only")
                assert any(c["binding"]==staged["binding"] for c in chat("theory_manage",operation="list")["chats"])
                chat("theory_manage",operation="run_command",fail=True)
                assert methods==["CreateConversation","CreateConversation","GetConversation"]
                # Several revisions before the host's first invocation must not deliver obsolete evidence.
                def flush():
                    event=dict(hookEventName="PreInvocation",conversationId="native")
                    return json.loads(subprocess.check_output([exe,"--agy-hook"],env=mock,input=json.dumps(event).encode()))
                def revise(label):
                    request("explore_leaf_save",experiment="study",hypothesis=label)
                    assert chat("chat_open",**args,binding=opened["binding"])["conversationId"]=="native"
                revise("obsolete purpose")
                revise("final purpose")
                def scope_only():
                    steps=flush()["injectSteps"]
                    assert len(steps)==1, len(steps)
                    hint=steps[0]["systemMessage"]["systemMessage"]
                    assert area["server"] in hint and area["workspace"] in hint and ".explore/1/attachments/" in hint
                    return True
                def latest_budget():
                    row=next(c for c in host("chat_list")["chats"] if c["binding"]==opened["binding"])
                    return row["agents"]["antigravity"].get("budget")
                assert latest_budget() is None
                initial=str(flush())
                first_budget=latest_budget()
                assert first_budget["kind"]=="mainline" and 0<first_budget["used"]<=first_budget["total"]<=first_budget["totalLimit"]<=480000
                assert "KuroMimi theory" in initial and "final purpose" in initial
                assert initial.count("Current causal context")==1 and "obsolete purpose" not in initial
                with sqlite3.connect(home/"conversations/chats.sqlite3") as legacy:
                    prefix="legacy skill text"*3600+"\\nCurrent causal context.\\nold body only"
                    legacy.execute("UPDATE chat_injections SET payload=? WHERE kind='init' AND binding IN (SELECT binding FROM antigravity_chats WHERE thread='native')",[prefix])
                legacy.close()
                recovered=str(flush())
                assert area["workspace"] in recovered and area["server"] in recovered
                assert "Current causal context" in recovered and "final purpose" in recovered
                assert "old body only" not in recovered and "legacy skill text" not in recovered and scope_only()
                print("PASS one-time recovery of clipped AGY mainline from verified scope")
                revise("obsolete purpose")
                revise("测试目的")
                assert latest_budget()["seq"]>=first_budget["seq"]
                before=latest_budget()
                updated=str(flush())
                assert latest_budget()["seq"]>before["seq"]
                print("PASS Antigravity budget receipts after delivery only")
                assert updated.count("Current causal context")==1 and "obsolete purpose" not in updated
                assert "测试目的" in updated and scope_only()
                with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
                    key=db.execute("SELECT binding FROM antigravity_chats WHERE thread='native'").fetchone()[0]
                db.close()
                old,current=outdated_marker("antigravity",key)
                assert "save_markdown" in str(flush())
                with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
                    drop_old_context("antigravity",key,db)
                db.close()
                assert "Reopen" in str(flush())
                note=root/"Documents/CPT/推导.md"
                chat("theory_manage",operation="save_markdown",path=str(note),content="unbound",fail=True)
                assert chat("chat_open",**args,binding=opened["binding"])["conversationId"]=="native"
                assert "save_markdown" in str(flush())
                assert old.read_text()==current
                print("PASS missing edition restored by Explore on both clients")
                note.parent.mkdir(parents=True,exist_ok=True)
                lazy(operation="save_markdown",path=str(note),content="$$x$$")
                first=lazy(operation="read_markdown",path=str(note))
                assert first["content"]==note.read_text()=="$$x$$"
                lazy(operation="save_markdown",path=str(note),content="$x$",expectedRevision=first["revision"])
                assert note.read_text()=="$x$"
                print("PASS legacy sidebar policy on both hosts and AGY local Markdown edits")
                print("PASS AGY initial and subsequent context revisions coalesced")
                edit_attachment("add",{"fresh.md":"YWJj"})
                update=str(flush())
                assert "fresh.md" in update and "attachmentRevision" in update and scope_only()
                edit_attachment("delete",{})
                update=str(flush())
                assert "fresh.md" not in update and "attachmentsNotLoaded" in update and scope_only()
                print("PASS AGY attachment refresh without reopening the mainline")
            api.shutdown()
        print("PASS AGY theory open and reopen, deferred experiment environment and revoked workspace access")
        import layout,mainline
        chat_launcher=launcher.read_bytes()
        layout.verify(request,workspace,fake,launcher)
        def bound(thread,name,arguments,fail):
            send(25,"tools/call",dict(name=name,arguments=arguments,_meta=dict(threadId=thread)))
            reply=json.loads(proc.stdout.readline())["result"]
            assert bool(reply.get("isError"))==fail,(name,str(reply)[:260])
            return reply.get("structuredContent")
        mainline.verify(request,home,area,bound,workspace)
        import continuation
        launcher.write_bytes(chat_launcher)
        launcher.chmod(0o700)
        def handoff(target):
            with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
                src=db.execute("SELECT id FROM conversation WHERE experiment='study' AND state='ready' AND edition=1").fetchone()[0]
                db.execute("INSERT INTO message(id,agent,origin,external,role,body,attachments) VALUES(?,'codex','fixture','handoff','assistant','private-handoff-only','[]')",[src])
            db.close()
            (root/"continuation-chat").touch()
            args=dict(experiment=target,note="continue")
            for source,fail in [(theory["binding"],True),(src,False)]:
                ticket=host("chat_prepare",action="add",environment="system",historyBinding=source,**args)
                host("chat_confirm",**args,ticket=ticket["ticket"],confirm=ticket["title"],fail=fail)
            assert "private-handoff-only" in deliveries.read_text().splitlines()[-1]
            assert "private-handoff-only" not in (workspace/".explore/index.json").read_text()
            request("mainline_read",view="upstream",experiment="study",fail=True)
            lookup=dict(account,view="upstream",experiment="study")
            source=bound("38c74a24-d81e-447a-9991-30a816a1ec62","mainline_read",lookup,False)
            assert source["version"]==1 and source["atCreation"]["verdict"]=="refute" and source["readOnly"]
            assert "private-handoff-only" not in json.dumps(source)
            print("PASS bound upstream lookup, isolated snapshot and explicit local handoff")
        continuation.verify(request,workspace,handoff)
        # Synthetic second workspace: exercise real authorization and page cursors over MCP.
        import time
        (registry/"access/second.json").write_text(json.dumps(dict(acl,id="second",admin=public,workspace=str(other))))
        many={"revision":"bulk1","versions":[],"leaves":{}}
        for k in range(1,101):
            names=[f"sim_{k}_{i}" for i in range(10)]
            many["versions"].append(dict(version=k,experiments=names,archived=[]))
            for name in names:
                (other/"experiments"/name).mkdir(parents=True)
                dest=other/"outputs"/name
                dest.mkdir(parents=True)
                (dest/"conclusion.md").write_text("A conditional result.")
                many["leaves"][name]=dict(included=True,verdict="support",hypothesis="模拟",evidence=[f"outputs/{name}/f{i}.csv" for i in range(16)])
        (other/".explore/100").mkdir(parents=True)
        (other/".explore/100/mainline.md").write_text("# Test")
        (other/".explore/index.json").write_text(json.dumps(many))
        def directory(fail=False,**kwargs):
            return bound("","mainline_read",dict(server="alias",workspace=str(other),id="second",view="catalog",**kwargs),fail)
        names=[];times=[];kw={}
        while True:
            started=time.perf_counter()
            packet=directory(**kw)
            times.append((time.perf_counter()-started)*1000)
            assert packet["total"]==1000 and len(packet["entries"])==20
            names.extend(row["experiment"] for row in packet["entries"])
            if not packet["next"]:break
            kw=dict(cursor=packet["next"])
        assert len(names)==1000 and set(names)==set(many["leaves"])
        assert directory(query="sim_1_0")["entries"][0]["experiment"]=="sim_1_0"
        directory(fail=True,query="sim_1_0",**kw)
        # A frozen legacy verdict alone never authorizes cross-edition sharing.
        del many["leaves"]["sim_1_0"]["included"]
        (other/".explore/index.json").write_text(json.dumps(many))
        assert directory(query="sim_1_0")["total"]==0
        directory(fail=True,**kw)
        print("PASS explicit historical inclusion and stale pagination rejection")
        print("PASS 100 versions / 1000 experiments / 16000 evidence paths, 50 pages, warm end-to-end debug p95 %.1f ms"%sorted(times[1:])[46])
    finally:
        proc.stdin.close()
        proc.wait(10)
