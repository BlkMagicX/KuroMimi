"""Two independent publication keys, a shared project and the signed Explore path."""
import base64
import json
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"plugins/kuromimi"))


def reject(fn):
    try:
        fn()
    except (ValueError, OSError):
        return
    raise AssertionError("Expected rejection")


def verify(base):
    os.environ["KUROMIMI_HOME"] = str(base/"first")
    import server
    from core import api, publication, server as conn, bindings
    # Use the same concatenated Python modules as the SSH transport.
    host = dict(__name__="fixture", __package__=None)
    for name in ("watch_outputs","experiment","monitor","remote","lifecycle","explore"):
        exec((conn.PACKAGE/"core"/(name+".py")).read_text().split("if __name__ ==")[0], host)
    host["REGISTRY"] = base/"registered.json"
    project = base/"project"
    (project/"experiments/trial").mkdir(parents=True)
    os.chdir(project)

    if sys.platform != "linux":
        host["_idle"] = lambda *args: None
    api.remote = lambda name,args: host["remote_call"](name,args,{},publication.workspace_proof(name,args))
    conn.SERVERS={"example":{"host":"example.invalid"}}
    scope=dict(server="example",workspace=str(project),id="demo")

    def panel(name,**extra):
        return publication.handle("explore_"+name,dict(scope,**extra))

    conn.select_server("example",str(project))
    api.remote("register_workspace",scope)
    assert panel("state")["isAdmin"] and not panel("state")["versions"]
    def prepare(action,n,**files):
        state=panel("state")
        data=dict(revision=state["revision"],version=n,scope=[state["experiments"],state["archived"]],
                  files={k:base64.b64encode(v.encode()).decode() for k,v in files.items()})
        return panel("prepare",action=action,content=json.dumps(data))

    def read():
        return api.call("mainline_read",scope)

    def experiment_context(exp, head, create=False):
        status = dict(scope, mainlineVersion=head, environment="system", environments={"system":"python3"})
        return bindings.prepare_chat(api, scope, status, exp, "new" if create else "add")[1]

    assert '"version": 0' in experiment_context("trial", 0)
    first,second=conn.ROOT,base/"second"
    second.mkdir()
    panel("confirm",**prepare("publish",1,**{"mainline.md":"# First","baseline.md":"Reference"}))
    conn.ROOT=second
    assert panel("state")["role"]=="pending"
    reject(read)
    key=panel("device")["device"]
    reject(lambda:prepare("revise",1,**{"mainline.md":"# Unapproved"}))
    conn.ROOT=first
    grant=dict(accessRevision=panel("state")["accessRevision"],revision=read()["revision"],version=1,target=key,role="full")
    panel("confirm",**panel("prepare",action="approve",content=json.dumps(grant)))
    doc=read()
    draft=dict(scope,revision=doc["revision"],path="mainline.md",content="# Revised")
    assert api.call("mainline_propose",draft)["status"]=="pending_user_review"
    assert panel("draft",revision=doc["revision"])["draft"]["content"]=="# Revised"
    assert panel("state")["draft"]
    token=prepare("revise",1,**{"mainline.md":"# Revised"})
    assert read()==doc
    conn.ROOT=second
    assert not panel("state")["draft"]
    stale=prepare("revise",1,**{"mainline.md":"# Other"})
    conn.ROOT=first
    panel("confirm",**token)
    reject(lambda:panel("confirm",**token))
    reject(lambda:api.call("mainline_propose",draft))
    assert not panel("state")["draft"]
    assert not publication._draft(scope,doc["revision"])
    conn.ROOT=second
    reject(lambda:panel("confirm",**stale))
    assert read()["documents"]["mainline.md"]=="# Revised"
    updated,context=bindings.theory_context(api,scope,scope,"@mainline-1")
    assert updated and "# Revised" in context
    trial = experiment_context("trial", 1)
    assert "# Revised" in trial and "Reference" in trial and "experiments/trial/" in trial
    reject(lambda:experiment_context("TRIAL", 1, True))
    reject(lambda:experiment_context("missing", 1))
    assert not Path("core").exists()
    assert panel("state")["experiments"]==["trial"]
    # A conclusion is a user-authored report. Reads never create output directories.
    from core import reader
    def conclusion(op="read", **extra):
        return reader.handle("conclusion_"+op,dict(scope,experiment="trial",**extra))
    report=Path("outputs/trial/report")
    first_read=conclusion()
    assert not first_read["text"] and not report.exists()
    stamp=first_read["revision"]
    reject(lambda:conclusion("save",revision=stamp,content="🧪"*1501))
    reject(lambda:conclusion("save",revision=stamp,content="  "))
    assert not Path("outputs").exists()
    report.parent.mkdir(parents=True)
    report.symlink_to(base, target_is_directory=True)
    reject(lambda:conclusion("save",revision=stamp,content="test"))
    report.unlink()
    text="**结论**\n"+"🧪"*1493
    assert len(text)==1500
    saved=conclusion("save",revision=stamp,content=text)
    assert saved==conclusion() and saved["text"]==text
    assert (report/"conclusion.md").read_text()==text
    reject(lambda:conclusion("save",revision=stamp,content="stale"))
    saved=conclusion("save",revision=saved["revision"],content="# Updated\r\nFinding")
    assert saved["text"]=="# Updated\nFinding"
    reject(lambda:api.remote("explore_conclusion_save",dict(scope,experiment="../trial",revision=stamp,content="test")))
    assert set(report.iterdir())=={report/"conclusion.md"}
    # The same project is opened by a third, initially unlisted client.
    owner,third=first,base/"third"
    third.mkdir()
    conn.ROOT=third
    third_key=panel("device")["device"]
    def grant_role(role, target=third_key):
        state=panel("state")
        msg=dict(version=1,revision=state["revision"],accessRevision=state["accessRevision"],
                 role=role,target=target,label="Lab")
        return panel("prepare",action="approve",content=json.dumps(msg))
    def check_role(role):
        assert panel("state")["role"]==role
        assert api.remote("list_experiments",scope)["role"]==role
        assert bool(panel("state")["allowed"])==(role=="full")
        assert conclusion()["text"]==saved["text"]
        snapshot=api.remote("published_inventory",dict(scope,experiment="trial"))
        assert snapshot["experiments"]==["trial"]
        assert "trial/report/conclusion.md" in snapshot["units"]["trial/report"]
        assert read()["documents"]["mainline.md"]=="# Revised"
    assert panel("state")["role"]=="pending"
    reject(read)
    conn.ROOT=owner
    panel("confirm",**grant_role("read"))
    conn.ROOT=third
    check_role("read")
    reject(lambda:bindings.prepare_chat(api,scope,dict(role="read",mainlineVersion=1),"new-trial","new"))
    reject(lambda:grant_role("full"))
    reject(lambda:conclusion("save",revision=saved["revision"],content="denied"))
    reject(lambda:api.remote("access_check",dict(scope="experiment")))
    for op in host["WORKSPACE_WRITES"]:
        reject(lambda:host["require_write"](op,scope,publication.workspace_proof(op,scope),host["lineage"]()))
    conn.ROOT=owner
    revision=read()["revision"]
    reject(lambda:grant_role("read",publication.identity()))
    conn.ROOT=second
    assert panel("state")["allowed"] and not panel("state")["isAdmin"]
    reject(lambda:grant_role("full"))
    reject(lambda:api.remote("unregister_workspace",scope))
    reject(lambda:api.remote("register_workspace",scope))
    conn.ROOT=owner
    reject(lambda:grant_role("unknown"))
    old_ticket=grant_role("full")
    panel("confirm",**grant_role("experiment"))
    reject(lambda:panel("confirm",**old_ticket))
    assert read()["revision"]==revision
    conn.ROOT=third
    check_role("experiment")
    reject(lambda:grant_role("full"))
    reject(lambda:prepare("revise",1,**{"mainline.md":"# Not allowed"}))
    reject(lambda:api.call("mainline_propose",dict(draft,revision=revision)))
    reject(lambda:api.remote("access_check",dict(scope="full")))
    assert api.remote("access_check",dict(scope="experiment"))["allowed"]
    saved=conclusion("save",revision=saved["revision"],content="Updated by collaborator")
    update=dict(scope,experiment="trial",revision=saved["revision"],content="Not saved")
    op="explore_conclusion_save"
    proof=publication.workspace_proof(op,update)
    reject(lambda:host["remote_call"](op,dict(update,content="tampered"),{},proof))
    reject(lambda:host["remote_call"](op,update,{},dict(proof,device=key)))
    conn.ROOT=owner
    panel("confirm",**grant_role("read"))
    reject(lambda:host["remote_call"](op,update,{},proof))
    conn.ROOT=third
    check_role("read")
    conn.ROOT=owner
    panel("confirm",**grant_role("revoke"))
    conn.ROOT=third
    reject(read)
    reject(conclusion)
    conn.ROOT=owner
    print("PASS editor, reader, signed workspace writes, demotion, stale grants and shared conclusions")
    before=read()
    token=prepare("revise",1,**{"mainline.md":"# Lost"})
    real=os.replace
    def fail_index(src,dst):
        if Path(dst).name=="index.json":
            raise OSError("Simulated failure")
        real(src,dst)
    with patch.object(os,"replace",fail_index):
        reject(lambda:panel("confirm",**token))
    assert before==read()
    panel("confirm",**prepare("revise",1,**{"baseline.md":"Edited"}))
    frozen=read()["documents"]
    panel("confirm",**prepare("publish",2,**{"mainline.md":"# Second","baseline.md":"Two","evolution.md":"Change","lemma.tex":"Proof","chart.png":"image"}))
    reject(lambda:prepare("revise",1,**{"mainline.md":"# Invalid"}))
    reject(lambda:host["_apply"](host["lineage"](),dict(action="revise",version=1,files={"mainline.md":"QQ=="})))
    panel("confirm",**prepare("revise",2,**{"evolution.md":"Details"}))
    conn.ROOT=first
    assert read()["documents"]["evolution.md"]=="Details"
    assert api.remote("explore_documents",dict(scope,version="1"))["documents"]==frozen
    assert not Path("core").exists()
    assert panel("state")["versions"][0]["experiments"]==["trial"]
    reject(lambda:conclusion("save",revision=saved["revision"],content="frozen"))
    reject(lambda:conclusion())
    assert conclusion(version="1")["text"]==saved["text"]
    reject(lambda:experiment_context("trial", 2))
    reject(lambda:experiment_context("trial", 2, True))
    reject(lambda:experiment_context("next", 1, True))
    new = experiment_context("next", 2, True)
    assert "# Second" in new and "Details" in new and "Proof" in new and "attachments/chart.png" in new
    assert "# Revised" not in new and not Path("experiments/next").exists()
    old = bindings.theory_context(api,scope,scope,"@mainline-1")[1]
    assert "# Revised" in old and "# Second" not in old
    Path(".explore/2/baseline.md").unlink()
    reject(lambda:experiment_context("next", 2, True))
    print("PASS signed mainline edits, shared reads, local drafts, stale writes, rollback and frozen history")


if __name__=="__main__":
    cwd=Path.cwd()
    with tempfile.TemporaryDirectory() as tmp:
        try:
            verify(Path(tmp).resolve())
        finally:
            os.chdir(cwd)
