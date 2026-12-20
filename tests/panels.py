"""Run against an unpacked plugin with no user profile or network."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

with tempfile.TemporaryDirectory() as temp:
    os.environ["KUROMIMI_HOME"]=temp
    sys.path.insert(0,str(Path("plugins/kuromimi").resolve()))
    import server
    from core import panels
    navigation = (Path(sys.path[0]) / "ui/panel.js").read_text(encoding="utf-8")
    assert "ui/update-model-context" not in navigation
    assert "AgyHost.updateContext(" not in navigation
    a,b="a"*32,"b"*32

    def call(action,token):
        result=server.invoke(dict(name="panel_session",arguments=dict(action=action,panelSession=token)))
        return result["structuredContent"]["active"]

    assert call("claim",a)
    assert not call("claim",b)
    for module,token in [("Sync",b),("Monitor","c"*32)]:
        args=dict(action="claim",panelSession=token,panelModule=module)
        assert server.invoke(dict(name="panel_session",arguments=args))["structuredContent"]["active"]
        assert not panels.lease("claim","d"*32,module=module)
        with patch.object(server,"_invoke",return_value={"ok":True}):
            assert server.invoke(dict(name="panel_start",arguments=dict(panelSession=token,panelModule=module)))=={"ok":True}
        panels.lease("release",token,module=module)
    assert call("renew",a)
    import time
    time.sleep(.15)
    subprocess.run([sys.executable,"-B","-c",
        "from core.panels import lease; assert lease('check','a'*32) and not lease('claim','b'*32)"],
        cwd=sys.path[0],check=True)
    assert call("renew",a)
    with patch.object(server,"_invoke",side_effect=AssertionError("inactive panel did work")):
        assert server.invoke(dict(name="panel_start",arguments=dict(panelSession=b)))["isError"]
    assert call("take",b)
    assert not call("renew",a)
    call("release",a)
    assert call("renew",b)
    with patch.object(panels.conn,"CLIENT","other"):
        assert call("claim",a)
    with patch.object(panels.time,"time",return_value=panels.time.time()+panels.TTL+1):
        assert call("claim",a)
    assert not call("renew",b)
    call("release",a)
    with panels.exclusive("monitor_frame",dict(component="gpu")) as ok:
        assert ok
        with panels.exclusive("monitor_frame",dict(component="terminal")) as separate:
            assert separate
        sub="""from core import panels
with panels.exclusive("monitor_frame",dict(component="gpu")) as ok: assert not ok
"""
        subprocess.run([sys.executable,"-B","-c",sub],cwd=sys.path[0],check=True)
    with panels.exclusive("monitor_frame",dict(component="gpu")) as ok:
        assert ok
    with panels.exclusive("team_panel",dict(action="status")) as first:
        with patch.object(panels.conn,"CLIENT","other"):
            with panels.exclusive("team_panel",dict(action="status")) as second:
                assert first and not second
    print("PASS single active panel, takeover, stale release, expiry, host isolation and cross-process deduplication")

    # Use the actual scoped panel ticket in a disposable profile. The mock OS
    # trash is outside the sync tree and no live project or conversation is used.
    import json
    from core import sync
    root = panels.conn.ROOT
    assert root == Path(temp).resolve()
    scope = dict(server="demo",workspace="/study",id="demo",experiment="run",action="delete")
    stage = dict(scope,action="delete_stage",target="study")
    source,identity = sync.check_identity(root,"demo","/study","demo")
    sync.save(source,identity)
    outputs = sync.workspace_dir(root,"demo","demo")/"outputs"
    cache = source.with_suffix(".files.json")
    files = {name+"/"+mod+"/"+part+"/note.md":[1,2,3,4]
             for name in ("run","run-two") for mod in sync.MODULES
             for part in ("study/deep","study-more","right/test")}
    for path in files:
        item = outputs/path
        item.parent.mkdir(parents=True,exist_ok=True)
        item.write_text("x")
    sync.save(cache,files)
    sync.save(source.with_suffix(".excluded.json"),dict(scope=identity,names=["run-two"]))
    binding = root/"conversations"/"test-binding"
    binding.write_text("unchanged")
    trash = root/"test-trash"
    trash.mkdir()
    def recycle(folder):
        folder.rename(trash/str(len(list(trash.iterdir()))))
    def rpc(op,args):
        if op=="experiment_prepare":
            return dict(revision=[["experiments/run",1]])
        assert op=="experiment_confirm"
        assert (outputs/"run").is_dir()
        return {k:args[k] for k in ("action","experiment","target") if k in args}
    def prepare(args):
        r=server.experiment_action("experiment_prepare",args)
        return dict(args,ticket=r["ticket"],confirm="run"+("/study" if "target" in args else ""))
    def apply(request):
        return server.experiment_action("experiment_confirm",request)
    def deny(request):
        try:
            apply(request)
        except ValueError:
            return
        raise AssertionError("unexpected deletion")
    with patch.object(server.chats.conn,"select_server"),patch.object(server.api,"remote",side_effect=rpc), \
         patch.object(sync,"mac_trash",recycle),patch.object(sync.windows,"recycle",recycle):
        policy=server.dispatch("initialize",{})["instructions"]
        assert "via shell without panel confirmation" in policy
        assert server.TOOLS["delete_subexperiment"]["annotations"]["destructiveHint"]
        def nested(**changes):
            args={k:v for k,v in stage.items() if k!="action"}
            args.update(changes)
            return server.api.call("delete_subexperiment",args)
        with patch.object(server.api,"remote",side_effect=AssertionError("unexpected server operation")):
            for invalid in [dict(target=t) for t in ("left/test","fig","report","tab","raw","", ".", "..", "/", "/root","left/..","left//test","left/*","left/")] + [
                    dict(experiment="run/sub"),dict(action="delete")]:
                try:
                    nested(**invalid)
                except ValueError:
                    continue
                raise AssertionError("invalid nested scope accepted")
        deny(dict(prepare(stage),confirm="test"))
        request=prepare(scope)
        with patch.object(server.api,"remote",side_effect=ValueError("server refused")):
            deny(request)
        assert not list(trash.iterdir()) and json.loads(cache.read_text())==files
        request=prepare(stage)
        original=outputs/"run/fig/study"
        original.rename(original.with_name("original"))
        original.mkdir()
        deny(request)
        original.rmdir()
        original.with_name("original").rename(original)
        assert not list(trash.iterdir())
        request=prepare(stage)
        assert apply(request)["trashed"]
        deny(request)
        assert len(list(trash.iterdir()))==3
        live=json.loads(cache.read_text())
        for path in files:
            keep=not (path.startswith("run/") and "/study/" in path)
            assert (outputs/path).exists()==keep and (path in live)==keep
        for mod in sync.MODULES:
            folder=outputs/"run"/mod/"round-3"
            folder.mkdir()
            (folder/"example.md").write_text("temporary")
        with patch.object(server.api,"remote",wraps=rpc) as calls:
            assert nested(target="round-3")["trashed"]
            assert [c.args[0] for c in calls.call_args_list]==["experiment_prepare","experiment_confirm"]
            assert all(c.args[1]["action"]=="delete_stage" for c in calls.call_args_list)
        for mod in sync.MODULES:
            assert not (outputs/"run"/mod/"round-3").exists()
            assert (outputs/"run"/mod/"right/test/note.md").is_file()
        # Unit-cohesive nested mirror deletion (outputs/<exp>/<subexp> without fig/tab/report wrappers):
        cohesive=outputs/"run/round-4/deep"
        cohesive.mkdir(parents=True)
        (cohesive/"ablation.png").write_text("png")
        with patch.object(server.api,"remote",wraps=rpc):
            assert nested(target="round-4")["trashed"]
        assert not (outputs/"run/round-4").exists()
        assert binding.read_text()=="unchanged"
        print("PASS direct nested deletion and top-level protection")
        assert apply(prepare(scope))["trashed"]
        assert not (outputs/"run").exists() and (outputs/"run-two").is_dir()
        assert json.loads(cache.read_text())=={k:v for k,v in files.items() if k.startswith("run-two/")}
        assert sync.exclusions(root,"demo","/study","demo")==["run-two"]
        assert binding.read_text()=="unchanged"
        (outputs/"run").mkdir()
        with patch.object(sync,"mac_trash",side_effect=OSError()),patch.object(sync.windows,"recycle",side_effect=OSError()):
            assert apply(prepare(scope))["localWarning"]
        assert (outputs/"run").exists()
        (outputs/"run").rmdir()
        if sys.platform!="win32":
            (outputs/"run").symlink_to(outputs/"run-two")
            try:
                prepare(scope)
            except ValueError:
                pass
            else:
                raise AssertionError("symlink accepted")
            (outputs/"run").unlink()
    print("PASS confirmed mirror cleanup, failed deletion, sibling isolation, stale tickets, chat preservation")

    rendered = server.html()
    assert server.TOOLS["kuromimi"]["_meta"]["ui"]["resourceUri"] == server.RESOURCE["uri"] == server.URI
    assert len(server.dispatch("resources/list",{})["resources"])==3
    for tool,(module,label) in server.MODULES.items():
        uri=server.TOOLS[tool]["_meta"]["ui"]["resourceUri"]
        assert server.RESOURCES[module]["uri"]==uri
        assert f'data-module="{module}"' in server.dispatch("resources/read",{"uri":uri})["contents"][0]["text"]
        with patch.object(server,"_invoke",side_effect=lambda p:p):
            assert server.invoke(dict(name=tool))["name"]=="kuromimi"
    assert "拆分到独立文件页" not in rendered
    for uri in (server.URI,server.UI_PREFIX+".html",server.UI_PREFIX+"-1.html"):
        panel=server.dispatch("resources/read",{"uri":uri})["contents"][0]
        assert panel["uri"]==uri and panel["text"]==rendered
    try:
        server.dispatch("resources/read",{"uri":server.UI_PREFIX+"-other.html"})
    except ValueError:
        pass
    else:
        raise AssertionError("Unknown UI resource accepted")
    assert 'data-page="Explore"' in rendered and 'data-page="Overview"' not in rendered
    assert "/*WORKBENCH*/" not in rendered and "KuroMimiWorkbench" in rendered
    assert "#FF85B4" in rendered and "#C5A3ED" in rendered and "km-sync-pills" in rendered
    assert '星轨树' not in rendered and 'aria-label="设置"' in rendered
    assert "Agent 填写" in rendered and "explore_fill" in server.APP
    assert "open_workbench" not in server.TOOLS and "__KUROMIMI_STANDALONE__" not in rendered
    assert 'id="switch-project"' not in rendered and 'id="popout"' not in rendered
    print("PASS embedded module navigation and Agent drafting controls")
