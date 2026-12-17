"""Check the installed app interface and proposal boundary without a login."""
from contextlib import closing
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import time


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
    assert all(server.TOOLS[n]["_meta"]["ui"]["visibility"]==["app"] for n in occam.OPS)
    assert server.PANEL==set(occam.OPS)
    assert all(t not in server.html() for t in ("/*OCCAM*/","/*PANEL*/","__KUROMIMI_VERSION__"))
    assert "layout_confirm" in server.html()
    assert ("com.google.antigravity/ui" in server.TOOLS["kuromimi"]["_meta"]) == occam.AGY
    assert ("openai/ui" in server.TOOLS["kuromimi"]["_meta"]) != occam.AGY
    assert chats.title("trial","test")=="KuroMimi-trial-test"
    assert "ensure_layout" in chats.thread_context(chats.instructions(("example","/demo","trial","test"),"trial","system"))
    assert organize.pins("example","/demo")=={"experiment":[],"chat":[]}
    assert (home/"conversations"/occam.CLIENT.lower()/"chats.sqlite3").exists()
    assert len(list((home/"conversations").glob("*/chats.sqlite3")))==1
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
