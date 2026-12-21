"""Run through the native RPC fixture in runtime.py."""
import base64,json,sqlite3

def verify(request,home,area,send,workspace):
    def prepare(action,k,files,basis=(),fail=False):
        state=request("explore_state")
        change=dict(version=k,revision=state["revision"],scope=[state["experiments"],state["archived"]],
                    basis=list(basis),files={n:base64.b64encode(s.encode()).decode() for n,s in files.items()})
        return request("explore_prepare",action=action,content=json.dumps(change),fail=fail)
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
    request("explore_confirm",**prepare("baseline",1,{"baseline.md":"Control"}))
    docs={"mainline.md":"# Second edition","evolution.md":"Evidence","baseline.md":"Control"}
    prepare("publish",2,docs,["other"],fail=True)
    request("explore_confirm",**prepare("publish",2,docs,["study"]))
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
    print("PASS verdict reset, basis selection, causal boundaries, frozen history and theory guard")
