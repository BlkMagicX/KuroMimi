"""Exercise panel-to-agent publication with a local SSH double and temporary roots."""
import base64
import json
import os
from pathlib import Path
import subprocess
import tempfile


def run(root):
    source = Path(__file__).resolve().parents[1]
    workspace = root / "project"
    home = root / "desktop"
    for directory in (workspace, home / "config", home / "private"):
        directory.mkdir(parents=True)
    (home / "config/servers.json").write_text(json.dumps({"local": {"transport": "linux"}}))
    (home / "private/ssh_config").touch()
    ssh = root / "ssh"
    ssh.write_text("""#!/bin/sh
cd "$PROJECT" || exit 1
for arg do command=$arg; done
mode=--read
case "$command" in *--once) mode=--once;; esac
echo ready
exec "$HELPER" "$mode"
""")
    ssh.chmod(0o700)
    env = dict(os.environ, HOME=str(root), KUROMIMI_HOME=str(home), PROJECT=str(workspace),
               HELPER=str(source / "backend/agent/target/debug/kuromimi-agent"),
               PATH=str(root) + os.pathsep + os.environ["PATH"])
    proc = subprocess.Popen([source / "backend/target/debug/kuromimi-mcp", "--plugin-dir",
                             source / "plugins/kuromimi"], env=env, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, text=True)

    def rpc(method, fail=False, **params):
        print(json.dumps(dict(jsonrpc="2.0", id=1, method=method, params=params)),
              file=proc.stdin, flush=True)
        result = json.loads(proc.stdout.readline())
        assert "result" in result and bool(result["result"].get("isError")) == fail, str(result)[:500]
        return result["result"].get("structuredContent")

    def call(name, fail=False, **args):
        return rpc("tools/call", fail=fail, name=name,
                   arguments=dict(server="local", workspace=str(workspace), id="demo", **args))

    def send(data):
        token = ""
        chunk = 768 << 10
        for offset in range(0, len(data), chunk):
            part = data[offset:offset+chunk]
            payload = dict(upload=token, size=len(data), offset=offset,
                           data=base64.b64encode(part).decode())
            receipt = call("explore_prepare", action="upload", content=json.dumps(payload))
            assert receipt["offset"] == offset + len(part)
            token = receipt["upload"]
        return {"upload": token}

    try:
        rpc("initialize")
        call("register_workspace")
        text = b"# Title\n" + b"x" * (25 << 20) + "中文".encode()
        binary = bytes(range(256)) * 4207
        payload = dict(version=1, scope=[[], []], revision="initial",
                       files={"mainline.md": send(text), "a.bin": send(binary), "baseline.md": "dGVzdA=="})
        receipt = call("explore_prepare", action="publish", content=json.dumps(payload))
        assert not (workspace / ".explore/1").exists()
        call("explore_confirm", **receipt)
        assert (workspace / ".explore/1/mainline.md").read_bytes() == text
        assert (workspace / ".explore/1/attachments/a.bin").read_bytes() == binary
        assert (workspace / ".explore/1/baseline.md").read_bytes() == b"test"
        first = call("explore_read", version="1", path="attachments/a.bin", offset=0)
        second = call("explore_read", version="1", path="attachments/a.bin", offset=768 << 10,
                      sourceStamp=first["sourceStamp"])
        assert base64.b64decode(first["data"] + second["data"]) == binary
        revision = call("explore_state")["revision"]
        payload = dict(version=2, scope=[[], []], revision=revision, files={"evolution.md": "ZTIK"})
        receipt = call("explore_prepare", action="publish", content=json.dumps(payload))
        call("explore_confirm", **receipt)
        assert (workspace / ".explore/2/mainline.md").read_bytes() == text
        previous = workspace / ".explore/1/attachments/a.bin"
        folder = workspace / ".explore/2/attachments"
        assert (folder/"a.bin").read_bytes() == binary and not previous.samefile(folder/"a.bin")
        def review(change, source="", target="", files=None, version=2, fail=False):
            data = dict(version=version, revision=call("explore_state")["revision"],
                        change=change, source=source, target=target, files=files or {})
            return call("explore_prepare", action="attachments", content=json.dumps(data), fail=fail)
        def commit(*args, **kwargs):
            receipt = review(*args, **kwargs)
            assert not call("explore_confirm", **receipt).get("contextWarning")
        review("delete", "a.bin", version=1, fail=True)
        review("add", files={"A.bin": "YQ=="}, fail=True)
        review("rename", "a.bin", "../bad", fail=True)
        review("rename", "a.bin", "Mainline.md", fail=True)
        commit("add", files={"b.md": "Yg==", "c.bin": send(binary)})
        assert (folder/"c.bin").read_bytes() == binary
        first_stamp = call("explore_state")["versions"][1]["attachmentRevision"]
        review("rename","a.bin","b.md",fail=True)
        commit("replace", "a.bin", files={"a.bin":send(binary[::-1])})
        assert (folder/"a.bin").read_bytes() == binary[::-1] and previous.read_bytes() == binary
        assert call("explore_state")["versions"][1]["attachmentRevision"] != first_stamp
        commit("rename", "b.md", "note.md")
        assert (folder/"note.md").read_bytes() == b"b" and not (folder/"b.md").exists()
        stale = review("delete", "note.md")
        (folder/"note.md").write_text("external")
        call("explore_confirm", fail=True, **stale)
        assert (folder/"note.md").read_text() == "external"
        (folder/"z.bin").symlink_to(previous)
        call("explore_confirm", fail=True, **review("add", files={"d.md": "Yg==", "z.bin":"Yw=="}))
        assert not (folder/"d.md").exists() and previous.read_bytes() == binary
        (folder/"z.bin").unlink()
        commit("delete", "note.md")
        assert not (folder/"note.md").exists()
        print("PASS signed attachment edits, historical isolation, conflict, rollback and stale file checks")
        # Changes outside the selected document must not invalidate a review.
        revision = call("explore_state")["revision"]
        revised = text + b"\nFinal"
        payload = dict(version=2, revision=revision, files={"mainline.md": send(revised)})
        receipt = call("explore_prepare", action="revise", content=json.dumps(payload))
        call("explore_goal_save", goal="independent")
        call("explore_confirm", **receipt)
        assert (workspace / ".explore/2/mainline.md").read_bytes() == revised
        call("explore_confirm", fail=True, **receipt)
        # A concurrent edit of the actual target is detected even without an index change.
        revision = call("explore_state")["revision"]
        payload = dict(version=2, revision=revision, files={"baseline.md": "bmV3"})
        receipt = call("explore_prepare", action="revise", content=json.dumps(payload))
        target = workspace / ".explore/2/baseline.md"
        target.write_text("external edit")
        call("explore_confirm", fail=True, **receipt)
        assert target.read_text() == "external edit"
        # Cancellation disposes staged temporary files and the single-use ticket.
        receipt = call("explore_prepare", action="revise", content=json.dumps(payload))
        call("explore_prepare", action="cancel", content=receipt["ticket"])
        call("explore_confirm", fail=True, **receipt)
        # Fresh experiments may not be folded into the approved freeze implicitly.
        payload = dict(version=3, revision=revision, scope=[[], []], files={})
        receipt = call("explore_prepare", action="publish", content=json.dumps(payload))
        (workspace / "experiments/new").mkdir(parents=True)
        call("explore_confirm", fail=True, **receipt)
        assert not (workspace / ".explore/3").exists()
        (workspace/"experiments/new").rmdir()
        payload.update(revision=call("explore_state")["revision"], inheritAttachments=["a.bin"])
        receipt = call("explore_prepare", action="publish", content=json.dumps(payload))
        call("explore_confirm", **receipt)
        assert call("explore_state")["versions"][2]["attachments"] == ["a.bin"]
        assert not (workspace/".explore/3/attachments/c.bin").exists() and (folder/"c.bin").is_file()
        print("PASS selective inheritance")
    finally:
        proc.stdin.close()
        proc.wait(timeout=8)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        run(Path(temp).resolve())
    print("PASS chunk upload, signed publish, binary attachment, ranged read and inheritance")
