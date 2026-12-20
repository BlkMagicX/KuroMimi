"""One live webview per module and desktop host, including independent MCP processes."""
from contextlib import closing, contextmanager
import os
import re
import sqlite3
import time

from . import server as conn

TTL = 16


def lease(action, token, *, shared=False, module="Explore"):
    if not isinstance(token, str) or not re.fullmatch("[a-f0-9]{32}", token):
        raise ValueError("Invalid panel identifier")
    if action not in ("claim", "renew", "take", "release", "check"):
        raise ValueError("Invalid panel operation")
    if module not in ("Explore", "Monitor", "Sync"):
        raise ValueError("Invalid panel module")
    client = conn.CLIENT if module == "Explore" else conn.CLIENT + "-" + module
    if shared:
        client = "pending-applications"
    path = conn.ROOT / "cache/panels.sqlite3"
    if path.is_symlink():
        raise ValueError("Linked panel state")
    with closing(sqlite3.connect(path, timeout=2)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS panels(client TEXT PRIMARY KEY, owner TEXT, seen REAL)")
        if action != "check":
            db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT owner,seen FROM panels WHERE client=?", (client,)).fetchone()
        # macOS Python 3.9 can have different monotonic epochs per process.
        # Use a shared epoch for persisted leases and expire on clock reversal.
        now = time.time()
        fresh = bool(row and 0 <= now - row[1] < TTL)
        mine = bool(row and row[0] == token)
        if action == "check":
            return fresh and mine
        if action == "release":
            db.execute("DELETE FROM panels WHERE client=? AND owner=?", (client, token))
            return False
        if action == "renew" and not mine:
            return False
        if action != "take" and fresh and not mine:
            return False
        db.execute("INSERT OR REPLACE INTO panels VALUES(?,?,?)", (client, token, now))
        return True


@contextmanager
def exclusive(name, args):
    """An in-flight SSH request survives handoff. OS locks expire on process exit."""
    kind = None
    if name == "monitor_frame":
        kind = "gpu" if args.get("component") == "gpu" else "terminal"
    elif name in ("panel_start", "chat_project", "audit_layout", "diagnose_server"):
        kind = name
    elif name in ("enable_sync", "sync_outputs"):
        kind = "sync"
    elif name == "team_panel" and args.get("action") in ("apply", "status", "develop"):
        kind = "join"
    if not kind:
        yield True
        return
    scope = "shared" if kind in ("sync", "join") else conn.CLIENT
    with try_lock(conn.ROOT / "cache" / ("active-" + scope + "-" + kind + ".lock")) as acquired:
        yield acquired


@contextmanager
def try_lock(path):
    if path.is_symlink():
        raise ValueError("Linked operation lock")
    with path.open("a+b") as f:
        try:
            if os.name == "nt":
                import msvcrt
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True
