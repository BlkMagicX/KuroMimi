#!/usr/bin/env python3
"""KuroMimi local MCP stdio adapter. Requests run in independent CLI processes."""

import os, re
import sys

sys.dont_write_bytecode = True
import base64
import gzip
from functools import lru_cache
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from pathlib import Path
from copy import deepcopy

from core import api, chats, reader, organize, publication, sync
from core.api import TOOLS
from core import occam, updates, panels
AGY = occam.AGY
if AGY:
    from core import clipboard
for op,(fields,optional) in occam.OPS.items():
    api.tool(op,"Review the pinned Occam plan in the panel.", "server workspace id "+fields,
             optional, op in ("layout_ignore","layout_confirm"), op=="layout_confirm")
import secrets
import time

# Panel operations are not registered in the CLI or made available to agents.
api.tool("panel_transfer","Read the local file transfer indicator.", "server workspace")
CHAT = {"panel_transfer", "panel_start", "panel_pin", "chat_prepare", "chat_confirm", "chat_open", "chat_project", "chat_list", "chat_cite"}
api.tool("panel_pin", "Pin or unpin one panel row on this device.", "server workspace experiment action", "binding", True)
api.tool("panel_start", "Load one consistent workspace and experiment snapshot.", "server workspace")
api.tool("chat_project", "Initialize the registered workspace's local Codex project.", "server workspace", write=True)
api.tool("chat_list", "Refresh visible chats from the local Codex client.", "server workspace")
FIELDS = "server workspace experiment note"
api.tool("chat_prepare", "Prepare one user-selected experiment chat action.", FIELDS+" action", "environment binding target hypothesis")
api.tool("chat_confirm", "Confirm the exact dialog previously displayed.", FIELDS+" ticket confirm", "surface" if AGY else "", True, True)
api.tool("chat_open", "Open an existing KuroMimi chat by its local binding.", FIELDS+" binding", "surface" if AGY else "", True)
api.tool("chat_cite", "Attach one selected result to a read-only theory thread.", FIELDS+" binding path", "images", True)
if AGY:
    CHAT.add("chat_bind")
    api.tool("chat_bind","Bind a user-created Antigravity chat.","binding conversationId","",True)
    api.tool("app_copy_clipboard","Copy panel text.","text","",True)
tickets = {}
LIFECYCLE = {"archive_list", "experiment_prepare", "experiment_confirm"}
AREA = "server workspace id"
api.tool("archive_list", "List archived experiments in one registered workspace.", AREA)
api.tool("experiment_prepare", "Check a panel-selected experiment before showing confirmation.", AREA+" experiment action", "target")
api.tool("experiment_confirm", "Apply one confirmed operation on server files.", AREA+" experiment action ticket confirm", "target", True, True)
operations = {}
EXPLORE = set(publication.OPS)
for op,(fields,optional) in publication.OPS.items():
    api.tool(op,"Manage the linear research history from the KuroMimi panel.", AREA+" "+fields, optional,
             op in ("explore_device","explore_prepare","explore_confirm","explore_leaf_save","explore_goal_save","explore_summarize"))
READER = {"published_files", "published_read", "native_preview", "conclusion_read", "conclusion_save"}
api.tool("conclusion_read", "Read the selected experiment's Markdown conclusion.", AREA+" experiment", "version")
api.tool("conclusion_save", "Save a user-entered experiment conclusion.", AREA+" experiment revision content", "", True)
api.tool("native_preview", "Prepare one selected file for Codex's native viewer.", AREA+" path",
         "experiment listing version content action", True)
api.tool("published_files", "List all experiments in one edition and index only the selected experiment.", AREA, "experiment version")
api.tool("published_read", "Read a selected published result without syncing.", AREA+" experiment listing path", "start")


def experiment_action(name, args):
    api.validate(name, args)
    chats.conn.select_server(args["server"], args["workspace"])
    profile = chats.conn.PROFILE
    if name == "archive_list":
        return api.remote(name, args)
    for key, item in list(operations.items()):
        if item[0] <= time.monotonic():
            del operations[key]
    if name == "experiment_prepare":
        if args["action"]=="rename":
            organize.validate_target(args.get("target",""))
        revision = api.remote(name, args)["revision"]
        token = secrets.token_urlsafe(24)
        deleting = args["action"] in ("delete", "delete_stage")
        local = sync.deletion_preview(chats.conn.ROOT, args) if deleting else None
        operations[token] = (time.monotonic()+120, dict(args), profile, revision, local)
        if deleting:
            return dict(ticket=token, paths=[row[0] for row in revision])
        return dict(ticket=token)
    scope = dict(args)
    token, confirm = scope.pop("ticket"), scope.pop("confirm")
    record = operations.pop(token, None)
    expected = scope["experiment"]
    if scope["action"] == "delete_stage":
        expected += "/" + scope.get("target","")
    if (not record or record[0] <= time.monotonic() or record[1] != scope
            or record[2] != profile or confirm != expected):
        raise ValueError("确认已过期或不匹配，请重新操作。")
    def apply():
        return api.remote(name, dict(scope, revision=record[3]))
    if scope["action"] in ("delete", "delete_stage"):
        return sync.delete_with_mirror(chats.conn.ROOT, scope, record[4], apply)
    if scope["action"]=="rename":
        return organize.rename_experiment(scope,apply)
    return apply()



# A one-shot handoff between two panel calls. Used only to open a local
# Codex project. Writes and publication always revalidate the remote scope.
_project_status = {}
_project_lock = Lock()


def remember_workspace(server, status):
    if status["id"] and status["workspace"] != "/":
        with _project_lock:
            if len(_project_status) >= 32:
                _project_status.pop(next(iter(_project_status)))
            _project_status[server, status["workspace"]] = (
                time.monotonic(), dict(workspace=status["workspace"], id=status["id"]))


def chat_action(name, args):
    api.validate(name, args)
    if name=="chat_bind":
        return chats.bind_external_conversation(args["binding"],args["conversationId"])
    if name=="panel_pin":
        return organize.pin(args)
    if name == "chat_list":
        return dict(chats=chats.listing(**args),pins=organize.pins(**args))
    if name == "panel_start":
        with ThreadPoolExecutor(max_workers=1) as pool:
            local = pool.submit(chats.listing, **args)
            status = api.call("workspace_status", args, panel=True)
            scoped = dict(server=args["server"], workspace=status["workspace"])
            status["chats"] = local.result() if scoped == args else chats.listing(**scoped)
            status["pins"] = organize.pins(**scoped)
        remember_workspace(args["server"], status)
        return status
    if name == "panel_transfer":
        return dict(active=api.sync.transferring(chats.conn.ROOT, args["server"], args["workspace"]))
    if name == "chat_project":
        with _project_lock:
            then, status = _project_status.pop((args["server"], args["workspace"]), (0, None))
        if not status or time.monotonic() - then > 15:
            # Use a separate CLI process rather than changing the foreground connection.
            response = invoke(dict(name="workspace_status", arguments=args))
            if response.get("isError"):
                raise ValueError("无法确认工作区。")
            status = response["structuredContent"]
        chats.project_for(args["server"], args["workspace"], status)
        return dict(ready=True)
    scope = {k: args[k] for k in FIELDS.split()}
    title = chats.title(args["experiment"], args["note"])
    if name == "chat_cite":
        return chats.manage("cite",args,api)
    if name == "chat_open":
        return chats.manage("open", args, api)
    if name == "chat_prepare":
        action = args["action"]
        extra = "environment" if action in ("new", "add") else "binding"
        expected=set(scope) | {"action",extra}
        if action == "new" and "hypothesis" in args:
            if len(args["hypothesis"]) > 500 or "\0" in args["hypothesis"]:
                raise ValueError("实验假设不能超过 500 个字符。")
            expected.add("hypothesis")
        if action=="rename":
            expected.add("target")
            chats.title(args["experiment"],args.get("target",""))
        if action not in ("new","add","delete","restore","archive","rename") or set(args)!=expected:
            raise ValueError("无效的对话操作。")
        now = time.monotonic()
        for key in list(tickets):
            if tickets[key][0] < now:
                del tickets[key]
        token = secrets.token_urlsafe(24)
        tickets[token] = (now + 120, dict(args))
        return dict(ticket=token, title=title)
    expires, original = tickets.pop(args["ticket"], (0, {}))
    if expires < time.monotonic() or any(original.get(k) != v for k,v in scope.items()) or args["confirm"] != title:
        raise ValueError("确认已过期或不匹配，请重新操作。")
    if AGY and args.get("surface") == "global":
        original["surface"] = "global"
    return chats.manage(original["action"], original, api)


BASE = Path(__file__).resolve().parent
VERSION = json.loads((BASE / "plugin.json").read_text())["version"]

def _ui_stamp():
    ui = BASE / "ui"
    return max(
        (p.stat().st_mtime_ns for p in ui.iterdir() if p.is_file()),
        default=0,
    )


# A desktop can cache the panel across reinstalls of the same plugin version.
UI_PREFIX = "ui://kuromimi/workspace-" + VERSION
URI = f"{UI_PREFIX}-{_ui_stamp()}.html"
RESOURCE = {"name": "KuroMimi workspace", "uri": URI, "mimeType": "text/html;profile=mcp-app"}
APP = {
    "kuromimi",
    "list_servers",
    "list_workspaces",
    "workspace_status",
    "open_workspace",
    "open_vscode",
    "register_workspace",
    "unregister_workspace",
    "select_environment",
    "enable_sync",
    "disable_sync",
    "sync_outputs",
    "open_folder",
    "sync_status",
    "review_sync",
    "review_diff",
    "monitor_frame",
    "add_server",
    "update_server",
    "diagnose_server",
    "audit_layout",
    "remove_local_copy",
    "restore_local_sync",
    "create_experiment",
    "list_experiments",
}
api.tool("update_check", "Check the latest desktop release.", "", "mode")
api.tool("update_prepare", "Check the exact release before displaying a confirmation.", "version")
api.tool("update_confirm", "Install a release after panel confirmation.", "ticket confirm", "", True, True)
api.tool("update_status", "Read the current local installation state.", "")
api.tool("team_panel", "Manage workspace invitations inside the panel.", "action", "server workspace content", True)
api.tool("activity_panel", "Read collaboration badges or record an explicit visit.", "server workspace", "visit", True)
api.tool("panel_session", "Coordinate the active local panel.", "action panelSession")
PANEL = set(occam.OPS) | updates.OPS | {"team_panel","panel_session","activity_panel"}
if AGY:
    APP.add("app_copy_clipboard")
APP.update(CHAT | LIFECYCLE | READER | EXPLORE | PANEL)
MODULES = {"kuromimi": ("Explore", "探索"), "kuromimi_monitor": ("Monitor", "监控"), "kuromimi_sync": ("Sync", "同步")}
for name, entry in TOOLS.items():
    if name in APP:
        entry["inputSchema"]["properties"]["panelModule"]={"type":"string","enum":[item[0] for item in MODULES.values()]}
        entry["inputSchema"]["properties"]["panelSession"]={"type":"string","pattern":"^[a-f0-9]{32}$"}
        entry["_meta"] = {"ui": {"visibility": ["model", "app"]}, "openai/widgetAccessible": True}
for name in ("monitor_frame", "remove_local_copy", "restore_local_sync", *CHAT, *LIFECYCLE, *READER, *EXPLORE, *PANEL):
    TOOLS[name]["_meta"]["ui"]["visibility"] = ["app"]
if AGY:
    for entry in TOOLS.values():
        entry.get("_meta",{}).pop("openai/widgetAccessible",None)
        entry["description"] = entry["description"].replace("Codex","Antigravity")
    TOOLS["app_copy_clipboard"]["_meta"]["ui"]["visibility"]=["app"]
    TOOLS["kuromimi"]["title"] = "KuroMimi"
    TOOLS["kuromimi"]["_meta"] = {
        "ui": {
            "resourceUri": URI,
            "visibility": ["model", "app"],
        },
        "com.google.antigravity/ui": {
            "entrypoints": [
                {"type": "aux_pane", "title": "KuroMimi"},
                {"type": "global", "title": "KuroMimi"},
            ]
        },
    }


else:
    ICON = base64.b64encode((BASE / "assets/kuromimi.png").read_bytes()).decode("ascii")
    TOOLS["kuromimi"]["title"] = "KuroMimi"
    TOOLS["kuromimi"]["icons"] = [{"src": "data:image/png;base64," + ICON, "mimeType": "image/png"}]
    # Both desktop entrypoints invoke this read-only tool with empty arguments.
    TOOLS["kuromimi"]["_meta"]["openai/ui"] = {
        "entrypoints": [{"type": "global"}, {"type": "thread"}]
    }
    TOOLS["kuromimi"]["_meta"]["ui"]["resourceUri"] = URI
    TOOLS["kuromimi"]["_meta"]["openai/outputTemplate"] = URI


# Distinct resource URIs let the desktop keep a tab per module.
RESOURCES = {}
for name, (module, label) in MODULES.items():
    entry = deepcopy(TOOLS["kuromimi"])
    uri = URI if module == "Explore" else URI[:-5] + "-" + module.lower() + ".html"
    title = "KuroMimi · " + label
    entry.update(name=name, title=title, description=f"Open the KuroMimi {module} tab for the saved or pinned workspace.")
    meta = entry["_meta"]
    meta["ui"]["resourceUri"] = uri
    if AGY:
        for shortcut in meta["com.google.antigravity/ui"]["entrypoints"]:
            shortcut["title"] = title
    else:
        meta["openai/outputTemplate"] = uri
    RESOURCES[module] = dict(RESOURCE, uri=uri, name=title)
    TOOLS[name] = entry
    APP.add(name)


def _escape_script_tag(js_source: str) -> str:
    return re.sub(r"</script", r"<\/script", js_source, flags=re.IGNORECASE)


def _unwrap_ext_apps_esm(js_source: str) -> str:
    """Expose @modelcontextprotocol/ext-apps exports on globalThis.McpExtApps for inline offline use."""
    match = re.search(r"\bexport\s*\{([^}]*)\}\s*;?\s*$", js_source)
    if not match:
        raise RuntimeError("Invalid ext-apps bundle: missing export block")
    mapping = {}
    for pair in match.group(1).split(","):
        pair = pair.strip()
        if not pair:
            continue
        if " as " in pair:
            local_name, exported_name = [p.strip() for p in pair.split(" as ", 1)]
        else:
            local_name = exported_name = pair
        mapping[exported_name] = local_name
    required = ["App", "applyDocumentTheme", "applyHostStyleVariables"]
    missing = [name for name in required if name not in mapping]
    if missing:
        raise RuntimeError(f"Missing required exports in ext-apps bundle: {missing}")
    exposed = ", ".join(f"{name}: {mapping[name]}" for name in required)
    return "(function(){\n" + js_source[: match.start()] + f"\nglobalThis.McpExtApps = {{{exposed}}};\n}})();\n"


@lru_cache(maxsize=1)
def _html_cached(_stamp):
    """One offline resource. Only parse the requested renderer in the webview."""
    ui = BASE / "ui"
    bundles = {}
    for name, paths in {
        "terminal": ["xterm/xterm.css", "xterm/xterm.js"],
        "pdf": ["pdfjs/pdf.worker.min.mjs", "pdfjs/pdf.min.mjs"],
        "math": ["katex/katex.min.css", "katex/katex.min.js"],
    }.items():
        files = []
        for path in paths:
            raw = (ui / "vendor" / path).read_bytes().split(b"//# sourceMappingURL=")[0]
            packed = gzip.compress(raw, compresslevel=3, mtime=0)
            files.append([Path(path).suffix, base64.b64encode(packed).decode("ascii")])
        bundles[name] = files
    template = (ui / "panel.html").read_text(encoding="utf-8")
    if AGY:
        sdk = (ui/"vendor/ext-apps/app-with-deps.js").read_text(encoding="utf-8")
        template = template.replace("/*EXT_APPS*/",_escape_script_tag(_unwrap_ext_apps_esm(sdk)),1)
        template = template.replace("/*HOST*/",_escape_script_tag((ui/"host.js").read_text(encoding="utf-8")),1)
        template = template.replace("/*HOST_STYLE*/",(ui/"host.css").read_text(encoding="utf-8"),1)
    template = template.replace("<!--MASCOT-->", (BASE/"assets/kuromimi.svg").read_text(encoding="utf-8"))
    for name in ("status", "monitor", "chats", "explore", "reader", "occam", "updates", "invites", "activity", "workbench", "panel"):
        template = template.replace("/*" + name.upper() + "*/", _escape_script_tag((ui / (name + ".js")).read_text(encoding="utf-8")), 1)
    styles = [ui / (name + ".css") for name in ("panel", "reader", "explore", "workbench")]
    return (template.replace("/*STYLE*/", "".join(p.read_text(encoding="utf-8") for p in styles))
            .replace("/*MARKED*/", (ui / "vendor/marked/marked.umd.js").read_text(encoding="utf-8").split("//# sourceMappingURL=")[0])
            .replace("__KUROMIMI_VERSION__", VERSION)
            .replace("/*BUNDLES*/null", json.dumps(bundles)))


def html():
    return _html_cached(_ui_stamp())


def invoke(params):
    name = params["name"]
    args = dict(params.get("arguments") or {})
    module = args.pop("panelModule", "Explore")
    if name in MODULES:
        name = "kuromimi"
    if name == "panel_session":
        api.validate(name,args)
        if args["action"] not in ("claim","renew","take","release"):
            raise ValueError("Invalid panel operation")
        active=panels.lease(args["action"],args["panelSession"],module=module)
        from core.invitations import inbox
        mail=inbox() if active else {}
        if args["action"]=="release":
            panels.lease("release",args["panelSession"],shared=True)
        elif mail.get("pending") and not panels.lease("claim",args["panelSession"],shared=True):
            mail["pending"]=[]
        from core import activity
        changed=activity.heartbeat() if active else False
        return dict(structuredContent=dict(active=active,inbox=mail,activityChanged=changed),content=[])
    token = args.pop("panelSession",None)
    if token is not None and (name not in APP or not panels.lease("check",token,module=module)):
        return dict(isError=True,structuredContent={"inactive":True},content=[dict(type="text",text="此面板已暂停。")])
    with panels.exclusive(name,args) as ready:
        if not ready:
            return dict(isError=True,structuredContent={"busy":True},content=[dict(type="text",text="已有相同操作正在进行。")])
        return _invoke(dict(params,name=name,arguments=args))


def _invoke(params):
    name = params["name"]
    meta=params.get("_meta") or {}
    tid=next((meta[k] for k in ("codex/threadId","openai/threadId","threadId","thread_id","codex_thread_id") if isinstance(meta.get(k),str)),None)
    tid = tid or os.environ.get("CODEX_THREAD_ID")
    if AGY:
        tid = next((meta[k] for k in ("conversationId","antigravity/conversationId","com.google.antigravity/conversationId")
                    if isinstance(meta.get(k),str)),os.environ.get("ANTIGRAVITY_CONVERSATION_ID"))
    if name not in (CHAT | (EXPLORE - {"explore_leaf_save", "explore_goal_save", "explore_summarize", "explore_fill"}) | (READER - {"conclusion_save"}) | {"kuromimi", "activity_panel"}) and chats.bound_theory(tid):
        raise ValueError("主线对话只读，请在实验栏执行。")
    if name not in TOOLS:
        raise ValueError("Unknown tool")
    if AGY and name=="app_copy_clipboard":
        api.validate(name,params.get("arguments") or {})
        res = clipboard.copy_text(params["arguments"]["text"])
        return dict(isError=not res.get("ok"), structuredContent=res, content=[])
    if name in PANEL:
        try:
            if name=="activity_panel":
                from core import activity
                args=params.get("arguments") or {}
                api.validate(name,args)
                out=activity.handle(args)
            elif name=="team_panel":
                from core import invitations
                args=params.get("arguments") or {}
                api.validate(name,args)
                out=invitations.invoke(args)
            elif name in updates.OPS:
                args = params.get("arguments") or {}
                api.validate(name, args)
                try:
                    out = updates.handle(name, args, VERSION)
                except updates.UpdateError:
                    raise
                except Exception:
                    raise ValueError("暂时无法检查更新，请稍后重试。") from None
            else:
                out = occam.handle(name,params.get("arguments") or {})
            return dict(structuredContent=out,content=[])
        except Exception as exc:
            return dict(isError=True,content=[dict(type="text",text=str(exc)[:400])])
    if name in ("explore_summarize","explore_fill"):
        # Isolate host inference from the mutable SSH selection and the foreground queue.
        args=params.get("arguments") or {}
        api.validate(name,args)
        proc=subprocess.run([sys.executable,"-B","-X","utf8","-c",
            "import json,sys,server; from core import publication; print(json.dumps(publication.handle(sys.argv[1],json.load(sys.stdin))))",name],
            cwd=BASE, input=json.dumps(args).encode(), capture_output=True,timeout=210)
        if proc.returncode:
            msg="无法生成草稿，请核对主线、材料长度和本机 Agent 状态。" if name=="explore_fill" else "摘要未更新，请重试。"
            return dict(isError=True,content=[dict(type="text",text=msg)])
        return dict(structuredContent=json.loads(proc.stdout),content=[])
    if name in CHAT | LIFECYCLE | READER | EXPLORE:
        try:
            # Reload changed profiles without restarting the desktop process.
            root = chats.conn.ROOT
            if name != "chat_project":
                chats.conn.SERVERS = json.loads((root / "config/servers.json").read_text(encoding="utf-8"))
            handler = publication.handle if name in EXPLORE else reader.handle if name in READER else chat_action if name in CHAT else experiment_action
            out = handler(name, params.get("arguments") or {})
            return dict(structuredContent=out, content=[])
        except Exception as exc:
            return dict(isError=True, content=[dict(type="text", text=str(exc)[:400])])
    p = subprocess.run(
        [sys.executable, "-B", "-X", "utf8", str(BASE / "cli.py"), "tool", name, "-"],
        env=dict(os.environ,KUROMIMI_CALL_THREAD=tid or ""),
        input=json.dumps(params.get("arguments") or {}).encode(),
        capture_output=True,
        timeout=360,
    )
    if p.returncode:
        return dict(
            isError=True,
            content=[
                {
                    "type": "text",
                    "text": p.stderr.decode(errors="replace").strip()[-2000:] or "Tool failed",
                }
            ],
        )
    data = json.loads(p.stdout)
    if name == "open_workspace":
        remember_workspace(params["arguments"]["server"], data["status"])
    if name == "monitor_frame":
        return dict(structuredContent=data, content=[])
    content = [
        {
            "type": "text",
            "text": json.dumps({k: v for k, v in data.items() if k != "image"}, ensure_ascii=False),
        }
    ]
    if "image" in data:
        content.append({"type": "image", "mimeType": data["mime"], "data": data["image"]})
    return dict(structuredContent=data, content=content)


def dispatch(method, params):
    if method == "initialize":
        version = params.get("protocolVersion")
        if not AGY and version not in ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"):
            version = "2025-11-25"
        return dict(
            protocolVersion=version or "2025-03-26",
            capabilities={"tools": {}, "resources": {}},
            serverInfo={"name": "kuromimi", "title": "KuroMimi", "version": VERSION},
            instructions="Use the kuromimi tool for the desktop panel. Pin server and canonical workspace on subsequent calls. Never use a shell command to change core/mainline.md. Only the user in the KuroMimi panel manages KuroMimi chat titles, notes, creation and deletion. Never alter them via other tools. Only whole top-level experiment deletion, archiving and restoration require the panel. Within active experiments, authorized users may request deletion of subexperiments and files via shell without panel confirmation. Prefer delete_subexperiment for a whole direct child to clean its code, outputs and matching local copies. Never remove a top-level experiment via shell or by emptying it.",
        )
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": list(TOOLS.values())}
    if method == "tools/call":
        return invoke(params)
    if method == "resources/list":
        return {"resources": list(RESOURCES.values())}
    if method == "resources/templates/list":
        return {"resourceTemplates": []}
    if method == "resources/read":
        # Existing chats may still reference a previous panel revision.
        uri = params["uri"]
        match = re.fullmatch(re.escape(UI_PREFIX) + r"(?:-[0-9]+)?(?:-(monitor|sync))?\.html", uri)
        if not match:
            raise ValueError("Unknown resource")
        module = (match.group(1) or "explore").capitalize()
        panel = html().replace('data-module="Explore"', f'data-module="{module}"', 1)
        return dict(
            contents=[
                dict(
                    RESOURCES[module],
                    uri=uri,
                    text=panel,
                    _meta={
                        "ui": {
                            "prefersBorder": False,
                            "permissions": {"clipboardWrite": {}},
                            "csp": {"connectDomains": [], "resourceDomains": []},
                        },
                        **({} if AGY else {"openai/widgetPrefersBorder":False}),
                    },
                )
            ]
        )
    raise NotImplementedError(method)


def main():
    output = Lock()

    def respond(msg):
        frame = {"jsonrpc": "2.0", "id": None}
        try:
            if not isinstance(msg, dict):
                raise ValueError("Invalid request")
            frame["id"] = msg.get("id")
            frame["result"] = dispatch(msg["method"], msg.get("params") or {})
        except Exception as e:
            code = -32601 if isinstance(e, NotImplementedError) else -32602
            frame["error"] = {"code": code, "message": str(e)[:500]}
        with output:
            print(json.dumps(frame, ensure_ascii=True, separators=(",", ":")), flush=True)

    # Only isolated subprocesses and local project initialization bypass the
    # foreground queue. Never switch the shared remote profile from a worker.
    with ThreadPoolExecutor(max_workers=2) as checks, ThreadPoolExecutor(max_workers=2) as monitor, \
            ThreadPoolExecutor(max_workers=1) as projects, ThreadPoolExecutor(max_workers=1) as foreground:
        for line in sys.stdin.buffer:
            try:
                msg = json.loads(line)
            except (ValueError, UnicodeError):
                with output:
                    print(json.dumps({"jsonrpc": "2.0", "id": None,
                                      "error": {"code": -32700, "message": "Invalid JSON"}}), flush=True)
                continue
            if isinstance(msg, dict) and "id" not in msg:
                continue
            params = msg.get("params") if isinstance(msg, dict) and msg.get("method") == "tools/call" else None
            name = params.get("name") if isinstance(params, dict) else None
            if name == "panel_session":
                respond(msg)
            elif name == "monitor_frame":
                monitor.submit(respond, msg)
            elif name == "chat_project":
                projects.submit(respond, msg)
            elif name in PANEL or name in ("audit_layout", "diagnose_server", "explore_summarize", "explore_fill"):
                checks.submit(respond, msg)
            else:
                foreground.submit(respond,msg)


if __name__ == "__main__":
    main()
