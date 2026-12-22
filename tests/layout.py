"""Exercise native review and undo in the isolated runtime.py workspace."""

def verify(request,workspace,fake,launcher):
    fake.replace(launcher)
    src=workspace/"experiments/study/summary.csv"
    dest=workspace/"outputs/study/summary.csv"
    src.write_text("value\n2")
    plan=request("layout_prepare")
    assert any(r.get("selectable") and r["state"]=="review" for r in plan["issues"])
    plan=request("layout_prepare",action="retry")
    row=next(i for i in plan["issues"] if i["path"].endswith("summary.csv"))
    assert row["state"]=="ready",plan
    params=dict(action="apply",arguments=[row["id"]],confirm="apply",ticket=plan["ticket"])
    src.write_text("updated")
    request("layout_confirm",fail=True,**params)
    assert src.is_file() and not dest.exists()
    params["ticket"]=request("layout_prepare")["ticket"]
    assert request("layout_confirm",**params)["count"]==1
    assert dest.read_text()=="updated" and not src.exists()
    other=src.with_name("another.csv")
    other.write_text("data")
    plan=request("layout_prepare")
    row=next(i for i in plan["issues"] if i["path"].endswith("another.csv"))
    assert row["selectable"]
    assert request("layout_confirm",ticket=plan["ticket"],action="apply",confirm="apply",arguments=[row["id"]])["count"]==1
    plan=request("layout_prepare")
    assert request("layout_confirm",ticket=plan["ticket"],action="undo",confirm="undo",experiment="study")["count"]==1
    assert other.read_text()=="data" and dest.read_text()=="updated"
    plan=request("layout_prepare")
    assert request("layout_confirm",ticket=plan["ticket"],action="undo",confirm="undo",experiment="study")["count"]==1
    assert src.read_text()=="updated" and not dest.exists()
    print("PASS rename, isolated review, stale move rejection and server-side undo")
