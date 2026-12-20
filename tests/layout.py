"""Exercise the exact SSH payload in an isolated workspace for unit-cohesive Spine & Leaf layout."""
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path
from unittest.mock import patch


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
            keyfile = base / "publication"
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(keyfile)], check=True)
            device = " ".join(keyfile.with_suffix(".pub").read_text().split()[:2])

            def signed(action, args):
                proof = dict(workspace=str(root), device=device, expires=int(time.time()) + 60)
                body = json.dumps(dict(proof, action=action, arguments=args), sort_keys=True).encode()
                proof["signature"] = subprocess.run(
                    ["ssh-keygen", "-Y", "sign", "-f", str(keyfile), "-n", "kuromimi-workspace"],
                    input=body,
                    capture_output=True,
                    check=True,
                ).stdout.decode()
                return remote_call(action, args, SYNC_EXTENSIONS, proof)

            signed("register_workspace", scope)

            def run(action, **extra):
                return signed("occam_" + action, dict(scope, **extra))

            def refused(call):
                try:
                    call()
                except (ValueError, OSError):
                    return
                raise AssertionError("Expected refusal")

            name = "trial"
            code = Path("experiments") / name
            code.mkdir(parents=True)
            out = Path("outputs") / name
            assert run("scan")["issues"] and not out.exists()
            refused(lambda: run("ensure", experiment="unknown"))
            run("ensure", experiment=name)
            # Unit-cohesive 1:1 mirror: outputs/trial/ is created without forcing fig/tab/report.
            assert out.is_dir() and set(out.iterdir()) == set()
            assert not run("scan")["issues"]
            # Readable figures, tables, conclusion and nested subexperiments coexist cleanly in outputs/trial/.
            (out / "conclusion.md").write_text("# Finding")
            (out / "overview.png").write_text("png")
            (out / "metrics.csv").write_text("a,b\n1,2\n")
            (out / "raw").mkdir()
            (out / "raw/trace.jsonl").write_text("{}")
            assert not run("scan")["issues"]

            # Signed nested deletion in a disposable project: cleans 2 roots (experiments/<exp>/... and outputs/<exp>/...).
            roots = [code, out]
            for folder in roots:
                for rel in ("study/deep", "study-extra", "right/study"):
                    (folder / rel).mkdir(parents=True, exist_ok=True)
                    (folder / rel / "payload.csv").write_text("data")
            (out / "study/raw").mkdir(parents=True)
            (out / "study/raw/dump.json").write_text("heavy")

            def prepare(target):
                return dict(scope, action="delete_stage", experiment=name, target=target)

            def confirm(args, rev):
                return signed("experiment_confirm", dict(args, revision=rev))

            def review(args):
                return signed("experiment_prepare", args)["revision"]

            op = prepare("study")
            for mod in ("fig","tab","report","raw"):
                (out / mod / "study").mkdir(parents=True,exist_ok=True)
            refused(lambda:review(prepare("right/study")))
            refused(lambda: review(dict(op, action="delete")))
            # Output-only subexperiment deletion:
            leaf = out / "output-only/stage"
            leaf.mkdir(parents=True)
            (leaf / "file.md").write_text("data")
            refused(lambda: review(prepare("output-only/stage/file.md")))
            refused(lambda: review(prepare("output-only/stage")))
            orphan = prepare("output-only")
            confirm(orphan, review(orphan))
            # Reject invalid or reserved 'raw' target paths:
            for target in ("", "/", "../left", "left/.", "left//study", "left/../right", "LEFT/study", "missing", "raw", "study/raw", "study/deep/payload.csv"):
                refused(lambda: review(prepare(target)))
            (code / "link").mkdir()
            (out / "link").symlink_to(out.resolve())
            refused(lambda: review(prepare("link")))
            (out / "link").unlink()
            (out / "study/link").symlink_to(root)
            refused(lambda: review(op))
            (out / "study/link").unlink()

            old = review(op)
            assert len(old) == 6
            (out / "study/deep/payload.csv").write_text("changed in place")
            refused(lambda: confirm(op, old))
            real_move = globals()["_move"]

            def failed_move(src, dst):
                if src == root / "outputs/trial/study":
                    raise OSError("simulated move failure")
                real_move(src, dst)

            with patch.dict(globals(), _move=failed_move):
                refused(lambda: confirm(op, review(op)))
            assert all((folder / "study/deep/payload.csv").is_file() for folder in roots)
            confirm(op, review(op))
            for mod in ("fig","tab","report","raw"):
                assert not (out/mod/"study").exists()
                if mod != "raw":
                    (out/mod).rmdir()
            for folder in roots:
                assert not (folder / "study").exists()
                assert (folder / "right/study/payload.csv").is_file() and (folder / "study-extra/payload.csv").is_file()
            for target in ("study-extra", "right"):
                args = prepare(target)
                confirm(args, review(args))
            (code / "only-code").mkdir()
            args = prepare("only-code")
            assert len(review(args)) == 1
            confirm(args, review(args))

            # Archive discards top-level and nested raw/ while preserving code and readable outputs; restore recreates empty raw/.
            (code / "train.py").write_text("print('ok')")
            (out / "sub").mkdir()
            (out / "sub/ablation.png").write_text("fig")
            (out / "sub/raw").mkdir()
            (out / "sub/raw/ckpt.bin").write_text("heavy")
            arch_op = dict(scope, experiment=name, action="archive")
            confirm(arch_op, review(arch_op))
            assert not code.exists() and not out.exists()
            assert (root / ".archive" / name / "outputs/overview.png").is_file()
            assert (root / ".archive" / name / "outputs/sub/ablation.png").is_file()
            assert not (root / ".archive" / name / "outputs/raw").exists()
            assert not (root / ".archive" / name / "outputs/sub/raw").exists()
            rest_op = dict(scope, experiment=name, action="restore")
            confirm(rest_op, review(rest_op))
            assert (code / "train.py").is_file() and (out / "overview.png").is_file() and (out / "sub/ablation.png").is_file()
            assert (out / "raw").is_dir() and not list((out / "raw").iterdir())
            assert not run("scan")["issues"]

            # Whole experiment deletion & rename leaf synchronization with .explore/index.json:
            (root / ".explore").mkdir(exist_ok=True)
            (root / ".explore/1").mkdir(exist_ok=True)
            (root / ".explore/1/mainline.md").write_text("# M1")
            (root / ".explore/index.json").write_text(
                json.dumps(
                    dict(
                        versions=[dict(version=1, date="2026-01-01", title="M1", baseline=False, attachments=[])],
                        revision="one",
                        devices=[device],
                        goal="Goal",
                        leaves={
                            "whole": dict(verdict="anomaly", hypothesis="H", evidence=["outputs/whole/stage/result.csv"]),
                        },
                    )
                )
            )
            whole = dict(scope, experiment="whole", action="delete")
            (Path("experiments/whole/stage")).mkdir(parents=True)
            (Path("outputs/whole/stage/raw")).mkdir(parents=True)
            (Path("outputs/whole/stage/result.csv")).write_text("data")
            ren = dict(scope, experiment="whole", action="rename", target="whole-renamed")
            confirm(ren, review(ren))
            idx_after_ren = json.loads((root / ".explore/index.json").read_text())
            assert "whole" not in idx_after_ren["leaves"]
            assert idx_after_ren["leaves"]["whole-renamed"]["evidence"] == ["outputs/whole-renamed/stage/result.csv"]
            whole_del = dict(scope, experiment="whole-renamed", action="delete")
            confirm(whole_del, review(whole_del))
            idx_after_del = json.loads((root / ".explore/index.json").read_text())
            assert "whole-renamed" not in idx_after_del["leaves"]
            assert not Path("experiments/whole-renamed").exists() and not Path("outputs/whole-renamed").exists()
            (root / ".explore/index.json").unlink()
            (root / ".explore/1/mainline.md").unlink()
            (root / ".explore/1").rmdir()
            (root / ".explore").rmdir()
            assert code.exists() and out.exists()
            print("PASS unit-cohesive 2-root nested delete, archive raw-strip & restore, rollback")

            # Occam routing: misplaced artifacts in experiments/trial/ move to outputs/trial/ (or raw/ for logs/metrics).
            (code / "summary.csv").write_text("metric,value")
            (code / "plot.pdf").write_text("sample")
            (code / "metrics.jsonl").write_text('{"loss": 0.1}\n')
            (code / "source.png").write_text("input")
            (code / "ref.pdf").write_text("used")
            (code / "entry.py").write_text("read('ref.pdf')")
            (out / "alias.pdf").symlink_to("overview.png")

            def proposed():
                return [i["move"] for i in run("scan")["issues"] if i.get("move")]

            def apply(items, undo=False):
                return run("apply", moves=items, undo=undo, experiment=name, revision="initial")

            current = proposed()
            assert {Path(i["source"]).name: i["target"] for i in current} == {
                "summary.csv": "outputs/trial/summary.csv",
                "plot.pdf": "outputs/trial/plot.pdf",
                "metrics.jsonl": "outputs/trial/raw/metrics.jsonl",
            }, current
            (out / "plot.pdf").write_text("keep")
            refused(lambda: apply(current))
            assert (out / "plot.pdf").read_text() == "keep" and (code / "summary.csv").exists()
            (out / "plot.pdf").unlink()
            (code / "summary.csv").write_text("new")
            refused(lambda: apply(current))
            current = proposed()
            forged = [dict(current[0], target="core/mainline.md")]
            refused(lambda: apply(forged))
            real = globals()["occam_move"]
            calls = []

            def failed(src, dst):
                calls.append(src)
                if len(calls) == 2:
                    raise OSError("simulated failure")
                real(src, dst)

            globals()["occam_move"] = failed
            refused(lambda: apply(current))
            globals()["occam_move"] = real
            assert (code / "plot.pdf").exists() and (code / "summary.csv").exists()
            assert not run("scan")["history"]
            assert apply(proposed())["count"] == 3
            assert (out / "plot.pdf").is_file() and (out / "summary.csv").is_file() and (out / "raw/metrics.jsonl").is_file()
            batch = run("scan")["history"][name]
            (code / "summary.csv").write_text("conflict")
            refused(lambda: apply(batch, True))
            (code / "summary.csv").unlink()
            assert apply(batch, True)["count"] == 3 and not run("scan")["history"]
            apply(proposed())
            (out / "summary.csv").write_text("changed")
            refused(lambda: apply(run("scan")["history"][name], True))
            assert (out / "plot.pdf").exists() and not (code / "plot.pdf").exists()
            (out / "alias.pdf").unlink()
            (root / ".archive" / name).mkdir(parents=True)
            refused(lambda: run("ensure", experiment=name))
            (root / ".archive" / name).rmdir()
            (root / ".explore/2").mkdir(parents=True)
            (root / ".explore/2/mainline.md").write_text("# Current")
            (root / ".explore/index.json").write_text(
                json.dumps(dict(versions=[dict(version=1, experiments=[name]), dict(version=2)], revision="two", devices=[1]))
            )
            refused(lambda: run("ensure", experiment=name))
            refused(lambda: review(op))
            print("PASS scan, preflight, ownership, references, collisions, rollback, undo and protected scopes")
        finally:
            os.chdir(before)


if __name__ == "__main__":
    package = Path(__file__).resolve().parents[1] / "plugins/kuromimi/core"
    for item in ("watch_outputs", "experiment", "monitor", "remote", "layout", "occam_remote", "lifecycle", "explore"):
        exec((package / (item + ".py")).read_text(encoding="utf-8").split("if __name__ ==")[0])
    verify()
