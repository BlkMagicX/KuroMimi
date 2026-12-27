"""Signed cross-edition continuation in the disposable SSH workspace."""
import json

def verify(request,workspace,handoff):
    def review(action,version,plans,fail=False):
        state=request("explore_state")
        data=dict(version=version,revision=state["revision"],scope=[state["experiments"],state["archived"]],
                  continuations=plans,files={})
        if action=="inherit":
            data.update(experiment=plans[0]["experiment"],target=plans[0]["target"])
        return request("explore_prepare",action=action,content=json.dumps(data),fail=fail)
    code=workspace/"experiments/study"
    out=workspace/"outputs/study"
    original=request("explore_state")
    parent=original["leaves"]["study"]
    (code/"continuation.yaml").write_text("learning: 1")
    (code/"new.py").write_text("pass")
    (code/"alias.py").symlink_to(code/"new.py")
    (code/"checkpoints").mkdir(exist_ok=True)
    (code/"checkpoints/epoch.pt").write_bytes(b"model")
    (code/"models").mkdir(exist_ok=True)
    (code/"models/net.py").write_text("pass")
    (code/"models/weights.safetensors").write_bytes(b"model")
    (out/"raw").mkdir(exist_ok=True)
    (out/"raw/private.csv").write_text("secret")
    (out/"resume.log").write_text("old")
    (out/"latest.ckpt").write_text("checkpoint")
    target="study--KM3"
    plan=dict(version=1,experiment="study",target=target,label="study",purpose=True,history=True,
              code=True,references=True,models=False,outputs=False)
    review("inherit",1,[dict(plan,experiment="../study")],True)
    review("inherit",1,[dict(plan,target="study")],True)
    review("inherit",2,[dict(plan,version=2)],True)
    review("inherit",1,[dict(plan,sources=["alias.py"])],True)
    stale=review("inherit",1,[plan])
    (code/"new.py").write_text("pass # updated")
    request("explore_confirm",fail=True,**stale)
    dest=workspace/"experiments"/target
    assert not dest.exists()
    receipt=review("inherit",1,[plan])
    request("explore_confirm",**receipt)
    request("explore_confirm",fail=True,**receipt)
    assert (dest/"new.py").read_text()=="pass # updated"
    assert (dest/"continuation.yaml").is_file() and not (dest/"alias.py").exists()
    assert not (dest/"checkpoints/epoch.pt").exists()
    assert (dest/"models/net.py").exists() and not (dest/"models/weights.safetensors").exists()
    assert not list((workspace/"outputs"/target).iterdir())
    current=request("explore_state")
    child=current["leaves"][target]
    assert child["continuedFrom"]==parent["experimentId"]==child["lineageId"]!=child["experimentId"]
    assert child["hypothesis"]==parent["hypothesis"] and child["verdict"]=="active" and not child["included"]
    assert child["displayName"]=="study" and not child["evidence"]
    assert current["versions"][0]==original["versions"][0] and current["leaves"]["study"]["verdict"]=="refute"
    focus=request("mainline_read",experiment=target)["experimentDetail"]
    assert focus["priorWork"]["experiment"]=="study" and focus["priorWork"]["evidence"]==parent["evidence"]
    request("mainline_read",version="1",experiment="study",fail=True)
    request("mainline_read",version="1",experiment=target,fail=True)
    print("PASS M1 to M3 continuation, stale approval, label, isolation and scoped historical references")
    handoff(target)
    extra=dict(plan,target="selected",label="selected",purpose=False,code=False,history=False,references=False,
               outputs=True,models=True)
    request("explore_confirm",**review("inherit",1,[extra]))
    selected=workspace/"outputs/selected"
    assert (selected/"resume.log").read_text()=="old" and not (selected/"raw").exists()
    assert (selected/"latest.ckpt").read_text()=="checkpoint" and not (selected/"conclusion.md").exists()
    assert (workspace/"experiments/selected/checkpoints/epoch.pt").read_bytes()==b"model"
    assert not (workspace/"experiments/selected/new.py").exists()
    detail=request("mainline_read",experiment="selected")["experimentDetail"]
    assert not detail["purpose"] and "priorWork" not in detail
    print("PASS optional checkpoint and output copies without raw, old verdict or conclusion")
    def advance(parent, label):
        return dict(plan,version=3,relation="progress",experiment=parent,target=label,label=label,
                    purpose=False,history=False,environment=True,basis="检验未决条件",hypothesis="验证下游结论")

    def change(source, action, **opts):
        args=dict(experiment=source,action=action,**opts)
        receipt=request("experiment_prepare",**args)
        return request("experiment_confirm",ticket=receipt["ticket"],confirm=source,**args)

    first=advance("selected","test-branch")
    for invalid in [dict(first,history=True),dict(first,references=False),dict(first,relation="continuation"),
                    dict(first,relation="other"),dict(first,experiment="study")]:
        review("inherit",3,[invalid],True)
    request("explore_leaf_save",experiment="selected",verdict="pruned")
    request("explore_confirm",**review("inherit",3,[first]))
    state=request("explore_state")
    branch=state["leaves"]["test-branch"]
    assert branch["continuedFrom"]==state["leaves"]["selected"]["experimentId"]
    assert branch["verdict"]=="active" and not branch["included"] and not branch.get("upstreamChanged")
    assert branch["continuation"]["relation"]=="progress" and branch["continuation"]["environment"]
    assert branch["hypothesis"]==first["hypothesis"] and branch["continuation"]["basis"]==first["basis"]
    saved=workspace/".explore/.upstream"/(branch["continuation"]["sourceRevision"]+".json")
    assert json.loads(saved.read_text())["verdict"]=="pruned"
    assert "private-handoff-only" not in saved.read_text()
    result=workspace/"outputs/test-branch/conclusion.md"
    result.write_text("first observation")
    childplan=advance("test-branch","sub-branch")
    stale=review("inherit",3,[childplan])
    result.write_text("second observation")
    request("explore_confirm",**stale,fail=True)
    assert not (workspace/"experiments/sub-branch").exists()
    request("explore_confirm",**review("inherit",3,[childplan]))
    request("explore_confirm",**review("inherit",3,[advance("selected","sibling")]))
    request("explore_leaf_save",experiment="selected",hypothesis="changed premise")
    state=request("explore_state")
    assert state["leaves"]["test-branch"]["upstreamChanged"]
    assert state["leaves"]["sibling"]["upstreamChanged"]
    assert state["leaves"]["sub-branch"]["upstreamIndirect"]
    assert not json.loads(saved.read_text())["purpose"]
    assert "upstreamChanged" not in (workspace/".explore/index.json").read_text()
    print("PASS same-edition branching, pruned source, immutable snapshot, stale approval and indirect review")

    change("test-branch","rename",target="renamed-branch")
    state=request("explore_state")
    assert state["leaves"]["sub-branch"]["continuation"]["source"]=="renamed-branch"
    assert state["leaves"]["sub-branch"]["upstreamIndirect"]
    change("renamed-branch","archive")
    assert request("explore_state")["leaves"]["sub-branch"]["upstreamChanged"]
    review("inherit",3,[advance("renamed-branch","blocked")],True)
    change("renamed-branch","restore")
    assert request("explore_state")["leaves"]["sub-branch"]["upstreamIndirect"]
    print("PASS rename and archive/restore follow the exact experiment identity")

    # A bare directory has no persisted leaf yet. Pin its identity before
    # tracking edges and never attach them to a later namesake.
    (workspace/"experiments/no-metadata").mkdir()
    exposed=workspace/"outputs/no-metadata"
    exposed.mkdir()
    file=exposed/"evidence.txt"
    file.write_text("r1")
    request("explore_confirm",**review("inherit",3,[advance("no-metadata","fresh-child")]))
    fresh=request("explore_state")["leaves"]["fresh-child"]
    assert not fresh.get("upstreamChanged")
    request("explore_leaf_save",experiment="no-metadata",evidence=["evidence.txt"])
    request("explore_confirm",**review("inherit",3,[advance("no-metadata","citation-child")]))
    file.write_text("r2-updated")
    assert request("explore_state")["leaves"]["citation-child"]["upstreamChanged"]
    moved=change("no-metadata","recycle")
    (workspace/"experiments/no-metadata").mkdir()
    rows=request("explore_state")["leaves"]
    assert rows["no-metadata"]["experimentId"]!=fresh["continuedFrom"]
    assert rows["fresh-child"]["upstreamChanged"]
    change("no-metadata","recover",target="recovered-source",recycleId=moved["recycleId"])
    rows=request("explore_state")["leaves"]
    assert rows["fresh-child"]["continuedFrom"]==rows["recovered-source"]["experimentId"]
    assert rows["fresh-child"]["continuation"]["source"]=="recovered-source"
    print("PASS evidence revision tracking and recovery after experiment key reuse")

    onward=dict(plan,version=3,experiment=target,target="study--KM4")
    other=dict(extra,version=3,experiment="selected",target="selected--KM4")
    review("publish",4,[onward,onward],True)
    bad=review("publish",4,[onward,other])
    (workspace/"outputs/selected--KM4").mkdir()
    request("explore_confirm",fail=True,**bad)
    assert not (workspace/".explore/4").exists() and not (workspace/"experiments/study--KM4").exists()
    (workspace/"outputs/selected--KM4").rmdir()
    request("explore_confirm",**review("publish",4,[onward,other]))
    latest=request("explore_state")
    grandchild=latest["leaves"]["study--KM4"]
    assert grandchild["continuedFrom"]==child["experimentId"] and grandchild["lineageId"]==parent["experimentId"]
    assert set(latest["experiments"])=={"study--KM4","selected--KM4"}
    assert target in latest["versions"][2]["experiments"]
    (workspace/"experiments/study--KM4/new.py").write_text("independent")
    assert (dest/"new.py").read_text()==(code/"new.py").read_text()=="pass # updated"
    print("PASS M3 to M4 atomic batch continuation, collision rollback and independent copies")

    # A mid-branch cut must keep sibling and source, and reject stale scope.
    def prune_args(name,version):
        return dict(experiment=name,version=str(version),revision=request("explore_state")["revision"],verdict="pruned")
    args=prune_args("renamed-branch",3)
    before=request("explore_state")
    affected=request("explore_leaf_save",prunePreview=True,**args)["descendants"]
    assert affected==["sub-branch"],affected
    assert request("explore_state")["revision"]==before["revision"]
    request("explore_leaf_save",pruneTargets=[],fail=True,**args)
    request("explore_leaf_save",pruneTargets=affected,**args)
    current=request("explore_state")
    for n in ["renamed-branch","sub-branch"]:
        assert current["leaves"][n]["verdict"]=="pruned" and not current["leaves"][n]["included"]
    assert current["leaves"]["sibling"]["verdict"]=="active"
    request("explore_leaf_save",pruneTargets=affected,fail=True,**args)
    args=prune_args("selected",3)
    affected=request("explore_leaf_save",prunePreview=True,**args)["descendants"]
    assert set(affected)=={"sibling","selected--KM4"},affected
    request("explore_leaf_save",pruneTargets=affected,**args)
    current=request("explore_state")
    assert all(current["leaves"][n]["verdict"]=="pruned" for n in affected)
    assert current["leaves"]["study--KM4"]["verdict"]=="active"
    assert current["versions"]==before["versions"]
    assert (workspace/"outputs/renamed-branch/conclusion.md").read_text()=="second observation"
    print("PASS recursive pruning, single revision, siblings, history and cross-edition identity")
