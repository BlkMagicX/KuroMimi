"""Only run inside the runtime.py fixture. No real model, account or network."""
import json
import sqlite3


def verify(plan, home, workspace, send, area):
    root = home.parent
    launcher = root / "codex"
    assert workspace == root / "project" and launcher.is_file()
    original = launcher.read_bytes()
    log = root / "approved-analysis"
    mock = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
assert args[0] == "exec" and "--ephemeral" in args
assert args[args.index("--sandbox")+1] == "read-only"
for key in ("apps", "plugins", "shell_tool", "unified_exec", "multi_agent"):
    assert args[args.index(key)-1] == "--disable"
assert "mcp_servers={}" in args and 'web_search="disabled"' in args
assert "CODEX_THREAD_ID" not in os.environ and "ANTIGRAVITY_CONVERSATION_ID" not in os.environ
material = json.loads(sys.stdin.read().split("\\n",1)[1])
assert set(material) == {"question", "sources", "excerpt"}
with (Path(os.environ["HOME"]) / "approved-analysis").open("a") as log:
    print(json.dumps(material), file=log)
Path(args[args.index("--output-last-message")+1]).write_text('{"content":"quoted sample"}')
'''
    try:
        launcher.write_text(mock)
        common = dict(task="explore assumption", analysisKind="verification")
        plan("delegate_analysis", **common, fail=True)
        plan("delegate_analysis", **common, approvedSources=False, fail=True)
        approved = dict(common, approvedSources=True)
        for blocked in ("/tmp/paper", "outputs/a/raw/notes", ".explore/4/mainline.md",
                        "outputs/study/quote.md", "../outside", ".explore/3/absent.md"):
            plan("delegate_analysis", **approved, evidence=[blocked], fail=True)
        plan("delegate_analysis", **approved, content="x"*156000, fail=True)
        assert not log.exists()
        doc = ".explore/3/mainline.md"
        excerpt = "Numbered literature excerpt"
        for kind in ("verification", "derivation", "literature"):
            args = dict(approved, analysisKind=kind, content=excerpt, evidence=[doc, doc])
            result = plan("delegate_analysis", **args)
            assert result["quotedAnalysis"] == "quoted sample"
            assert result["edition"] == 3 and result["analysisKind"] == kind
            assert len(result["sources"]) == 1 and result["sources"][0]["path"] == doc
            assert "text" not in result["sources"][0] and not result["sources"][0]["partial"]
        calls = [json.loads(line) for line in log.read_text().splitlines()]
        assert len(calls) == 3
        for call in calls:
            assert call["excerpt"] == excerpt and call["question"] == common["task"]
            assert len(call["sources"]) == 1
            assert call["sources"][0]["text"] == (workspace / doc).read_text()
        with sqlite3.connect(home / "conversations/chats.sqlite3") as db:
            tid = db.execute("SELECT thread FROM codex_chats WHERE experiment='@mainline-1' AND state='ready'").fetchone()[0]
        db.close()
        historical = dict(**area, operation="delegate_analysis", **approved)
        send(tid, "theory_manage", dict(historical, evidence=[doc]), True)
        result = send(tid, "theory_manage", dict(historical, evidence=[".explore/1/mainline.md"]), False)
        assert result["edition"] == 1 and len(log.read_text().splitlines()) == 4
        print("PASS delegated analysis selection, edition ceiling, quota guard and isolated worker")
    finally:
        launcher.write_bytes(original)
