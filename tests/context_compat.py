"""Exercise an old and a new offline Codex build against a disposable v1 store."""
from contextlib import closing
import json
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

old, new = (Path(p).resolve() / "plugins/kuromimi/kuromimi-mcp" for p in sys.argv[1:])
with tempfile.TemporaryDirectory() as tmp:
    env = dict(HOME=tmp, KUROMIMI_HOME=tmp, PATH=tmp)
    store = Path(tmp) / "conversations/chats.sqlite3"

    def init(binary):
        subprocess.run([binary, "--init-memory"], env=env, check=True, timeout=10)

    def listing(binary):
        request = dict(jsonrpc="2.0", id=1, method="tools/call",
                       params=dict(name="chat_list", arguments=dict(server="s", workspace="/w")))
        raw = subprocess.check_output([binary], input=json.dumps(request).encode(), env=env, timeout=10)
        data = json.loads(raw)["result"]["structuredContent"]["chats"]
        assert len(data) == 1 and data[0]["binding"] == "local"
        return data[0]["agents"]["codex"]

    init(old)
    with closing(sqlite3.connect(store)) as db, db:
        assert db.execute("PRAGMA user_version").fetchone() == (1,)
        assert not db.execute("SELECT 1 FROM sqlite_master WHERE name='context_event'").fetchone()
        db.execute("INSERT INTO codex_chats VALUES('s','/w','study','note:demo','local','native','env','ready')")
        db.execute("INSERT INTO reference VALUES('local','codex','old','f:outputs/study/a.md','1','manual','delivered')")
        db.execute("INSERT INTO chat_injections VALUES(NULL,'codex:local','citation','',1,0)")
    assert len(listing(old)["current"]) == 1
    init(new)
    init(new)
    assert listing(new)["current"][0]["events"] == []
    with closing(sqlite3.connect(store)) as db, db:
        db.execute("INSERT INTO reference VALUES('local','codex','next','f:outputs/study/b.md','2','manual','delivered')")
        db.execute("""INSERT INTO context_event(id,agent,turn,source,revision,origin,locator)
                      VALUES('local','codex','next','f:outputs/study/b.md','2','user','file')""")
        db.execute("INSERT INTO chat_injections VALUES(NULL,'codex:local','citation','',-1,0)")
    backup = Path(tmp) / "backup.db"
    with closing(sqlite3.connect(store)) as db, closing(sqlite3.connect(backup)) as copy:
        db.backup(copy)
    for restore in (False, True):
        if restore:
            with closing(sqlite3.connect(backup)) as copy, closing(sqlite3.connect(store)) as db:
                copy.backup(db)
        init(old)
        assert len(listing(old)["current"]) == 2
        init(new)
        view = listing(new)
        assert len(view["current"]) == 2 and view["latest"][0]["events"][0]["origin"] == "user"
        assert view["waiting"] == 0 and view["stale"] == 1
        with closing(sqlite3.connect(store)) as db:
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert db.execute("SELECT count(*) FROM context_event").fetchone() == (1,)
            assert db.execute("SELECT delivered FROM chat_injections ORDER BY id").fetchall() == [(1,), (-1,)]
    print("PASS v1 upgrade twice, legacy readback, snapshot restore, no duplicated receipts or requeued items")
