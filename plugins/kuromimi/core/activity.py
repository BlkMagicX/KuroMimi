"""Panel-only workspace badges. No conversation identifiers or text."""
import http.client
import json
import sqlite3
import threading
import time
from contextlib import closing

from . import publication, transport
from . import server as conn

_lock = threading.Lock()
_feed = None


class Feed:
    """Only the active panel consumes change hints through its existing heartbeat."""
    def __init__(self, client):
        self.client = client
        self.changed = False
        self.until = time.monotonic() + 16

    def listen(self):
        since = ""
        while _feed is self and time.monotonic() < self.until:
            try:
                for rev in self.client.changes(since, activity=True):
                    if _feed is not self or time.monotonic() >= self.until:
                        return
                    if rev and rev != since:
                        self.changed = True
                        since = rev
            except (ValueError, OSError, http.client.HTTPException):
                self.changed = True
                time.sleep(12)


def heartbeat(release=False):
    global _feed
    with _lock:
        if release:
            _feed = None
        if _feed is None:
            return False
        if time.monotonic() >= _feed.until:
            _feed = None
            return True
        _feed.until = time.monotonic() + 16
        changed, _feed.changed = _feed.changed, False
        return changed


def _exchange(client, visit=None):
    body = json.dumps(dict(visit=visit)) if visit else None
    with client.request("activity", body=body) as r:
        data = json.load(r)
    if (data["workspace"], data["id"]) != (client.workspace, client.key):
        raise ValueError("Workspace changed")
    return data


def _queue(client, visit):
    # A single pending visit per stable subject. Never retry under another identity.
    key = json.dumps([client.address, client.port, client.key, client.workspace, publication.identity()])
    path = conn.ROOT / "cache" / "participation.sqlite3"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.is_symlink():
        raise ValueError("Invalid cache")
    with closing(sqlite3.connect(path, timeout=2)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS pending(scope TEXT, subject TEXT, PRIMARY KEY(scope,subject))")
        if visit:
            db.execute("INSERT OR IGNORE INTO pending VALUES(?,?)",(key,visit))
        return key, [r[0] for r in db.execute("SELECT subject FROM pending WHERE scope=?", (key,))]


def handle(args):
    global _feed
    client = transport.endpoint(args["server"], args["workspace"])
    if not client:
        heartbeat(release=True)
        return {}
    visit = args.get("visit")
    if visit and len(visit) > 80:
        raise ValueError("Invalid subject")
    with _lock:
        if not _feed or _feed.client is not client or time.monotonic()>=_feed.until:
            _feed = Feed(client)
            threading.Thread(target=_feed.listen, daemon=True).start()
    key, pending = _queue(client, visit)
    data = None
    for subject in pending:
        try:
            data = _exchange(client, subject)
        except transport.StaleSubject:
            pass
        with closing(sqlite3.connect(conn.ROOT/"cache/participation.sqlite3")) as db, db:
            db.execute("DELETE FROM pending WHERE scope=? AND subject=?", (key,subject))
    return data or _exchange(client)
