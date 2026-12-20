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
    api.remote = lambda name,args: host["remote_call"](name,args,host["KIND_EXTENSIONS"],publication.workspace_proof(name,args))
    conn.SERVERS={"example":{"host":"example.invalid"}}
    scope=dict(server="example",workspace=str(project),id="demo")

    def panel(name,**extra):
        return publication.handle("explore_"+name,dict(scope,**extra))

    conn.select_server("example",str(project))
    api.remote("register_workspace",scope)
    assert panel("state")["isAdmin"] and not panel("state")["versions"]
    def prepare(action,n,*,summary="",basis=None,goal=None,**files):
        state=panel("state")
        data=dict(revision=state["revision"],version=n,scope=[state["experiments"],state["archived"]],
                  files={k:base64.b64encode(v.encode()).decode() for k,v in files.items()})
        if summary:
            data["summary"] = summary
        if basis is not None:
            data["basis"] = basis
        if goal is not None:
            data["goal"] = goal
        return panel("prepare",action=action,content=json.dumps(data))

    def read(**extra):
        return api.call("mainline_read",dict(scope,**extra))

    def experiment_context(exp, head, create=False, hypothesis=""):
        status = dict(scope, mainlineVersion=head, environment="system", environments={"system":"python3"})
        return bindings.prepare_chat(api, scope, status, exp, "new" if create else "add", hypothesis=hypothesis)[1]

    assert '"version": 0' in experiment_context("trial", 0)
    def new_theory(version):
        return bindings.prepare_chat(api, scope, scope, f"@mainline-{version}", "add")[1]

    def snapshot_of(context):
        return json.loads(context.rsplit("\n", 1)[-1])

    def focus_conclusion(context):
        snap = snapshot_of(context)
        return (snap.get("l1", {}).get("experimentFocus") or {}).get("conclusion", "")

    def valid_leaf_map(context):
        snap = snapshot_of(context)
        return {item["experiment"]: item for item in snap.get("l0", {}).get("validLeaves", [])}

    # Legacy 2.5.0 report/conclusion.md fallback works even before publication.
    early = Path("outputs/trial/report/conclusion.md")
    early.parent.mkdir(parents=True)
    early.write_text("Before publication")
    assert focus_conclusion(experiment_context("trial", 0)) == "Before publication"
    early.unlink()
    for folder in list(early.parents)[:3]:
        folder.rmdir()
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
    # Primary location is outputs/<exp>/conclusion.md; legacy report/conclusion.md falls back seamlessly.
    from core import reader
    def conclusion(op="read", **extra):
        return reader.handle("conclusion_"+op,dict(scope,experiment="trial",**extra))
    exp_out=Path("outputs/trial")
    first_read=conclusion()
    assert not first_read["text"] and not exp_out.exists()
    stamp=first_read["revision"]
    reject(lambda:conclusion("save",revision=stamp,content="🧪"*1501))
    reject(lambda:conclusion("save",revision=stamp,content="  "))
    assert not Path("outputs").exists()
    Path("outputs").mkdir(parents=True)
    exp_out.symlink_to(base, target_is_directory=True)
    reject(lambda:conclusion("save",revision=stamp,content="test"))
    exp_out.unlink()
    text="**结论**\n"+"🧪"*1493
    assert len(text)==1500
    saved=conclusion("save",revision=stamp,content=text)
    assert saved==conclusion() and saved["text"]==text
    assert (exp_out/"conclusion.md").read_text()==text
    assert focus_conclusion(experiment_context("trial",1)) == text
    # While trial is 'active', mainline chat lists it under activeExperiments without dumping unvetted conclusions.
    assert snapshot_of(new_theory(1))["l1"]["activeExperiments"] == ["trial"]
    assert not valid_leaf_map(new_theory(1))
    # A label never promotes an experiment by itself.
    reject(lambda:panel("leaf_save", experiment="trial", included=True))
    reject(lambda:panel("leaf_save", experiment="trial", included="false"))
    panel("leaf_save", experiment="trial", verdict="support", hypothesis="If X holds, baseline drops >5%")
    assert not valid_leaf_map(new_theory(1))
    assert read(experiment="trial")["experimentDetail"]["conclusion"] == text
    reject(lambda:panel("summarize",experiment="trial"))
    reject(lambda:panel("leaf_save",experiment="trial",verdict="refute",included=True))
    panel("leaf_save",experiment="trial",verdict="support",included=True)
    assert valid_leaf_map(new_theory(1))["trial"]["summary"] == "**结论**"
    assert valid_leaf_map(new_theory(1))["trial"]["verdict"] == "support"
    reject(lambda:conclusion("save",revision=stamp,content="stale"))
    saved=conclusion("save",revision=saved["revision"],content="# Updated\r\nFinding")
    assert saved["text"]=="# Updated\nFinding"
    reject(lambda:api.remote("explore_conclusion_save",dict(scope,experiment="../trial",revision=stamp,content="test")))
    assert set(exp_out.iterdir())=={exp_out/"conclusion.md"}
    assert valid_leaf_map(new_theory(1))["trial"]["summary"] == "Updated"
    assert focus_conclusion(experiment_context("fresh",1,True)) == ""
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
        assert valid_leaf_map(new_theory(1))["trial"]["summary"]
        assert focus_conclusion(experiment_context("trial",1))==saved["text"]
        snapshot=api.remote("published_inventory",dict(scope,experiment="trial"))
        assert snapshot["experiments"]==["trial"]
        assert read()["documents"]["mainline.md"]=="# Revised"
    assert panel("state")["role"]=="pending"
    reject(read)
    conn.ROOT=owner
    panel("confirm",**grant_role("read"))
    conn.ROOT=third
    check_role("read")
    reject(lambda:panel("leaf_save",experiment="trial",included=False))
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
    receipts=[json.loads(p.read_bytes()) for p in (base/"activity").glob("*/inbox/*.json")]
    assert any(r["action"]=="publish" and r["name"]=="v:1" for r in receipts)
    edits=[r for r in receipts if r["action"]=="edit" and r["name"]=="e:trial"]
    assert len(edits)==5 and len({r["actor"] for r in edits})==2, len(edits)
    assert all(set(r)=={"action","name","target","actor","at"} for r in receipts)
    print("PASS signed writes, private activity receipts and shared conclusions")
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
    panel("confirm",**prepare("publish",2,summary="M2 unifies mechanism",basis=["trial"],goal="Unify sparse causal attention",
                              **{"mainline.md":"# Second","baseline.md":"Two","evolution.md":"Change","lemma.tex":"Proof","chart.png":"image"}))
    reject(lambda:prepare("revise",1,**{"mainline.md":"# Invalid"}))
    reject(lambda:host["_apply"](host["lineage"](),dict(action="revise",version=1,files={"mainline.md":"QQ=="})))
    panel("confirm",**prepare("revise",2,**{"evolution.md":"Details"}))
    conn.ROOT=first
    assert read()["documents"]["evolution.md"]=="Details"
    assert api.remote("explore_documents",dict(scope,version="1"))["documents"]==frozen
    assert not Path("core").exists()
    assert panel("state")["versions"][0]["experiments"]==["trial"]
    assert panel("state")["goal"] == "Unify sparse causal attention"
    assert panel("state")["versions"][1]["summary"] == "M2 unifies mechanism"
    assert panel("state")["versions"][1]["basis"] == ["trial"]
    # Frozen experiment leaves cannot be mutated in M2.
    reject(lambda:panel("leaf_save",experiment="trial",verdict="pruned"))
    reject(lambda:conclusion("save",revision=saved["revision"],content="frozen"))
    reject(lambda:conclusion())
    assert conclusion(version="1")["text"]==saved["text"]
    reject(lambda:experiment_context("trial", 2))
    reject(lambda:experiment_context("trial", 2, True))
    reject(lambda:experiment_context("next", 1, True))
    new = experiment_context("next", 2, True, hypothesis="If ablation drops >3%, module B is necessary")
    assert "# Second" in new and "Details" in new and "Proof" not in new and "attachments/lemma.tex" in new and "attachments/chart.png" in new
    assert "If ablation drops >3%, module B is necessary" in new
    assert "# Revised" not in new and not Path("experiments/next").exists()
    old = bindings.theory_context(api,scope,scope,"@mainline-1")[1]
    assert "# Revised" in old and "# Second" not in old and "M2 unifies mechanism" not in old
    for name, text in (("alpha","First finding"),("beta","# Second finding"),("noise","Off-track run"),("anomaly_seed","Unexpected phase shift"),("empty","  "),("absent",None)):
        Path("experiments",name).mkdir()
        if text is not None:
            # Mix legacy report/conclusion.md and new outputs/<exp>/conclusion.md to test 100% compatibility!
            if name in ("alpha", "empty"):
                report=Path("outputs",name,"report")
                report.mkdir(parents=True)
                (report/"conclusion.md").write_text(text)
            else:
                out_dir=Path("outputs",name)
                out_dir.mkdir(parents=True)
                (out_dir/"conclusion.md").write_text(text)
    Path(".archive/retired/report").mkdir(parents=True)
    Path(".archive/retired/report/conclusion.md").write_text("Archived")
    # Create an evidence chart and verify raw/ paths are rejected.
    Path("outputs/anomaly_seed/sub").mkdir(parents=True, exist_ok=True)
    Path("outputs/anomaly_seed/sub/phase.png").write_bytes(b"png")
    Path("outputs/anomaly_seed/raw").mkdir(parents=True, exist_ok=True)
    Path("outputs/anomaly_seed/raw/dump.json").write_text("{}")
    reject(lambda:panel("leaf_save",experiment="anomaly_seed",evidence=["outputs/anomaly_seed/raw/dump.json"]))
    reject(lambda:panel("leaf_save",experiment="anomaly_seed",evidence=["outputs/alpha/report/conclusion.md"]))
    panel("leaf_save",experiment="alpha",verdict="refute",hypothesis="Test necessity of norm")
    panel("leaf_save",experiment="anomaly_seed",verdict="anomaly",hypothesis="Test scaling boundary",evidence=["sub/phase.png"])
    panel("leaf_save",experiment="noise",verdict="pruned",hypothesis="Bad learning rate")
    reject(lambda:panel("leaf_save",experiment="noise",included=True))
    reject(lambda:prepare("publish",3,basis=["alpha"],**{"mainline.md":"# Third","baseline.md":"B","evolution.md":"E"}))
    # Old indices have no membership field. Opening a project must not rewrite them.
    index=Path(".explore/index.json")
    legacy_index=json.loads(index.read_text())
    for leaf in legacy_index["leaves"].values():
        leaf.pop("included",None)
    index.write_text(json.dumps(legacy_index))
    assert set(valid_leaf_map(new_theory(2)))=={"trial"}
    assert read()["basis"]==["trial"]
    assert json.loads(index.read_text())==legacy_index
    for exp in ("alpha","anomaly_seed"):
        panel("leaf_save",experiment=exp,included=True)
    # 1. Causal single-direction: M1 theory chat strictly masks M2 spine, M2 valid leaves, and M2 active experiments.
    m1_snap = snapshot_of(new_theory(1))
    assert [s["version"] for s in m1_snap["l0"]["spine"]] == [1]
    assert set(valid_leaf_map(new_theory(1))) == {"trial"}
    assert "alpha" not in json.dumps(m1_snap) and "anomaly_seed" not in json.dumps(m1_snap)
    # 2. Signal-to-noise isolation at M2:
    #    - L0 has M1->M2 spine (M1 falls back to title 'Revised', M2 uses summary 'M2 unifies mechanism')
    #    - L0 validLeaves has trial (M1 support), alpha (M2 refute), anomaly_seed (M2 anomaly + evidence)
    #    - 'noise' (pruned) and 'retired' (archived) are completely masked!
    #    - 'beta' (active) is NOT in validLeaves; in M2 theory chat only its name appears in activeExperiments,
    #      and in alpha's experiment chat 'beta' conclusion '# Second finding' does NOT leak!
    m2_theory = new_theory(2)
    m2_snap = snapshot_of(m2_theory)
    assert [s["summary"] for s in m2_snap["l0"]["spine"]] == ["Revised", "M2 unifies mechanism"]
    assert set(valid_leaf_map(m2_theory)) == {"trial", "alpha", "anomaly_seed"}
    assert not m1_snap["l0"]["goal"]
    reject(lambda:read(experiment="noise"))
    reject(lambda:panel("leaf_save",experiment="absent",verdict="support"))
    reject(lambda:prepare("publish",3,basis=["beta"],**{"mainline.md":"# Third","baseline.md":"B","evolution.md":"E"}))
    assert read(experiment="anomaly_seed")["experimentDetail"]["evidence"] == ["outputs/anomaly_seed/sub/phase.png"]
    assert "noise" not in m2_theory and "Off-track run" not in m2_theory and "Archived" not in m2_theory
    assert "# Second finding" not in m2_theory
    assert set(m2_snap["l1"]["activeExperiments"]) == {"absent", "beta", "empty"}
    alpha_ctx = experiment_context("alpha", 2)
    assert alpha_ctx.count("First finding")==1
    assert focus_conclusion(alpha_ctx) == "First finding"
    assert "# Second finding" not in alpha_ctx and "Off-track run" not in alpha_ctx
    import sqlite3
    db=sqlite3.connect(":memory:")
    bindings.context_index(db)
    bindings.remember_context(db,"example",scope,alpha_ctx)
    def refresh():
        return bindings.refresh_context(api,db,"example",scope,"alpha")
    assert refresh() is None
    # A revision is shared in place. Withdrawal removes the summary but retains same-edition access.
    def revise_peer(text):
        args=dict(scope,experiment="anomaly_seed")
        rev=reader.handle("conclusion_read",args)["revision"]
        reader.handle("conclusion_save",dict(args,revision=rev,content=text))
    revise_peer("Revised boundary")
    assert snapshot_of(refresh()[0])["changed"][0]["summary"]=="Revised boundary"
    panel("leaf_save",experiment="anomaly_seed",included=False)
    assert snapshot_of(refresh()[0])["withdrawnFromContext"]==["anomaly_seed"]
    assert read(experiment="anomaly_seed")["experimentDetail"]["conclusion"]=="Revised boundary"
    revise_peer("Unexpected phase shift")
    panel("leaf_save",experiment="anomaly_seed",included=True)
    assert refresh() is None
    panel("leaf_save",experiment="anomaly_seed",verdict="support")
    assert snapshot_of(refresh()[0])["withdrawnFromContext"]==["anomaly_seed"]
    assert not panel("state")["leaves"]["anomaly_seed"]["included"]
    panel("leaf_save",experiment="anomaly_seed",verdict="anomaly")
    assert not panel("state")["leaves"]["anomaly_seed"]["included"]
    panel("leaf_save",experiment="anomaly_seed",included=True)
    panel("leaf_save",experiment="anomaly_seed",verdict="pruned")
    delta=snapshot_of(refresh()[0])
    assert delta["withdrawnFromContext"]==["anomaly_seed"] and "documents" not in delta
    panel("leaf_save",experiment="anomaly_seed",verdict="anomaly")
    assert refresh() is not None
    panel("leaf_save",experiment="anomaly_seed",included=True)
    assert refresh() is None
    assert api.remote("explore_documents",dict(scope,ceiling=1))["version"]==1
    reject(lambda:api.remote("explore_documents",dict(scope,ceiling=1,version="2")))
    bound=dict(scope,registration=scope["id"],ceiling=1)
    assert {r["name"] for r in api.remote("list_files",dict(bound,path=".explore"))["entries"]}=={"1"}
    reject(lambda:api.remote("read_file",dict(bound,path=".explore/2/mainline.md")))
    assert "alpha" not in str(api.remote("search_files",dict(bound,path=".",pattern="*")))
    files=panel("files",version="2",action="cite")["files"]
    assert any(f.startswith("trial/") for f in files) and not any(f.startswith("noise/") for f in files)
    path="outputs/"+next(f for f in files if f.startswith("trial/"))
    assert panel("read",version="2",path=path,action="cite")["data"]
    reject(lambda:panel("read",version="2",path=path))
    assert panel("state",action="overview")["running"]==[]
    from core import chats
    with patch.object(conn,"CONVERSATIONS",base/"isolated"):
        test_db=chats.database()
        test_db.execute("INSERT INTO chats VALUES(?,?,?,?,?,?,?,?)",("example",str(project),"trial","note:a","b","test-thread","system","ready"))
        bindings.remember_context(test_db,"b",scope,old)
        test_db.commit()
        test_db.close()
        with patch.dict(os.environ,KUROMIMI_CALL_THREAD="test-thread"):
            assert read()["version"]==1
            reject(lambda:read(version="2"))
            reject(lambda:api.call("read_file",dict(server="example",workspace=str(project),path=".explore/2/mainline.md")))
        with patch.dict(os.environ,KUROMIMI_CALL_THREAD="ordinary"):
            assert read()["version"]==2
    assert all(not f.startswith("trial/") for f in panel("files",version="2")["files"])
    saved_state=panel("state")
    with patch("core.occam._native_json",return_value={"content":"Draft only"}) as generate:
        for field in ("goal","name","note","hypothesis","conclusion","summary","mainline.md","baseline.md","evolution.md"):
            opts={"experiment":"beta"} if field in ("hypothesis","conclusion") else {}
            draft=panel("fill",path=field,version="2",content=json.dumps({"instruction":"Draft", "basis":["alpha"]}),**opts)
            assert draft=={"content":"Draft only"}
            request=generate.call_args.args[0]
            assert "Off-track run" not in request and "Unexpected phase shift" not in request
            assert ("Second finding" in request)==bool(opts)
        panel("fill",path="note",version="1",content="{}")
        assert "anomaly_seed" not in generate.call_args.args[0]
        reject(lambda:panel("fill",path="verdict",version="2",content="{}"))
        reject(lambda:panel("fill",path="conclusion",experiment="alpha",version="1",content="{}"))
    assert saved_state==panel("state")
    crowded=dict(version=2,l0=dict(validLeaves=[dict(experiment=str(i),summary="a"*120,version=2) for i in range(400)]))
    short=bindings.compact(crowded)
    assert short["omitted"]>0 and len(json.dumps(short))<=24000
    legacy=bindings.refresh_context(api,db,"legacy",dict(server="example",workspace=str(project)),"trial")
    assert snapshot_of(legacy[0])["version"]==1 and "anomaly_seed" not in legacy[0]
    assert bindings.refresh_context(api,db,"legacy",scope,"trial") is None
    db.close()
    beta_ctx = experiment_context("beta", 2)
    assert focus_conclusion(beta_ctx) == "# Second finding"
    assert focus_conclusion(experiment_context("empty", 2)) == ""
    assert focus_conclusion(experiment_context("absent", 2)) == ""
    assert not Path("outputs/absent").exists()
    # 3. L2 on-demand pull via mainline_read(version=..., experiment=...):
    beta_detail = read(experiment="beta")["experimentDetail"]
    assert beta_detail["conclusion"] == "# Second finding" and beta_detail["verdict"] == "active"
    m1_doc = read(version="1", experiment="trial")
    assert m1_doc["version"] == 1 and m1_doc["experimentDetail"]["verdict"] == "support"
    reject(lambda:read(version="1", experiment="alpha"))
    # Pruned experiments cannot be selected as evolution basis, and can be switched back to active/valid at any time.
    reject(lambda:prepare("publish",3,basis=["noise"],**{"mainline.md":"# Third","baseline.md":"Three","evolution.md":"Step 3"}))
    edit_time=panel("leaf_save",experiment="noise",verdict="active")["leaf"]["modified"]
    assert edit_time>0 and panel("state")["leaves"]["noise"]["modified"]==edit_time
    assert "noise" in snapshot_of(new_theory(2))["l1"]["activeExperiments"]
    panel("leaf_save",experiment="noise",verdict="pruned")
    previous_edit=panel("state")["leaves"]["alpha"]["modified"]
    for include in (False, True):
        selected=panel("leaf_save",experiment="alpha",included=include)["leaf"]
        assert selected["included"] is include and selected["modified"]==previous_edit
    with patch("core.occam._native_json",return_value={"content":"Concise finding"}):
        assert panel("summarize",experiment="alpha")["leaf"]["summary"]=="Concise finding"
    assert panel("state")["leaves"]["alpha"]["modified"]==previous_edit
    assert valid_leaf_map(new_theory(2))["alpha"]["summary"]=="Concise finding"
    with patch("core.occam._native_json",side_effect=ValueError):
        assert panel("summarize",experiment="alpha")["fallback"]
    previous=api.remote("explore_state",dict(scope,summaryFor="alpha"))["conclusionStamps"]["alpha"]
    Path("outputs/alpha/report/conclusion.md").write_text("Updated result")
    reject(lambda:api.remote("explore_leaf_save",dict(scope,experiment="alpha",summary="Outdated",sourceStamp=previous,sourceVerdict="refute")))
    assert valid_leaf_map(new_theory(2))["alpha"]["summary"]=="Updated result"
    # Symlinked conclusion in active edition is still caught and rejected.
    link=Path("outputs/empty/report/conclusion.md")
    link.unlink()
    link.symlink_to(Path("outputs/alpha/report/conclusion.md").resolve())
    reject(lambda:new_theory(2))
    assert focus_conclusion(experiment_context("beta",2)) == "# Second finding"
    link.unlink()
    print("PASS causal L0/L1/L2 context engine, 5-state verdicts, pruning isolation, legacy fallback and L2 mainline_read")
    # A legacy current leaf must stay excluded after freezing, even without other edits.
    panel("leaf_save",experiment="beta",verdict="support")
    legacy_index=json.loads(index.read_text())
    legacy_index["leaves"]["beta"].pop("included")
    index.write_text(json.dumps(legacy_index))
    panel("confirm",**prepare("publish",3,basis=["alpha"],**{"mainline.md":"# Third","baseline.md":"B","evolution.md":"E"}))
    assert read()["basis"]==["alpha"]
    assert set(valid_leaf_map(new_theory(3)))=={"trial","alpha","anomaly_seed"}
    assert not panel("state")["leaves"]["beta"]["included"]
    assert read(version="2",experiment="beta")["experimentDetail"]["conclusion"]=="# Second finding"
    reject(lambda:read(experiment="beta"))
    reject(lambda:api.remote("explore_documents",dict(scope,ceiling=3,version="2",experiment="beta")))
    for cap in (2,3):
        bound=dict(scope,registration="demo",ceiling=cap)
        names={e["name"] for e in api.remote("list_files",dict(bound,path="outputs"))["entries"]}
        assert ("beta" in names)==(cap==2) and "alpha" in names
    reject(lambda:api.remote("read_file",dict(bound,path="outputs/beta/conclusion.md")))
    assert not any(f.startswith("beta/") for f in panel("files",version="3",action="cite")["files"])
    print("PASS explicit inclusion, legacy freeze, partial basis and scoped reads")
    Path(".explore/3/baseline.md").unlink()
    reject(lambda:experiment_context("next", 3, True))
    print("PASS signed mainline edits, shared reads, local drafts, stale writes, rollback and frozen history")


if __name__=="__main__":
    cwd=Path.cwd()
    with tempfile.TemporaryDirectory() as tmp:
        try:
            verify(Path(tmp).resolve())
        finally:
            os.chdir(cwd)
