"""Exercise the exact SSH payload in an isolated Linux workspace."""
import json
import os
from pathlib import Path
import tempfile


def verify():
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp).resolve()
        root = base / "project"
        root.mkdir()
        before = Path.cwd()
        os.chdir(root)
        try:
            scope = dict(workspace=str(root), id="demo")
            globals()["REGISTRY"] = base / "workspaces.json"
            import subprocess
            keyfile=base/"publication"
            subprocess.run(["ssh-keygen","-q","-t","ed25519","-N","","-f",str(keyfile)],check=True)
            device=" ".join(keyfile.with_suffix(".pub").read_text().split()[:2])
            def signed(action,args):
                proof=dict(workspace=str(root),device=device,expires=int(time.time())+60)
                body=json.dumps(dict(proof,action=action,arguments=args),sort_keys=True).encode()
                proof["signature"]=subprocess.run(["ssh-keygen","-Y","sign","-f",str(keyfile),
                    "-n","kuromimi-workspace"],input=body,capture_output=True,check=True).stdout.decode()
                return remote_call(action,args,{},proof)
            signed("register_workspace",scope)
            def run(action, **extra):
                return signed("occam_"+action,dict(scope,**extra))
            def refused(call):
                try:
                    call()
                except (ValueError,OSError):
                    return
                raise AssertionError("Expected refusal")
            name = "trial"
            code = Path("experiments") / name
            code.mkdir(parents=True)
            out = Path("outputs") / name
            assert run("scan")["issues"] and not out.exists()
            refused(lambda:run("ensure", experiment="unknown"))
            run("ensure",experiment=name)
            assert set(p.name for p in out.iterdir())=={"fig","raw","tab","report"}
            assert not run("scan")["issues"]
            (out/"summary.csv").write_text("metric,value")
            (out/"plot.pdf").write_text("sample")
            (out/"source.png").write_text("input")
            (out/"ref.pdf").write_text("used")
            (code/"entry.py").write_text("read('ref.pdf')")
            (out/"alias.pdf").symlink_to("plot.pdf")
            def proposed():
                return [i["move"] for i in run("scan")["issues"] if i.get("move")]
            def apply(items, undo=False):
                return run("apply", moves=items, undo=undo, experiment=name, revision="initial")
            current=proposed()
            assert {Path(i["source"]).name for i in current}=={"summary.csv","plot.pdf"},current
            (out/"fig/plot.pdf").write_text("keep")
            refused(lambda:apply(current))
            assert (out/"fig/plot.pdf").read_text()=="keep" and (out/"summary.csv").exists()
            (out/"fig/plot.pdf").unlink()
            (out/"summary.csv").write_text("new")
            refused(lambda:apply(current))
            current=proposed()
            forged=[dict(current[0],target="core/mainline.md")]
            refused(lambda:apply(forged))
            real=globals()["occam_move"]
            calls=[]
            def failed(src,dst):
                calls.append(src)
                if len(calls)==2:
                    raise OSError("simulated failure")
                real(src,dst)
            globals()["occam_move"]=failed
            refused(lambda:apply(current))
            globals()["occam_move"]=real
            assert len(calls)==3 and (out/"plot.pdf").exists() and (out/"summary.csv").exists()
            assert not run("scan")["history"]
            assert apply(proposed())["count"]==2
            batch=run("scan")["history"][name]
            (out/"summary.csv").write_text("conflict")
            refused(lambda:apply(batch,True))
            (out/"summary.csv").unlink()
            assert apply(batch,True)["count"]==2 and not run("scan")["history"]
            apply(proposed())
            (out/"tab/summary.csv").write_text("changed")
            refused(lambda:apply(run("scan")["history"][name],True))
            assert (out/"fig/plot.pdf").exists() and not (out/"plot.pdf").exists()
            (root/".archive"/name).mkdir(parents=True)
            refused(lambda:run("ensure",experiment=name))
            (root/".archive"/name).rmdir()
            (root/".explore/2").mkdir(parents=True)
            (root/".explore/2/mainline.md").write_text("# Current")
            (root/".explore/index.json").write_text(json.dumps(dict(versions=[dict(version=1,experiments=[name]),dict(version=2)],revision="two",devices=[1])))
            refused(lambda:run("ensure",experiment=name))
            print("PASS scan, preflight, ownership, references, collisions, rollback, undo and protected scopes")
        finally:
            os.chdir(before)


if __name__=="__main__":
    package = Path(__file__).resolve().parents[1]/"plugins/kuromimi/core"
    for item in ("watch_outputs","experiment","monitor","remote","layout","occam_remote","lifecycle"):
        exec((package/(item+".py")).read_text(encoding="utf-8").split("if __name__ ==")[0])
    verify()
