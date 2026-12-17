"""Verify shared workspace state and isolated chat state using two real packages."""
from contextlib import closing
from pathlib import Path
import os
import subprocess
import sys
import tempfile


def worker(package, mode):
    sys.path.insert(0, str(Path(package).resolve() / "plugins/kuromimi"))
    from core import server, chats, api, reader, sync, organize, occam, monitor
    root = server.ROOT
    pin = dict(server="example", workspace="/demo", experiment="trial")
    area = ("example", "/demo")
    assert not monitor.pane_busy(dict(pane_dead="0", pane_current_command="bash"))
    assert monitor.pane_busy(dict(pane_dead="0", pane_current_command="python3"))
    assert not monitor.pane_busy(dict(pane_dead="1", pane_current_command="python3"))
    if mode == "write":
        server.SERVER = "example"
        api.save_environment("/demo", "study")
        organize.pin(dict(pin, action="pin"))
        with closing(chats.database()) as db, db:
            db.execute("INSERT INTO chats VALUES (?,?,?,?,?,?,?,?)",
                       (*area, "trial", "note:demo", "local", None, "study", "ready"))
        organize.pin(dict(pin, action="pin", binding="local"))
        with closing(occam.database()) as db, db:
            db.execute("INSERT INTO proposals VALUES ('item','ready','client',0)")
        reader.stage("example.csv", b"sample,number")
        dest = sync.workspace_dir(root, "example", "demo")
        dest.mkdir(parents=True)
        (dest/"result").write_text("sample")
        with sync.transfer_lock(root):
            with sync.recording(root, *area, False):
                assert not sync.transferring(root, *area)
            with sync.recording(root, *area):
                run(sys.argv[3], "read")
        assert not sync.transferring(root, *area)
        assert organize.pins(*area) == dict(experiment=[], chat=["local"])
    else:
        assert sync.transferring(root, *area)
        assert not sync.transferring(root, "example", "/other")
        assert organize.pins(*area) == dict(experiment=["trial"], chat=[])
        assert organize.pins("example", "/other") == dict(experiment=[], chat=[])
        assert not chats.listing(*area)
        assert "study" in (root/"config/environments.json").read_text()
        assert (sync.workspace_dir(root, "example", "demo")/"result").read_text() == "sample"
        previous = next((root/"cache/previews").glob("*/example.csv"))
        assert reader.stage("example.csv", b"sample,number")["path"] == str(previous)
        assert reader.stage("example.csv", b"changed")["path"] != str(previous)
        with closing(occam.database()) as db:
            assert db.execute("SELECT state FROM proposals WHERE item='item'").fetchone()[0] == "ready"
        organize.pin(dict(pin, action="unpin"))


def run(package, *args):
    subprocess.run([sys.executable, "-B", __file__, package, *args], check=True, timeout=15)


if __name__ == "__main__":
    if sys.argv[2] in ("write", "read"):
        worker(*sys.argv[1:3])
    else:
        for first, second in (sys.argv[1:], sys.argv[1:][::-1]):
            with tempfile.TemporaryDirectory() as tmp:
                os.environ["KUROMIMI_HOME"] = tmp
                run(first, "write", second)
        print("PASS bidirectional sharing, transfer isolation, task status and private chat pins")
