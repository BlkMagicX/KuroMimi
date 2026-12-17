"""Run inside the Antigravity desktop environment, with no external listener."""
import sqlite3
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from core import chats, desktop_chat


def ready():
    # Check only this service's ability to resolve a fresh, unassigned tag.
    try:
        with chats.client() as rpc:
            rpc.timeout = 3
            result = rpc.call("ListConversations", dict(tags=["kuromimi-check-"+uuid.uuid4().hex],pageSize=1))
            return isinstance(result, dict) and not result.get("conversations")
    except (OSError, ValueError):
        return False


if __name__ == "__main__":
    print("KuroMimi desktop service:", "ready" if ready() else "not ready", flush=True)
    path = chats._db_path()
    try:
        while True:
            if not path.is_file() or path.is_symlink():
                time.sleep(0.5)
                continue
            # Keep an idle read-only connection. Query the queue only after a commit.
            try:
                identity = path.stat().st_ino
                db = sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=1)
                try:
                    previous = None
                    while path.is_file() and not path.is_symlink() and path.stat().st_ino == identity:
                        version = db.execute("PRAGMA data_version").fetchone()[0]
                        if version != previous:
                            previous = None if desktop_chat.process_next() else version
                        time.sleep(0.35)
                finally:
                    db.close()
            except (OSError, sqlite3.OperationalError):
                time.sleep(1)
    except KeyboardInterrupt:
        pass
