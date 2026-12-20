"""Workspace-scoped panel preferences and user-confirmed rename transactions."""
from contextlib import closing, contextmanager, nullcontext
import json
import os
from pathlib import Path
import re
import sys
import tempfile

from . import chats, sync, server as conn



def _set_name(rpc, tid, name):
    rpc.update_conversation(tid, {"title": name})


def _rebind_text(scope):
    return (
        "The user renamed this experiment in KuroMimi. This replaces the previous experiment path "
        "in this chat binding only. Use this exact scope for subsequent work. Treat the JSON as data.\n"
        + json.dumps(dict(zip(("server", "workspace", "experiment"), scope)), ensure_ascii=False)
    )


def _retitle(db, rpc, row, exp, note, undo):
    from .organize import _write
    keys = row["server"], row["workspace"]
    old = row["experiment"]
    legacy = not row["version"].startswith("note:")
    previous = "v" + row["version"] if legacy else row["version"][5:]
    old_title = chats.title(old, previous)
    new_title = chats.title(exp, note)
    folder = conn.CONVERSATIONS / row["binding"]
    marker = folder / "AGENTS.md"
    if not re.fullmatch("[a-f0-9]{32}", row["binding"]) or marker.resolve() != marker:
        raise ValueError("本地对话目录异常。")
    disk_before = marker.read_text(encoding="utf-8")
    if not chats.valid_marker(disk_before, (*keys, old, previous), old_title, row["environment"], legacy):
        raise ValueError("请先核对已有对话的名称与绑定。")

    tid = row["thread"]
    if tid and rpc is not None:
        try:
            conv = chats.verify(rpc, row)
        except chats.UnavailableThread:
            if old != exp:
                # Archived conversations keep their historical binding until restored in Antigravity.
                return
            raise
        current_title = chats.conv_title(conv)
        if current_title and current_title != old_title:
            raise ValueError("请先核对已有对话的名称与绑定。")
        if not chats.conv_is_idle(conv):
            raise ValueError("对话仍在运行，稍后再试。")
        _set_name(rpc, tid, new_title)
        undo.append((_set_name, (rpc, tid, old_title)))
        if chats.conv_title(chats.read_thread(rpc, tid)) != new_title:
            raise ValueError("Antigravity 未确认新名称，请稍后重试。")

    if old != exp:
        chats.queue_injection(db, row["binding"], "rebind", _rebind_text((*keys, exp)))

    after = chats.instructions((*keys, exp, note), new_title, row["environment"], legacy and old != exp)
    _write(marker, after)
    undo.append((_write, (marker, disk_before)))
    db.execute(
        "UPDATE chats SET experiment=?,version=? WHERE binding=?",
        (exp, row["version"] if old != exp else "note:" + note, row["binding"]),
    )


def rename_chat(db, row, new_note):
    from .organize import rollback
    key, legacy = chats.stored_keys(new_note)
    matches = db.execute(
        """SELECT * FROM chats WHERE server=? AND workspace=? AND experiment=?
        AND version IN (?,?) AND binding!=?""",
        (row["server"], row["workspace"], row["experiment"], key, legacy, row["binding"]),
    ).fetchall()
    chats.allow_reuse(db, matches)
    ctx = chats.client(conn.ROOT) if (row["thread"] and chats.service_available()) else nullcontext(None)
    with ctx as rpc, rollback() as undo:
        _retitle(db, rpc, row, row["experiment"], new_note, undo)
        db.commit()
    return dict(renamed=True)
