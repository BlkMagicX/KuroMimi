"""Check the installed app interface and proposal boundary without a login."""
from contextlib import closing, nullcontext
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
import uuid
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import time


def check_chat_start(chats, agy):
    """Exercise both adapters with isolated bindings and no desktop or network access."""
    pin = dict(server="example", workspace="/demo")
    calls, messages, created = [], [], []
    thread = {}
    docs = {"mainline.md":"Research outline", "baseline.md":"Reference protocol",
            "evolution.md":"Latest change"}

    class API:
        @staticmethod
        def call(name, args):
            if name == "create_experiment":
                created.append(args["experiment"])
                return {}
            assert name == "workspace_status" and args == pin
            return dict(pin, id="demo", mainlineVersion=2, environment="test",
                        environments={"test":"/demo/python"}, experiments=["existing"])

        @staticmethod
        def remote(name, args):
            assert name == "explore_chat" and args["id"] == "demo"
            n = int(args.get("version", 2))
            if n == 2:
                assert args["head"] == 2 and args["create"] == (args["experiment"] == "fresh")
            source = docs if n == 2 else {"mainline.md":"Earlier theory"}
            l0 = dict(
                goal="Unify mechanism",
                spine=[dict(version=1, date="2026-01-01", summary="M1", basis=[])]
                + ([dict(version=2, date="2026-01-02", summary="M2", basis=["past"])] if n == 2 else []),
                validLeaves=[dict(experiment="past", version=1, verdict="support", hypothesis="H1", conclusion="Historic finding", evidence=[])],
            )
            extra = (
                dict(experimentFocus=dict(experiment=args["experiment"], verdict="active", hypothesis="",
                                          conclusion="" if args.get("create") else "Current finding", evidence=[]))
                if "experiment" in args
                else dict(activeExperiments=[])
            )
            return dict(version=n, current=n==2, revision="revision", updated="date", documents=source, l0=l0, **extra)

    class Host:
        def create_conversation(self, name, **options):
            calls.append(name)
            return dict(id=str(uuid.uuid4()))

        def __call__(self, method, **args):
            calls.append(method)
            if method == "thread/start":
                thread.update(id=str(uuid.uuid4()), cwd=args["cwd"])
                return dict(thread=thread, sandbox=dict(type="readOnly",networkAccess=False),approvalPolicy="never")
            if method == "thread/inject_items":
                item, = args["items"]
                assert item["role"] == "developer"
                messages.append(item["content"][0]["text"])
            elif method == "thread/name/set":
                thread["name"] = args["name"]
            elif method == "thread/read":
                return dict(thread=thread)
            else:
                assert method in ("thread/unsubscribe","thread/settings/update")
            return {}

    options = dict(client=lambda _: nullcontext(Host()), project_for=lambda *args: None)
    if agy:
        options.update(service_available=lambda: True)
        from hooks.kuromimi_hook import handle
    else:
        options.update(executable=lambda: None, open_link=lambda tid: None)
    with patch.multiple(chats, **options):
        for exp, action in (("@mainline-1","add"),("existing","add"),("fresh","new")):
            args = dict(pin, experiment=exp, note="label", environment="test")
            result = chats.manage(action,args,API)
            assert result["opened"]
            if agy:
                cid = result["conversationId"]
                event = "PreInvocation" if exp=="existing" else "SessionStart"
                step, = handle(dict(hookEventName=event,conversationId=cid))["injectSteps"]
                text = step["systemMessage"]["systemMessage"]
                assert handle(dict(hookEventName="PreInvocation",conversationId=cid)) == {}
            else:
                text = messages.pop()
            assert text.count("Current finding") == int(exp=="existing")
            assert text.count("Historic finding") == 1
            for skill in ("kuromimi","occam-code-skill","cube-plot-style"):
                assert ("/" if agy else "$")+skill in text
            if exp.startswith("@"):
                assert "Earlier theory" in text and "Research outline" not in text
                assert "Use no tools" in text and "experiments/existing/" not in text
                assert agy or "thread/settings/update" in calls
            else:
                assert "Earlier theory" not in text and all(text.count(v)==1 for v in docs.values())
                assert f"experiments/{exp}/" in text and f"outputs/{exp}/" in text
                assert "/demo/python" in text and "PNG at 600 DPI" in text and "vector PDF" in text and "Markdown (.md)" in text and "ensure_layout" in text
        assert created == ["fresh"]
        if agy:
            pending = dict(args, experiment="@mainline-1", note="retry")
            with patch.object(chats, "service_available", return_value=False):
                waiting = chats.manage("add",pending,API)
                pending["binding"] = waiting["binding"]
                retry = chats.manage("open",pending,API)
                assert not retry["serviceCreated"] and not retry["opened"]
                assert retry["initialContext"] == waiting["initialContext"]
                assert "Earlier theory" in retry["initialContext"]
                with closing(chats.database()) as db:
                    row = db.execute("SELECT state,thread FROM chats WHERE binding=?", (pending["binding"],)).fetchone()
                    assert tuple(row) == ("pending", None)
            bound = chats.manage("open",pending,API)
            assert bound["binding"] == waiting["binding"] and bound["serviceCreated"]
            event = dict(hookEventName="SessionStart", conversationId=bound["conversationId"])
            step, = handle(event)["injectSteps"]
            assert step["systemMessage"]["systemMessage"] == retry["initialContext"]
            assert handle(event) == {}
            with patch.object(chats, "service_available", return_value=False):
                side = chats.manage("add",dict(args,experiment="existing",note="side"),API)
                assert "Research outline" in side["initialContext"]
                cid = str(uuid.uuid4())
                chats.bind_external_conversation(side["binding"],cid)
                assert handle(dict(hookEventName="PreInvocation",conversationId=cid)) == {}
            check_global(chats, API, handle, pin)
        before = len(calls)
        docs.pop("mainline.md")
        try:
            chats.manage("new",dict(args,note="incomplete"),API)
        except ValueError as error:
            assert "主线文档" in str(error)
        else:
            raise AssertionError("Incomplete edition created a chat")
        assert len(calls)==before and created == ["fresh"]
    print("PASS isolated theory, existing and new experiment initialization, missing documents")


def check_global(chats, api, handle, pin):
    """The global surface lacks both ConversationService credentials and sendMessage."""
    from core import desktop_chat
    import server
    assert server.TOOLS["chat_confirm"]["_meta"]["ui"]["visibility"] == ["app"]
    assert "复制绑定上下文" not in server.html()
    saved = {}

    class Desktop:
        def call(self, method, body):
            assert method == "ListConversations"
            return dict(conversations=[saved[t] for t in body["tags"] if t in saved])

        def create_conversation(self, title, tags, project_id=None):
            tag = tags[-1]
            assert tag not in saved and tag.startswith("kuromimi-binding-")
            saved[tag] = dict(id=str(uuid.uuid4()), metadata=dict(tags=tags), annotations=dict(title=title))
            if len(saved) == 2:
                raise OSError("lost reply")
            return saved[tag]

    def perform(fn):
        with ThreadPoolExecutor(max_workers=1) as pool:
            job = pool.submit(fn)
            while not job.done():
                desktop_chat.process_next()
                time.sleep(0.02)
            return job.result()

    with patch.object(chats, "service_available", return_value=False), \
            patch.object(chats, "client", lambda *args: nullcontext(Desktop())), \
            patch.object(server, "api", wraps=server.api) as adapter:
        adapter.call.side_effect = api.call
        adapter.remote.side_effect = api.remote
        for exp in ("@mainline-1", "existing"):
            scope = dict(pin,experiment=exp,note="global")
            receipt = server.chat_action("chat_prepare", dict(scope,action="add",environment="test"))
            args = dict(scope,surface="global",ticket=receipt["ticket"],confirm=receipt["title"])
            result = perform(lambda:server.chat_action("chat_confirm", args))
            assert "initialContext" not in result
            opening = dict(scope,binding=result["binding"],surface="global")
            if exp == "existing":
                assert not result["opened"] and result["desktopStatus"] == "failed"
                result = perform(lambda:server.chat_action("chat_open", opening))
            assert result["opened"] and result["serviceCreated"]
            cid = result["conversationId"]
            assert cid == saved["kuromimi-binding-"+result["binding"]]["id"]
            assert server.chat_action("chat_open", opening)["conversationId"] == cid
            event = dict(hookEventName="PreInvocation",conversationId=cid,invocationNum=0)
            step, = handle(event)["injectSteps"]
            text = step["systemMessage"]["systemMessage"]
            assert ("Earlier theory" if exp.startswith("@") else "experiments/existing/") in text
            assert "/cube-plot-style" in text and "/occam-code-skill" in text
            assert handle(event) == {}
            assert chats.bound_theory(cid) == exp.startswith("@")
        assert len(saved) == 2
        legacy = dict(pin,experiment="@mainline-1",note="older",environment="test")
        old = chats.manage("add",legacy,api)
        with closing(chats.database()) as db, db:
            db.execute("UPDATE chat_injections SET payload='obsolete' WHERE binding=?", (old["binding"],))
            chats.queue_injection(db, old["binding"], "citation", "retain evidence")
        recovered = perform(lambda:chats.manage("open",dict(legacy,surface="global",binding=old["binding"]),api))
        steps = handle(dict(hookEventName="SessionStart",conversationId=recovered["conversationId"]))["injectSteps"]
        fresh, citation = [step["systemMessage"]["systemMessage"] for step in steps]
        assert "Earlier theory" in fresh and "/cube-plot-style" in fresh and citation == "retain evidence"
        pending = chats.manage("add",dict(pin,experiment="existing",note="offline",environment="test"),api)
        expired = desktop_chat.complete(pending, timeout=0)
        desktop_chat.process_next()
        assert not expired["opened"] and len(saved) == 3 and "initialContext" not in expired
    print("PASS global desktop binding, one-time context, idle theory, timeout and lost reply")


def check_agy_hooks(chats):
    plugin = Path("plugins/kuromimi")
    hooks = json.loads((plugin/"hooks.json").read_bytes())["kuromimi-guard"]
    with closing(chats.database()) as db, db:
        for thread, experiment in (("regular", "trial"), ("theory", "@mainline-1")):
            db.execute("INSERT INTO chats VALUES (?,?,?,?,?,?,?,?)",
                       ("example", "/demo", experiment, "note:test", thread, thread, "system", "ready"))
        chats.queue_injection(db, "regular", "context", "sample")

    def call(event, thread="regular", analysis=False, **extra):
        entry = hooks[event][0]
        if event == "PreToolUse":
            assert entry["matcher"] == "*"
            entry = entry["hooks"][0]
        cmd = shlex.split(entry["command"])
        assert cmd[0] == "python3"
        payload = dict(hookEventName=event, conversationId=thread, **extra)
        env = dict(os.environ, KUROMIMI_ANALYSIS_ONLY="1" if analysis else "0")
        return json.loads(subprocess.check_output([sys.executable, *cmd[1:]], cwd=plugin,
                          input=json.dumps(payload).encode(), env=env, timeout=entry["timeout"]))

    assert call("SessionStart") == {"injectSteps":[{"systemMessage":{"systemMessage":"sample"}}]}
    assert call("PreInvocation", invocationNum=0) == {}
    for tool in ("read_file", "run_command", "update_focus", "write_file"):
        tool_call = dict(name=tool, args={"Path":"README.md"})
        for thread in ("regular", "unbound"):
            assert call("PreToolUse", thread, toolCall=tool_call) == {"decision":"allow"}
        for response in (call("PreToolUse", "theory", toolCall=tool_call),
                         call("PreToolUse", analysis=True, toolCall=tool_call)):
            assert response["decision"] == "deny" and response["reason"]
    for args in ({"Path":"/demo/core/mainline.md"}, {"TargetFile":r"C:\demo\.explore\v1.md"}):
        response = call("PreToolUse", toolCall=dict(name="edit_file", args=args))
        assert response["decision"] == "deny" and response["reason"]
    malformed = call("PreToolUse", toolCall=dict(name="write_file", args="private content"))
    assert malformed["decision"] == "deny" and malformed["reason"] and "private" not in malformed["reason"]
    print("PASS Antigravity explicit hook decisions, protected paths and one-time context")


sys.path.insert(0, str(Path.cwd()/"plugins/kuromimi"))
with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    os.environ["KUROMIMI_HOME"] = str(home)
    (home/"config").mkdir()
    (home/"config/servers.json").write_text(json.dumps({"example":{"host":"local.invalid"}}))
    import server
    from core import occam, chats, organize
    assert server.VERSION == json.loads(Path("plugins/kuromimi/plugin.json").read_bytes())["version"]
    assert all(server.TOOLS[n]["_meta"]["ui"]["visibility"]==["app"] for n in server.PANEL)
    assert server.PANEL == set(occam.OPS) | server.updates.OPS | {"team_panel","panel_session","activity_panel"}
    def update(op, **args):
        return server.invoke(dict(name="update_"+op, arguments=args))
    with patch.object(server.updates,"release") as github, patch.object(server.updates,"install") as install:
        from threading import Event
        called=Event()
        install.side_effect=lambda *_: called.set()
        with patch.object(sys,"platform","darwin"):
            tag="999.10.0"
            github.return_value=dict(assets={server.updates.asset(tag):"sha256:"+"a"*64},
                                     version=tag,checked=time.time(),notes="Test release")
            assert update("check")["structuredContent"]["ready"]
            assert update("check")["structuredContent"]["newer"]
            assert github.call_count==1
            assert update("prepare",version="999.9.0")["isError"]
            cancelled=update("prepare",version=tag)["structuredContent"]
            assert update("confirm",ticket=cancelled["ticket"],confirm="0.1.2")["isError"]
            assert update("confirm",**cancelled)["isError"]
            expired=update("prepare",version=tag)["structuredContent"]
            with patch.object(time,"monotonic",return_value=time.monotonic()+180):
                assert update("confirm",**expired)["isError"]
            approved=update("prepare",version=tag)["structuredContent"]
            install.assert_not_called()
            assert update("confirm",**approved)["structuredContent"]["state"]=="installing"
            assert called.wait(2)
            assert update("confirm",**approved)["isError"]
            install.assert_called_once_with(tag,"sha256:"+"a"*64)
        server.updates._job={"state":"idle"}
    assert all(server.TOOLS[n]["_meta"]["ui"]["visibility"]==["app"]
               for n in ("conclusion_read","conclusion_save","explore_confirm"))
    from types import SimpleNamespace
    import cli
    with patch.object(cli.api,"remote") as check:
        for action in ("sync","monitor"):
            cli.check_access(SimpleNamespace(action=action))
        check.assert_not_called()
        for action in ("read","ls"):
            cli.check_access(SimpleNamespace(action=action))
            check.assert_called_with("read_check",{})
        for action,scope,opts in (
            ("write","experiment",dict(path="experiments/trial/test.py")),
            ("write","full",dict(path="core/logic.py")),
            ("layout","experiment",dict(python="python3",arguments=["extend","experiment","trial"])),
            ("layout","full",dict(python="python3",arguments=["extend","method","trial"])),
            ("run","full",{}),("shell","full",{}),("start","full",{})):
            cli.check_access(SimpleNamespace(action=action,**opts))
            check.assert_called_with("access_check",dict(scope=scope,operation=action))
        cli.check_access(SimpleNamespace(action="write", path="outputs/trial/report/notes.md"))
        for ext in ("html", "txt", "json", "pdf"):
            try:
                cli.check_access(SimpleNamespace(action="write", path="outputs/trial/report/notes."+ext))
            except ValueError:
                continue
            raise AssertionError("Expected Markdown-only reports")
        try:
            cli.check_access(SimpleNamespace(action="write",path="outputs/trial/report/conclusion.md"))
        except ValueError:
            pass
        else:
            raise AssertionError("A generic write cannot replace an experiment conclusion")
    assert all(t not in server.html() for t in ("/*OCCAM*/","/*PANEL*/","__KUROMIMI_VERSION__"))
    assert "layout_confirm" in server.html()
    assert ("com.google.antigravity/ui" in server.TOOLS["kuromimi"]["_meta"]) == occam.AGY
    assert ("openai/ui" in server.TOOLS["kuromimi"]["_meta"]) != occam.AGY
    assert chats.title("trial","test")=="KuroMimi-trial-test"
    from core import bindings as _b
    for _sc, _nm, _ev in (
        (("example", "/demo", "trial", "test"), "KuroMimi-trial-test", "system"),
        (("example", "/demo", "@mainline-1", "idea"), "KuroMimi-主线1-idea", "只读"),
    ):
        assert _b.valid_marker(_b.instructions(_sc, _nm, _ev), _sc, _nm, _ev)
        assert _b.valid_marker(_b._instructions_v250(_sc, _nm, _ev), _sc, _nm, _ev)
        assert not _b.valid_marker(_b._instructions_v250(_sc, _nm, _ev) + "tampered", _sc, _nm, _ev)
    assert "ensure_layout" in chats.thread_context(chats.instructions(("example","/demo","trial","test"),"trial","system"))
    assert organize.pins("example","/demo")=={"experiment":[],"chat":[]}
    assert (home/"conversations"/occam.CLIENT.lower()/"chats.sqlite3").exists()
    assert len(list((home/"conversations").glob("*/chats.sqlite3")))==1
    check_chat_start(chats, occam.AGY)
    if occam.AGY:
        check_agy_hooks(chats)
    scope=dict(server="example",workspace="/demo",id="demo")
    counter=[]
    commits=[]
    def analyze(rows):
        counter.append(1)
        assert len(rows)==1 and "trial" not in json.dumps(occam.describe(rows[0],0))
        return ["ready"]
    def remote(action,args,saved):
        if action=="occam_scan":
            path="outputs/trial/summary.csv"
            return dict(issues=[dict(path=path,reason="loose",move=dict(source=path,
                         target="outputs/trial/tab/summary.csv",stamp=[1,2,3,4,5],experiment="trial"))],
                         history={},active=["trial"],revision="initial")
        assert action=="occam_apply" and len(args["moves"])==1
        commits.append(args)
        return dict(count=1)
    occam.analyze=analyze
    occam.remote=remote
    def invoke(name,**extra):
        return server.invoke(dict(name=name,arguments=dict(scope,**extra)))
    def prepare():
        return invoke("layout_prepare")["structuredContent"]["ticket"]
    token=prepare()
    prepare()
    for _ in range(50):
        data=invoke("layout_history",ticket=token)["structuredContent"]
        if data["issues"][0]["state"]=="ready":
            break
        time.sleep(.02)
    assert data["issues"][0]["state"]=="ready" and len(counter)==1 and not commits
    params=dict(action="apply",confirm="apply",arguments=["0"],ticket=token)
    assert invoke("layout_confirm",**dict(params,workspace="/different"))["isError"] and not commits
    params["ticket"]=prepare()
    assert invoke("layout_confirm",**dict(params,arguments=["1"]))["isError"] and not commits
    params["ticket"]=prepare()
    assert invoke("layout_confirm",**params)["structuredContent"]["count"]==1
    assert invoke("layout_confirm",**params)["isError"] and len(commits)==1
    assert invoke("layout_ignore",ticket=prepare(),arguments=["0"])["structuredContent"]["issues"][0]["state"]=="ignored"
    prepare()
    assert len(counter)==1
    print(occam.CLIENT,"PASS host, bindings, metadata, deduplication, scope, selection, replay and ignore")
