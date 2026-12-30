"""Run through the native RPC fixture in runtime.py."""
import base64,json,sqlite3

def verify(request,home,area,send,workspace):
    def prepare(action,k,files,basis=(),fail=False):
        state=request("explore_state")
        change=dict(version=k,revision=state["revision"],scope=[state["experiments"],state["archived"]],
                    basis=list(basis),files={n:base64.b64encode(s.encode()).decode() for n,s in files.items()})
        return request("explore_prepare",action=action,content=json.dumps(change),fail=fail)
    with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
        tid=db.execute("SELECT thread FROM codex_chats WHERE experiment='@mainline-1' AND state='ready'").fetchone()[0]
    db.close()
    def plan(op,fail=False,**args):
        return send(tid,"theory_manage",dict(**area,operation=op,**args),fail)
    def review(p,action="accept",fail=False):
        token="1"*32
        send("","panel_session",dict(panelSession=token,action="claim"),False)
        return request("theory_review",ticket=p["ticket"],panelSession=token,action=action,fail=fail)
    assert send(tid,"workspace_status",dict(**area),False)["scope"]=="bound_mainline"
    # Use the isolated host HOME for the user's local document, never the test server.
    directory=home.parent/"Documents/CPT"
    directory.mkdir(parents=True,exist_ok=True)
    dest=directory/"derivation.md"
    path="~/Documents/CPT/derivation.md"
    content="给定 $M_0$ 和 $T$\n\n$$\nM_0 \\to M_T\n$$\n\n"
    send("unknown","theory_manage",dict(**area,operation="save_markdown",path=path,content=content),True)
    assert not dest.exists()
    saved=plan("save_markdown",path=path,content=content)
    assert saved["created"] and saved["path"]==str(dest) and dest.read_text()==content
    plan("save_markdown",path=path,content="collision",fail=True)
    original=plan("read_markdown",path=str(dest))
    assert original["revision"]==saved["revision"] and original["content"]==content
    updated=plan("save_markdown",path=path,content=content+"补充",expectedRevision=original["revision"])
    assert not updated["created"] and updated["revision"]!=original["revision"]
    plan("save_markdown",path=path,content="outdated",expectedRevision=original["revision"],fail=True)
    assert dest.read_text()==content+"补充"
    for name in ("baseline.md","outputs/paper.tex","experiments/independent.txt","mainline.md","evolution.md","conclusion.md"):
        assert plan("save_markdown",path=str(directory/name),content="")["created"]
    for folder in ("outputs","experiments",".explore"):
        (directory/folder).mkdir(exist_ok=True)
    (directory/"alias.md").symlink_to(dest)
    (directory/"alias").symlink_to(directory)
    for name in ["AGENTS.md","mainline.md","baseline.md","evolution.md","conclusion.md",
                 "file.txt",".hidden.md","alias.md","alias/mirror.md","../escape.md",
                 "outputs/file.md","experiments/file.md",".explore/file.md",str(home/"other.md"),
                 str(home.parent.parent/"outside.md")]:
        plan("save_markdown",path=str(directory/name),content=content,fail=True)
    plan("read_markdown",path=str(directory/"alias.md"),fail=True)
    assert dest.read_text()==content+"补充" and not (workspace/"derivation.md").exists()
    print("PASS local Markdown create, exact math, edit, collision, stale revision and protected paths")
    plan("delete",fail=True)
    plan("create_experiment", experiment="pilot", task="Missing note", fail=True)
    send(tid,"explore_leaf_save",dict(**area,id="demo",experiment="study",verdict="pruned"),True)
    plan("purpose",experiment="study",content="bad",included=True,fail=True)
    send("unknown","theory_manage",dict(**area,operation="list"),True)
    send(tid,"theory_manage",dict(area,workspace="/other",operation="list"),True)
    new=plan("create_experiment",experiment="pilot",content="Purpose",note="reason",task="Private task")
    assert (workspace/"experiments/pilot").is_dir()
    assert list((workspace/"outputs/pilot").iterdir()) == []
    plan("create_child",experiment="pilot",target="second")
    assert (workspace/"outputs/pilot/second").is_dir()
    plan("create_child",experiment="pilot",target="second/third")
    assert (workspace/"outputs/pilot/second/third").is_dir()
    assert (workspace/"experiments/pilot/second/third").is_dir()
    plan("create_child",experiment="pilot",target="second/../outside",fail=True)
    plan("purpose",experiment="pilot",content="Updated")
    assert plan("conclusion",experiment="pilot",content="Result")["saved"] == "conclusion"
    assert (workspace/"outputs/pilot/conclusion.md").read_text() == "Result"
    saved = request("explore_state")["leaves"]["pilot"]
    assert saved.get("verdict","active") == "active" and not saved.get("included")
    plan("summary",experiment="pilot",content="Private summary")
    assert request("explore_state")["leaves"]["pilot"]["summary"]=="Private summary"
    plan("summary",experiment="study",content="Short summary")
    assert request("explore_state")["leaves"]["study"]["summary"]=="Short summary"
    (workspace/"outputs/pilot/second/evidence.md").write_text("Result")
    plan("evidence",experiment="pilot",evidence=["second/evidence.md"])
    leaf=request("explore_state")["leaves"]["pilot"]
    assert leaf["hypothesis"]=="Updated" and leaf["evidence"]==["outputs/pilot/second/evidence.md"] and not leaf["included"]
    plan("evidence",experiment="pilot",evidence=[])
    verdict_note=plan("suggest_verdict",experiment="pilot",content="Consider refutation")
    review(verdict_note,"discard")
    chat=new["binding"]
    plan("rename_chat",binding=chat,target="revised")
    plan("pin",binding=chat)
    plan("unpin",binding=chat)
    plan("create_chat",note="theory plan")
    assert any(c["note"]=="revised" for c in plan("list")["chats"])
    with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
        assert db.execute("SELECT body FROM message WHERE id=?",[chat]).fetchone()==("Private task",)
        assert not db.execute("SELECT 1 FROM binding WHERE id=?",[chat]).fetchone()
        db.execute("INSERT INTO message(id,agent,origin,external,role,body,attachments) VALUES(?,'codex','fake','test','user','Private history','[]')",[chat])
    db.close()
    history=plan("request_history",binding=chat)
    plan("read_history",ticket=history["ticket"],fail=True)
    review(history)
    assert plan("read_history",ticket=history["ticket"])["privateExcerpts"]==[{"role":"user","text":"Private history","continued":False}]
    assert plan("read_history",ticket=history["ticket"],offset=8)["privateExcerpts"][0]["text"]=="history"
    for op in ["archive_chat","restore_chat"]:
        review(plan(op,binding=chat))
    goal=plan("goal",content="Specific goal")
    assert request("explore_state",action="overview")["plans"][0]["ticket"]==goal["ticket"]
    assert request("explore_state")["goal"]!="Specific goal"
    review(goal)
    assert request("explore_state")["goal"]=="Specific goal"
    review(plan("evolution_summary",content="Start"))
    plan("propose_document",path="mainline.md",content="A new draft")
    updated=request("explore_state")
    request("explore_discard",revision=updated["revision"],ticket=updated["draft"])
    for op in ["archive_experiment","restore_experiment"]:
        review(plan(op,experiment="pilot"))
    plan("next_edition",mainline="Idea",baseline="Controls",evolution="Changes",basis=["pilot"],fail=True)
    review(plan("rename_experiment",experiment="pilot",target="pilot-renamed"))
    assert (workspace/"experiments/pilot-renamed").is_dir()
    assert any(c["experiment"]=="pilot-renamed" and c["binding"]==chat for c in plan("list")["chats"])
    nxt=plan("next_edition",mainline="Idea",baseline="Controls",evolution="Changes",basis=["study"])
    review(nxt,fail=True)
    review(nxt,"discard")
    print("PASS bound planning, private task, approved snapshot history, reviewed changes, no auto-publication")
    def verdict(**args):return request("explore_leaf_save",experiment="study",**args)
    verdict(verdict="refute")
    assert not request("explore_state")["leaves"]["study"]["included"]
    assert request("mainline_read",experiment="study")["experimentDetail"]["purpose"]=="测试目的"
    verdict(included=True)
    assert request("mainline_read")["l0"]["validLeaves"][0]["purpose"]=="测试目的"
    verdict(verdict="pruned")
    verdict(included=True,fail=True)
    request("mainline_read",experiment="study",fail=True)
    verdict(verdict="support")
    verdict(included=True)
    # V2 catalog pages have no bodies and card changes are revision checked.
    identity=request("mainline_read",view="card",experiment="study")["experimentId"]
    page=request("mainline_read",view="catalog",query="STUDY")
    assert page["total"]==1 and page["entries"][0]["experimentId"]==identity and "purpose" not in page["entries"][0]
    assert request("mainline_read",view="catalog",scope="peers",query="pilot-renamed")["total"]==1
    (workspace/"outputs/study/metrics.json").write_text('{"score":[1,2]}')
    path=workspace/"outputs/study/quote.md"
    old=path.read_bytes()
    state=verdict(evidence=["quote.md"])
    record=state["leaf"]["evidenceState"]["outputs/study/quote.md"]
    claim=dict(statement="保留 $x_1$。",conditions="只适用于固定样本",limitations="未验证跨模型",evidenceRefs=[dict(file="quote.md",locator="L1",revision=record["revision"])])
    body=dict(knowledge=json.dumps([claim]),sourceRevision=state["leaf"]["sourceRevision"],revision=state["revision"])
    verdict(**body)
    verdict(**body,fail=True)
    assert request("mainline_read",view="card",experiment="study")["knowledge"]["claims"][0]["conditions"]==claim["conditions"]
    path.write_bytes(b"changed")
    changed=request("mainline_read",view="card",experiment="study")
    assert changed["needsReview"] and not changed["knowledge"] and changed["evidence"]["outputs/study/quote.md"]["status"]=="changed"
    path.write_bytes(old)
    assert request("mainline_read",view="card",experiment="study")["knowledge"]
    print("PASS scoped catalog, proof revision, conditional claims and stale edits")
    args=dict(experiment="study",target="independent",content="new question",reason="upstream evidence")
    plan("progress_experiment",**args,sourceVersion=2,fail=True)
    plan("continue_experiment",experiment="study",target="independent",fail=True)
    plan("progress_experiment",**dict(args,target="study/child"),fail=True)
    child=plan("progress_experiment",**args,note="test stage",task="only in local plan")
    assert child["relation"]=="progress" and child["source"]=="study" and child["binding"]
    plan("progress_experiment",**args,fail=True)
    state=request("explore_state")
    leaf=state["leaves"]["independent"]
    assert leaf["continuedFrom"]==state["leaves"]["study"]["experimentId"]
    assert not leaf.get("included") and "only in local plan" not in json.dumps(state)
    assert not list((workspace/"experiments/independent").iterdir())
    plan("create_child",experiment="study",target="promoted")
    pending=plan("create_chat",experiment="study",note="keep me",task="exact task")
    def promote(binding):
        state=request("explore_state")
        spec=dict(version=1,experiment="study",target="promoted",label="promoted",promoteEmpty=True,
                  purpose=False,history=False,environment=True,relation="progress",references=True,
                  code=False,models=False,outputs=False,sources=[],hypothesis="new",basis="old")
        data=dict(version=1,experiment="study",target="promoted",movePending=binding,files={},
                  scope=[state["experiments"],state["archived"]],revision=state["revision"],continuations=[spec])
        return request("explore_prepare",action="inherit",content=json.dumps(data))
    request("explore_confirm",fail=True,**promote(child["binding"]))
    ticket=promote(pending["binding"])
    marker=workspace/"outputs/study/promoted/.hidden"
    marker.write_text("keep")
    request("explore_confirm",fail=True,**ticket)
    assert marker.read_text()=="keep"
    assert any(c["binding"]==pending["binding"] and c["experiment"]=="study" for c in plan("list")["chats"])
    marker.unlink()
    request("explore_confirm",**promote(pending["binding"]))
    for base in ("outputs","experiments"):
        assert (workspace/base/"promoted").is_dir() and not (workspace/base/"study/promoted").exists()
    with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
        assert db.execute("SELECT experiment,body FROM conversation JOIN message USING(id) WHERE id=?",
                          (pending["binding"],)).fetchall()==[("promoted","exact task")]
    db.close()
    print("PASS typed stage planning, stale folder rollback and intact private task transfer")
    request("explore_confirm",**prepare("baseline",1,{"baseline.md":"Control"}))
    docs={"mainline.md":"# Second edition","evolution.md":"Evidence","baseline.md":"Control"}
    prepare("publish",2,docs,["other"],fail=True)
    # Keep the same experiment busy through publication. Directory moves
    # still require an idle experiment, but advancing the index never does.
    fake_tmux=home.parent/"tmux"
    checks=home.parent/"tmux-probes"
    fake_tmux.write_text("#!/bin/sh\necho probe >> \"$HOME/tmux-probes\"\nprintf 'study\\t0\\n'\n")
    fake_tmux.chmod(0o700)
    try:
        request("experiment_prepare",experiment="study",action="archive")
        assert checks.exists()
        checks.unlink()
        request("explore_confirm",**prepare("publish",2,docs,["study"]))
        assert not checks.exists() and path.read_bytes()==old
        print("PASS M1 to M2 ignores live tmux names and malformed session rows do not block archive")
    finally:
        fake_tmux.unlink()
    plan("create_experiment",experiment="frozen",fail=True)
    data=request("mainline_read")
    assert data["basis"]==["study"] and data["version"]==2
    assert [item["experiment"] for item in data["l0"]["validLeaves"]]==["study"]
    request("mainline_read",experiment="other",fail=True)
    verdict(verdict="refute",fail=True)
    request("experiment_prepare",experiment="study",action="delete",fail=True)
    with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
        db.execute("INSERT INTO codex_chat_context VALUES('live',1,'demo','{}')")
        db.execute("INSERT INTO codex_chat_context VALUES('theory',1,'demo','{}')")
        db.execute("INSERT INTO codex_chats VALUES(?,?,?,?,'theory','theory','system','ready')",("alias",str(workspace),"@mainline-1","note:theory"))
    db.close()
    send("live","mainline_read",dict(**area,id="demo",version="2"),True)
    send("live","read_file",dict(**area,path=".explore/2/mainline.md"),True)
    send("live","read_file",dict(**area,path=".explore/1/mainline.md"),False)
    send("theory","create_experiment",dict(**area,experiment="forbidden"),True)
    assert not (workspace/"experiments/forbidden").exists()
    def lookup(op, fail=False, thread="theory", **kwargs):
        return send(thread,"theory_read",dict(**area,operation=op,**kwargs),fail)
    assert lookup("documents")["version"]==1
    assert lookup("documents",view="catalog")["total"]==1
    assert lookup("read",path="outputs/study/metrics.json",pointer="/score/1")["text"]=="2"
    lookup("read",True,path="outputs/study/metrics.json",pointer="/score/2")
    lookup("read",True,path="outputs/study/quote.md",expectedRevision="stale")
    assert lookup("read",path="outputs/study/quote.md",expectedRevision=record["revision"])["revision"]==record["revision"]
    assert lookup("documents",view="card",experiment="study")["experimentId"]==identity
    lookup("documents",True,view="section",document="mainline.md",version="2")
    assert lookup("documents",view="section",document="mainline.md",lines=1)["text"]=="# 修订\n"
    assert request("mainline_read",view="catalog",query="pilot-renamed")["total"]==0
    request("mainline_read",view="card",experiment="pilot-renamed",fail=True)
    assert lookup("read",path=".explore/1/mainline.md")["text"]
    assert [e["name"] for e in lookup("list",path=".explore")["entries"]]==["1"]
    assert ".explore/2/mainline.md" not in lookup("search",pattern="*.md")["paths"]
    lookup("read",True,path=".explore/2/mainline.md")
    lookup("read",True,path="outputs/study/raw/hidden.html")
    lookup("documents",True,version="2")
    lookup("documents",True,thread="live")
    lookup("documents",True,thread="missing")
    lookup("documents",True,path="README.md")
    assert send("theory","math_check",dict(expression="sin(pi/2) + 2**-2 - sqrt(4)"),False)["value"]==-.75
    for expr in ["log(-1)","1/0","__import__('os')","("*300+"1"+")"*300,"exp(9999)"]:
        send("theory","math_check",dict(expression=expr),True)
    request("explore_confirm",**prepare("publish",3,dict(docs,**{"mainline.md":"# Third edition"})))
    assert request("mainline_read",view="catalog")["entries"][0]["experiment"]=="study"
    assert request("mainline_read",view="card",experiment="study")["version"]==1
    assert lookup("documents",view="catalog")["version"]==1
    plan("save_markdown",path="~/Documents/CPT/frozen.md",content="frozen",fail=True)
    assert not (directory/"frozen.md").exists()
    # This historical binding can still create independent personal notes.
    frozen=plan("save_markdown",path="~/Documents/notes/frozen.tex",content="")
    assert frozen["created"]
    plan("save_markdown",path="~/Documents/notes/frozen.tex",content="v1",append=True,expectedRevision=frozen["revision"])
    assert plan("read_markdown",path="~/Documents/notes/frozen.tex")["content"]=="v1"
    print("PASS M3 can discover included M1 evidence without a direct M2 basis")
    state=request("explore_state")
    historical=dict(version="1", revision=state["revision"])
    verdict(**historical,verdict="refute",hypothesis="blocked",fail=True)
    verdict(version="2",revision=state["revision"],verdict="refute",fail=True)
    verdict(historyVisible=True,fail=True)
    revised=verdict(**historical,verdict="refute")
    assert revised["leaf"]["verdict"]=="refute" and not revised["leaf"]["included"]
    verdict(**historical,verdict="support",fail=True)
    after=request("explore_state")
    assert after["versions"]==state["versions"] and after["conclusions"]==state["conclusions"]
    assert after["leaves"]["study"]["verdict"]=="refute"
    request("mainline_read",view="card",experiment="study",scope="authorized",fail=True)
    request("mainline_read",view="card",experiment="study",fail=True)
    print("PASS historical verdict update, revision checks, immutable documents and retired access scope")

    # Isolated native client fixture for a bound mainline in the new edition.
    with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
        db.execute("INSERT INTO codex_chats VALUES(?,?,?,?,'plan-three','plan-three','system','ready')",
                   ("alias",str(workspace),"@mainline-3","note:new edition"))
        db.execute("INSERT INTO codex_chat_context VALUES('plan-three',3,'demo','{}')")
    db.close()
    original_tid=tid
    tid="plan-three"
    plan("progress_experiment",**dict(args,target="wrong-edition"),fail=True)
    plan("continue_experiment",experiment="independent",sourceVersion=2,target="independent",fail=True)
    carried=plan("continue_experiment",experiment="independent",sourceVersion=1,target="independent")
    assert carried["experiment"]=="independent--KM3" and carried["relation"]=="continuation"
    link=request("explore_state")["leaves"][carried["experiment"]]["continuation"]
    assert link["version"]==1 and link["source"]=="independent" and not link["history"]
    print("PASS typed cross-edition planning with exact frozen source and independent key")
    import delegation
    delegation.verify(plan,home,workspace,send,area)
    # Only isolated native threads in the temporary SSH fixture are simulated.
    source = carried["experiment"]
    with sqlite3.connect(home/"conversations/chats.sqlite3") as db:
        for t in ("worker-one","worker-two"):
            db.execute("INSERT INTO codex_chats VALUES(?,?,?,?,?,?,?,'ready')",
                ("alias",str(workspace),source,"note:"+t,t,t,"system"))
            db.execute("INSERT INTO codex_chat_context VALUES(?,3,'demo','{}')",(t,))
        db.execute("INSERT INTO message(id,agent,origin,external,role,body,attachments) VALUES('worker-two','codex','fixture','private','user','only after approval','[]')")
    db.close()
    def work(op,fail=False,**args):
        return send("worker-one","theory_manage",dict(**area,operation=op,**args),fail)
    assert {c["experiment"] for c in work("list")["chats"]}=={source}
    work("purpose",experiment="study",content="other",fail=True)
    work("create_experiment",experiment="forbidden",fail=True)
    work("goal",content="forbidden",fail=True)
    work("create_chat",note="follow",task="private local plan")
    work("purpose",content="test hypothesis")
    work("conclusion",content="test result")
    work("summary",content="test summary")
    work("evidence",evidence=[])
    assert request("explore_state")["leaves"][source]["summary"]=="test summary"
    work("request_history",binding="plan-three",fail=True)
    ask=work("request_history",binding="worker-two")
    work("read_history",ticket=ask["ticket"],fail=True)
    review(ask)
    assert work("read_history",ticket=ask["ticket"])["privateExcerpts"][0]["text"]=="only after approval"
    send("worker-two","theory_manage",dict(**area,operation="read_history",ticket=ask["ticket"]),True)
    exp=work("progress_experiment",target="progress-demo",content="question",reason="basis",note="next",task="private")
    assert exp["source"]==source and exp["experiment"]=="progress-demo"
    print("PASS bound experiment ownership, follow-up, progress, records and approved private snapshot")
    def attachment(change,**args):
        p=plan("propose_attachment",change=change,**args)
        return review(p)
    file=workspace/".explore/3/attachments/test-27.md"
    p=plan("propose_attachment",path=file.name,change="add",content="first")
    assert not file.exists()
    review(p)
    assert file.read_text()=="first"
    p=plan("propose_attachment",path=file.name,change="replace",content="second")
    file.write_text("changed")
    review(p,fail=True)
    assert file.read_text()=="changed"
    review(p,"discard")
    attachment("replace",path=file.name,content="new")
    attachment("rename",path=file.name,target="other.md")
    assert file.with_name("other.md").read_text()=="new"
    attachment("delete",path="other.md")
    assert not file.with_name("other.md").exists()
    print("PASS four attachment proposals, user confirmation and stale source refusal")
    old=dict(**area,operation="suggest_continuation",experiment="promoted",target="from-first",reason="verify again")
    send(original_tid,"theory_manage",dict(old,experiment=source),True)
    p=send(original_tid,"theory_manage",old,False)
    assert not (workspace/"experiments/from-first").exists()
    assert any(x["ticket"]==p["ticket"] for x in request("explore_state",action="overview")["plans"])
    review(p)
    assert request("explore_state")["leaves"]["from-first"]["continuation"]["source"]=="promoted"
    print("PASS historical proposal accepted only by the current panel")

    path="experiments/progress-demo/b.py"
    other=workspace/path
    other.write_text("print(1)")
    raw=send("worker-one","read_file",dict(**area,path=path),False)
    change=dict(path=path,content="print(2)",reason="correct output",expectedRevision=raw["revision"])
    send("worker-one","write_file",dict(**area,path=path,content="wrong"),True)
    p=work("propose_edit",**change)
    assert other.read_text()=="print(1)"
    other.write_text("stale")
    review(p,fail=True)
    assert other.read_text()=="stale"
    review(p,"discard")
    change["expectedRevision"]=send("worker-one","read_file",dict(**area,path=path),False)["revision"]
    p=work("propose_edit",**change)
    review(p)
    assert other.read_text()=="print(2)"
    review(p,fail=True)
    print("PASS scoped single file change, approval, concurrent edit and replay")
