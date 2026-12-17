"""Workspace-scoped panel preferences and user-confirmed rename transactions."""
from contextlib import closing, contextmanager, nullcontext
import json
import os
from pathlib import Path
import re
import sys
import tempfile

from . import chats, sync, server as conn
from .chat_actions import _retitle, rename_chat


def pins(server, workspace):
    with closing(chats.database()) as db:
        rows = []
        for table in ("shared.experiment_pins", "panel_pins"):
            rows.extend(db.execute(f"SELECT kind,target FROM {table} WHERE server=? AND workspace=? ORDER BY rowid DESC",
                                   (server, workspace)))
    return {kind:[r["target"] for r in rows if r["kind"] == kind] for kind in ("experiment","chat")}


def pin(args):
    keys = args["server"], args["workspace"]
    kind = "chat" if "binding" in args else "experiment"
    target = args.get("binding", args["experiment"])
    if args["action"] not in ("pin", "unpin"):
        raise ValueError("无效的置顶操作。")
    with closing(chats.database()) as db, db:
        if kind == "chat" and not db.execute(
            "SELECT 1 FROM chats WHERE server=? AND workspace=? AND experiment=? AND binding=? AND state!='deleted'",
            (*keys,args["experiment"],target)).fetchone():
            raise ValueError("对话已变化，请刷新。")
        values = (*keys,kind,target)
        table = "panel_pins" if kind == "chat" else "shared.experiment_pins"
        if args["action"] == "pin":
            db.execute(f"INSERT OR IGNORE INTO {table} VALUES(?,?,?,?)",values)
        else:
            db.execute(f"DELETE FROM {table} WHERE server=? AND workspace=? AND kind=? AND target=?",values)
    return pins(*keys)


def _write(path, text):
    with tempfile.NamedTemporaryFile("w",encoding="utf-8",dir=path.parent,delete=False) as f:
        f.write(text)
    os.replace(f.name,path)


@contextmanager
def rollback():
    undo = []
    try:
        yield undo
    except Exception as original:
        failed = False
        for fn, args in reversed(undo):
            try:
                fn(*args)
            except Exception:
                failed = True
        if failed:
            raise ValueError("未能完整回退，请核对目录与对话名称。") from original
        raise




def validate_target(name):
    chats.title(name,"check")
    if "." in name or name.startswith("__"):
        raise ValueError("请使用中英文、数字、空格、下划线或短横线。")
    if sys.platform=="win32":
        sync.windows.validate_part(name)


def rename_experiment(scope, commit):
    server,ws,key,old,new=(scope[k] for k in ("server","workspace","id","experiment","target"))
    validate_target(new)
    if sys.platform=="win32":
        sync.windows.validate_part(old)
    root=conn.ROOT
    with closing(chats.database()) as db, sync.transfer_lock(root):
        db.execute("BEGIN IMMEDIATE")
        source,identity=sync.check_identity(root,server,ws,key)
        base=sync.workspace_dir(root,server,key)/"outputs"
        original,renamed=base/old,base/new
        if (original.resolve()!=original or renamed.resolve()!=renamed or renamed.exists()
                or original.is_mount() or original.exists() and (not original.is_dir() or not source.exists())):
            raise ValueError("本地目录冲突或归属不明，已停止重命名。")
        if db.execute("SELECT 1 FROM chats WHERE server=? AND workspace=? AND experiment=? AND state!='deleted'",
                      (server,ws,new)).fetchone():
            raise ValueError("新名称已有对话绑定，请换一个名称。")
        rows=db.execute("SELECT * FROM chats WHERE server=? AND workspace=? AND experiment=? AND state!='deleted'",
                        (server,ws,old)).fetchall()
        excluded=sync.exclusions(root,server,ws,key)
        names=[new if sync.local_name(n)==sync.local_name(old) else n for n in excluded]
        cache=source.with_suffix(".files.json")
        if cache.is_symlink():
            raise ValueError("同步索引不能使用链接。")
        need_rpc = bool(rows)
        if hasattr(chats, "service_available"):
            need_rpc = any(row["thread"] for row in rows) and chats.service_available()
        with (chats.client(root) if need_rpc else nullcontext()) as rpc, rollback() as undo:
            for row in rows:
                version=row["version"]
                note=version[5:] if version.startswith("note:") else "v"+version
                _retitle(db,rpc,row,new,note,undo)
            if original.exists():
                original.rename(renamed)
                undo.append((renamed.rename,(original,)))
            if names!=excluded:
                path=source.with_suffix(".excluded.json")
                sync.save(path,dict(scope=identity,names=names))
                undo.append((sync.save,(path,dict(scope=identity,names=excluded))))
            if cache.exists():
                previous=json.loads(cache.read_text())
                updated={(new+k[len(old):] if k.startswith(old+"/") else k):v
                         for k,v in previous.items() if not k.startswith(new+"/")}
                sync.save(cache,updated)
                undo.append((sync.save,(cache,previous)))
            db.execute("""UPDATE OR REPLACE shared.experiment_pins SET target=? WHERE server=? AND workspace=?
                          AND kind='experiment' AND target=?""",(new,server,ws,old))
            result=commit()
            db.commit()
    return dict(result,excluded=names)
