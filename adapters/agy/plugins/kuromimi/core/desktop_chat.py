"""App-only rendezvous for the Antigravity global view, which cannot send messages."""
import os
import re
import sqlite3
import time
from contextlib import closing

from . import chats

# A request is a short-lived reference to a user-confirmed local binding.
# No prompts, addresses, credentials or arbitrary RPCs cross this interface.
CREATE = """CREATE TABLE IF NOT EXISTS desktop_requests (
    binding TEXT PRIMARY KEY, expires REAL NOT NULL, status TEXT NOT NULL)"""


def complete(result, timeout=4):
    binding = result["binding"]
    with closing(chats.database()) as db, db:
        db.execute(CREATE)
        db.execute("DELETE FROM desktop_requests WHERE expires<?", (time.time(),))
        db.execute("INSERT OR IGNORE INTO desktop_requests VALUES (?,?,'queued')",
                   (binding, time.time()+timeout))
    result.pop("initialContext", None)
    result.pop("contextText", None)
    deadline = time.monotonic()+timeout
    claimed = False
    with closing(sqlite3.connect(chats._db_path(), timeout=1)) as db:
        while True:
            row = db.execute("""SELECT thread,state,status FROM chats LEFT JOIN desktop_requests
                                USING(binding) WHERE binding=?""", (binding,)).fetchone()
            if not row or row[1] not in ("pending", "ready"):
                raise ValueError("对话绑定已变更，请刷新。")
            tid, _, status = row
            if tid:
                return dict(result, opened=True, serviceCreated=True, conversationId=tid)
            if status == "creating" and not claimed:
                claimed = True
                deadline = time.monotonic() + 16
            if status in ("failed", "offline") or time.monotonic() >= deadline:
                return dict(result, desktopStatus=status or "offline")
            time.sleep(0.10)


def _ensure(db, binding):
    row = db.execute("SELECT * FROM chats WHERE binding=?", (binding,)).fetchone()
    if not row or row["thread"] or row["state"] != "pending":
        return
    if not re.fullmatch("[0-9a-f]{32}", binding):
        raise ValueError("Invalid binding")
    key = row["version"]
    note = key[5:] if key.startswith("note:") else "v"+key
    scope = (row["server"], row["workspace"], row["experiment"], note)
    name = chats.title(row["experiment"], note)
    marker = chats.conn.CONVERSATIONS / binding / "AGENTS.md"
    expected = chats.instructions(scope, name, row["environment"], legacy=not key.startswith("note:"))
    if marker.resolve() != marker or marker.read_text(encoding="utf-8") != expected:
        raise ValueError("Invalid marker")
    if not db.execute("""SELECT 1 FROM chat_injections WHERE binding=? AND kind='init'
                         AND delivered=0 AND length(payload)>0""", (binding,)).fetchone():
        raise ValueError("Missing initial context")
    with chats.client() as rpc:
        # Recover a lost CreateConversation reply by exact binding tag, never by title.
        tag = "kuromimi-binding-" + binding
        found = rpc.call("ListConversations", dict(tags=[tag], includeArchived=True, pageSize=2))
        matches = found.get("conversations", [])
        if matches:
            if (len(matches) != 1 or found.get("nextPageToken")
                    or tag not in matches[0].get("metadata", {}).get("tags", [])
                    or matches[0].get("annotations", {}).get("archived")):
                raise ValueError("Unconfirmed conversation")
            conv = matches[0]
            if chats.conv_title(conv) != name:
                raise ValueError("Changed conversation title")
        else:
            kind = "kuromimi-theory" if chats.theory_key(row["experiment"]) else "kuromimi-experiment"
            conv = rpc.create_conversation(name, tags=["kuromimi", kind, tag],
                                           project_id=os.environ.get("ANTIGRAVITY_PROJECT_ID") or None)
        tid = conv.get("id")
        if not isinstance(tid, str) or not tid.strip():
            raise ValueError("Invalid conversation ID")
        db.execute("UPDATE chats SET thread=?,state='ready' WHERE binding=?", (tid,binding))


def process_next():
    path = chats._db_path()
    if not path.is_file() or path.is_symlink():
        return False
    try:
        with closing(sqlite3.connect(path, timeout=1)) as db:
            db.row_factory = sqlite3.Row
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name='desktop_requests'").fetchone():
                return False
            item = db.execute("""SELECT binding FROM desktop_requests
                                 WHERE status='queued' AND expires>=? LIMIT 1""",(time.time(),)).fetchone()
            if not item:
                return False
            binding = item[0]
            with db:
                changed = db.execute("""UPDATE desktop_requests SET status='creating',expires=?
                                        WHERE binding=? AND status='queued' AND expires>=?""",
                                     (time.time()+40,binding,time.time()))
                if not changed.rowcount:
                    return True
            # Serialize with open, rename and deletion. No prompt is submitted.
            with db:
                db.execute("BEGIN IMMEDIATE")
                try:
                    _ensure(db,binding)
                except chats.ConversationServiceUnavailable:
                    status = "offline"
                except (OSError, ValueError, sqlite3.IntegrityError):
                    status = "failed"
                else:
                    db.execute("DELETE FROM desktop_requests WHERE binding=?", (binding,))
                    return True
                db.execute("UPDATE desktop_requests SET status=?,expires=0 WHERE binding=?", (status,binding))
                return True
    except sqlite3.OperationalError:
        # A concurrent install or an active panel transaction can briefly lock the index.
        return True
