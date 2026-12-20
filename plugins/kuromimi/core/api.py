"""The typed command catalogue shared by the CLI, MCP and desktop component."""

import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

from . import desktop, sync, workspace
from . import server as conn

TOOLS = {}
S = "server"
W = "server workspace"
TYPES = {
    "port": {"type": "integer", "minimum": 1, "maximum": 65535},
    "component": {"type": "string", "enum": ["gpu", "terminal"]},
    "transport": {"type": "string", "enum": ["linux", "windows-wsl"]},
    "module": {"type": "string", "enum": ["fig", "tab", "report"]},
    "area": {
        "type": "string",
        "enum": ["method", "model", "features", "data", "configs", "experiment", "output"],
    },
    "arguments": {"type": "array", "items": {"type": "string"}},
    "included": {"type": "boolean"},
    "evidence": {"type": "array", "items": {"type": "string"}},
    "verdict": {"type": "string", "enum": ["active", "support", "refute", "anomaly", "pruned"]},
    "content": {"type": "string"},
    "goal": {"type": "string"},
    "summary": {"type": "string"},
    "hypothesis": {"type": "string"},
}
for k in ("page", "start", "lines"):
    TYPES[k] = {"type": "integer", "minimum": 1}


def tool(name, description, required="", optional="", write=False, destructive=False):
    fields = required.split() + optional.split()
    TOOLS[name] = dict(
        name=name,
        description=description,
        inputSchema=dict(
            type="object",
            properties={k: TYPES.get(k, {"type": "string", "minLength": 1}) for k in fields},
            required=required.split(),
            additionalProperties=False,
        ),
        annotations=dict(readOnlyHint=not write, destructiveHint=destructive, openWorldHint=True),
    )


tool(
    "kuromimi",
    "Open the panel for a pinned project and optional experiment. Empty arguments use saved settings.",
    "",
    W + " experiment",
)
tool("mainline_read", "Read the server Spine & Leaf skeleton (L0), edition Markdown documents (L1), and optional historical edition or experiment leaf metadata (L2) as data.", W+" id", "version experiment")
tool("mainline_propose", "Stage one complete revised mainline.md, baseline.md or evolution.md for local Explore review. Only the user can confirm a server write.", W+" id revision path content", write=True)
tool("list_servers", "Show local server profiles without identities.")
for op in ("add", "update"):
    tool(
        op + "_server",
        "Save a server profile after explicit user request. Use an existing local identity path, never key contents.",
        "server host user transport",
        "port distribution linux_user identity_file",
        True,
        op == "update",
    )
tool("list_workspaces", "List explicitly registered workspace IDs and paths.", S)
tool("connect_server", "Verify SSH and show registered roots.", S)
for op in ("register", "unregister"):
    tool(
        op + "_workspace",
        op.title() + " an exact project root only by explicit request. Registration binds this device as sole administrator.",
        W + " id",
        "",
        True,
        op == "unregister",
    )
tool(
    "open_workspace",
    "Verify and save a Linux directory or Windows drive path. Optionally set the environment. Learn the registered sync endpoint without enabling automatic sync.",
    W,
    "environment",
    True,
)
tool("open_vscode", "Open the pinned workspace via VS Code Remote SSH.", W, "", True)
tool("workspace_status", "Read canonical path, registration, environments and sync state.", W)
tool("diagnose_server", "Verify remote tools, access and system session.", W)
tool("list_environments", "Discover installed Conda interpreters.", W)
tool(
    "select_environment",
    "Remember a verified environment for this workspace.",
    W + " environment",
    "",
    True,
)
tool("list_files", "List up to 1000 files in a project directory.", W, "path")
tool("search_files", "Find workspace paths by filename glob.", W + " pattern")
tool("read_file", "Read a range of lines from a remote text file.", W + " path", "start lines")
tool(
    "write_file",
    "Atomically write remote UTF-8 content. Keep mainline documents exclusively in Explore.",
    W + " path content",
    "",
    True,
    True,
)
tool(
    "run_command",
    "Execute an authorized shell command in the pinned directory. Use experiment tools for long jobs.",
    W + " command",
    "environment",
    True,
    True,
)
tool("list_experiments", "List direct experiment folders and their local chat bindings.", W)
tool("delete_subexperiment",
     "On an explicit user request, delete one active subexperiment by exact direct child name of the top-level experiment. Includes matching output trees and local mirrors. Never targets an entire experiment or an individual file.",
     W + " id experiment target", write=True, destructive=True)
tool("remove_local_copy", "Exclude this experiment on this device and trash its local synced folder only.",
     W + " id experiment confirm", "", True, True)
tool("restore_local_sync", "Include this experiment in future local pulls without starting a transfer.",
     W + " id experiment confirm", "", True)
tool(
    "create_experiment", "Create an experiment and its four output modules.", W + " experiment", "", True
)
tool(
    "extend_layout",
    "Extend the Occam layout. Use arguments for options such as --module raw.",
    W + " area",
    "name arguments",
    True,
)
tool("ensure_layout", "Prepare an existing active experiment before a write or run.", W + " experiment", "", True)
tool("audit_layout", "List layout issues without changing the project.", W)
tool("experiment_status", "Inspect same-name tmux tasks belonging to experiment folders.", W, "experiment")
for op in ("start", "resume"):
    tool(
        op + "_experiment",
        op.title()
        + " a named tmux task. Supply the actual project command including any checkpoint flags.",
        W + " experiment command",
        "environment",
        True,
        True,
    )
tool(
    "stop_experiment",
    "Request an interrupt on a named KuroMimi-owned experiment only on user request.",
    W + " experiment",
    "",
    True,
    True,
)
tool("gpu_status", "Read host GPU utilization and visible compute processes from a registered workspace.", W, "session")
for name in ("dashboard", "list_sessions", "terminal_output"):
    tool(
        name,
        "Read registered workspace status via SSH. Only terminal_output captures a selected pane.",
        W + (" session" if name == "terminal_output" else ""),
    )
tool("open_folder", "Reveal the synced root, experiment or module in Finder or Explorer without transferring files.", W, "experiment module", True)
tool("review_sync", "Compare published file metadata with local results without transferring files.", W, "experiment module")
tool("review_diff", "Compare a pending UTF-8 text file against the local copy with Git, without writing it.", W + " path")
tool("monitor_frame", "Read host GPUs and the exact experiment terminal over read-only SSH.", W, "experiment session component")
tool("monitor_sessions", "List scoped tmux sessions and read-only terminal commands. No terminal content.", W)
tool("sync_status", "List experiment folders, local exclusions and workspace automatic sync status.", W)
for op in ("enable_sync", "disable_sync", "preview_changes", "sync_outputs"):
    tool(
        op,
        op.replace("_", " ").capitalize()
        + ". Respect pauses. Only enable automatic sync on user request.",
        W,
        "experiment module" if op in ("preview_changes", "sync_outputs") else "",
        op != "preview_changes",
        op == "sync_outputs",
    )
tool("get_palette", "Read the Cube palette including all color ramps.")
tool(
    "plot_figure",
    "Execute an existing remote plotting script with Cube helpers. Export only PNG at 600 DPI by default. Use PDF only on explicit request.",
    W + " path",
    "environment arguments",
    True,
    True,
)
tool(
    "validate_figure",
    "Check an existing vector PDF against the Cube palette.",
    W + " path",
    "environment arguments",
)


def validate(name, a):
    schema = TOOLS[name]["inputSchema"]
    if not isinstance(a, dict) or set(a) - set(schema["properties"]) or set(schema["required"]) - set(a):
        raise ValueError("Check required arguments for " + name)
    for key, v in a.items():
        spec = schema["properties"][key]
        if spec["type"] == "array":
            if not isinstance(v, list) or not all(isinstance(i, str) for i in v):
                raise ValueError(key)
        elif spec["type"] == "boolean":
            if type(v) is not bool:
                raise ValueError(key)
        elif spec["type"] == "integer":
            if type(v) != int or not spec["minimum"] <= v <= spec.get("maximum", 10**8):
                raise ValueError(key)
        elif (
            not isinstance(v, str)
            or len(v) < spec.get("minLength", 0)
            or ("enum" in spec and v not in spec["enum"])
        ):
            raise ValueError("Invalid " + key)
    if "server" in a and not re.fullmatch(r"[A-Za-z0-9_-]+", a["server"]):
        raise ValueError("Invalid server name")
    if "workspace" in a and any(c in a["workspace"] for c in "\r\n\0"):
        raise ValueError("Invalid workspace")


def profiles():
    return {
        "servers": {
            k: {
                x: v
                for x, v in p.items()
                if x
                in ("host", "port", "user", "transport", "linux_user", "distribution", "workspace")
            }
            for k, p in conn.SERVERS.items()
        },
        "saved": conn.STATE,
    }


def configure(name, a):
    with sync.transfer_lock(conn.ROOT):
        conn.SERVERS = json.loads((conn.ROOT / "config/servers.json").read_bytes())
        return _configure(name, a)


def _configure(name, a):
    key = a["server"]
    if (key in conn.SERVERS) != (name == "update_server"):
        raise ValueError("Check whether the server exists")
    profile = {**conn.SERVERS.get(key, {}), **a}
    del profile["server"]
    profile.pop("monitor_port", None)
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.:-]*", profile["host"]):
        raise ValueError("Invalid host")
    for field in (
        ["user", "linux_user", "distribution"] if profile["transport"] == "windows-wsl" else ["user"]
    ):
        if not re.fullmatch(r"[\w][\w.-]*", profile.get(field, "")):
            raise ValueError("Invalid or missing " + field)
    if "identity_file" in profile:
        identity = Path(profile["identity_file"]).expanduser()
        if not (conn.ROOT / identity).is_file() or any(c in str(identity) for c in '\r\n"'):
            raise ValueError("Choose an existing key path")
    conn.SERVERS[key] = profile
    conn.setup(quiet=True)
    conn.write_private(conn.ROOT / "config/servers.json", json.dumps(conn.SERVERS, indent=2) + "\n")
    for ext in (".conf", ".hosts"):
        (conn.ROOT / "private/vscode" / (key + ext)).unlink(missing_ok=True)
    return profiles()


def cli(*args, content="", audit=False):
    command = [
        sys.executable,
        "-B",
        "-X",
        "utf8",
        str(conn.PACKAGE / "cli.py"),
        "--server",
        conn.SERVER,
        "--workspace",
        conn.PROFILE["project"],
        *args,
    ]
    p = subprocess.run(command, input=content.encode(), capture_output=True, timeout=300)
    out = p.stdout.decode(errors="replace")
    err = p.stderr.decode(errors="replace")
    if p.returncode and not (audit and p.returncode == 1):
        raise ValueError((err or out or "Operation failed")[-3000:])
    return {"output": out[:120000], "exit": p.returncode, "truncated": len(out) > 120000}


def remote(action, a, python="python3"):
    if action in ("published_inventory","published_preview","review_inventory","review_text","explore_read"):
        from .transport import dispatch
        result=dispatch(action,a)
        if result is not None:
            return result
    profile = conn.PROFILE
    if profile.get("transport")=="shared":
        from .invitations import shared
        return shared(action,a)
    host = profile["alias"]
    if profile.get("transport", "windows-wsl") == "windows-wsl":
        host = "kuromimi-wsl." + conn.SERVER
        if not (conn.ROOT / "private/vscode" / (conn.SERVER + ".conf")).is_file():
            host = conn.editor_host()
    command = "cd -- " + shlex.quote(profile["project"]) + " && " + shlex.join([python, "-I", "-B", "-"])
    parts = [
        (conn.PACKAGE / "core" / f).read_text(encoding="utf-8")
        for f in ("watch_outputs.py", "experiment.py", "monitor.py", "remote.py")
    ]
    parts[0] = parts[0].split("if __name__ ==")[0]
    if action in ("start_experiment", "resume_experiment", "occam_scan", "occam_apply", "occam_ensure"):
        parts.append((conn.PACKAGE / "core/layout.py").read_text(encoding="utf-8").split("if __name__ ==")[0])
    if action.startswith("occam_"):
        parts.append((conn.PACKAGE / "core/occam_remote.py").read_text(encoding="utf-8"))
    scoped_files = "ceiling" in a and action in ("list_files", "search_files", "read_file")
    if scoped_files or action.startswith(("explore_", "occam_")) or action in ("archive_list", "experiment_prepare", "experiment_confirm"):
        parts.append((conn.PACKAGE / "core/lifecycle.py").read_text(encoding="utf-8"))
    if scoped_files or action.startswith("explore_"):
        parts.append((conn.PACKAGE / "core/explore.py").read_text(encoding="utf-8"))
    from .publication import workspace_proof
    proof = workspace_proof(action,a)
    parts.append(
        "try:\n    print(json.dumps(remote_call("
        + repr(action)
        + ","
        + repr(a)
        + ","
        + repr(sync.EXTENSIONS)
        + "," + repr(proof)
        + ")))\n"
        'except Exception as e:\n    print(json.dumps({"error":str(e)}))'
    )
    p = subprocess.run(
        ["ssh", "-T", "-F", str(conn.CONFIG), "-o", "BatchMode=yes", host, command],
        input="\n".join(parts).encode(),
        capture_output=True,
        timeout=65,
    )
    if p.returncode:
        raise ValueError(p.stderr.decode(errors="replace")[-1200:] or "Remote call failed")
    result = json.loads(p.stdout)
    if "error" in result:
        raise ValueError(result["error"])
    descriptor=result.pop("syncService",None) if isinstance(result,dict) else None
    if descriptor:
        from .transport import enroll
        enroll(conn.SERVER,profile["project"],result.get("id") or a["id"],descriptor)
    return result


def sync_state(key=None):
    label = "local.kuromimi.outputs." + conn.SERVER + "." + quote(conn.PROFILE["project"], safe="")
    enabled = (Path.home() / "Library/LaunchAgents" / (label + ".plist")).is_file()
    excluded = sync.exclusions(conn.ROOT, conn.SERVER, conn.PROFILE["project"], key) if key else []
    if sys.platform == "win32":
        enabled = sync.windows.flag(conn.ROOT, conn.SERVER, conn.PROFILE["project"]).is_file()
    return {"supported": sys.platform in ("darwin","win32"), "windows":sys.platform=="win32",
            "enabled": enabled, "excluded": excluded}


def save_environment(path, env):
    with sync.transfer_lock(conn.ROOT):
        prefs = conn.ROOT / "config/environments.json"
        mapping = json.loads(prefs.read_text()) if prefs.exists() else {}
        mapping[conn.SERVER + ":" + path] = env
        conn.write_private(prefs, json.dumps(mapping, indent=2))


def call(name, a, *, panel=False):
    validate(name, a)
    if name == "get_palette":
        return json.loads((conn.PACKAGE / "skills/cube-plot-style/references/palette.json").read_text())
    if name == "list_servers":
        return profiles()
    if name in ("add_server", "update_server"):
        return configure(name, a)
    if name == "kuromimi":
        if a.get("experiment") and not (a.get("server") and a.get("workspace")):
            raise ValueError("Pin the server and workspace for this experiment")
        base = profiles()
        if a.get("server") and a.get("workspace"):
            base["pinned"] = a
        return base
    conn.select_server(a["server"], a.get("workspace") if name != "open_workspace" else "/")
    live = None
    thread = os.environ.get("KUROMIMI_CALL_THREAD",os.environ.get(
        "ANTIGRAVITY_CONVERSATION_ID" if conn.CLIENT=="antigravity" else "CODEX_THREAD_ID"))
    if thread and not panel:
        from .bindings import managed_scope
        bound = managed_scope(thread,a)
        if bound:
            if name == "mainline_read":
                a = dict(a,ceiling=bound["ceiling"])
            elif name in ("read_file","list_files","search_files"):
                a = dict(a,**bound)
            else:
                live = remote("workspace_status",{})
                if (live["id"] != bound["registration"] or live["mainlineVersion"] != bound["ceiling"]
                        or bound["boundExperiment"] not in live["experiments"]):
                    raise ValueError("实验已冻结或归属已变化，仅可读取绑定版本的资料。")
    if name in ("mainline_read", "mainline_propose"):
        from .publication import agent
        return agent(name,a)
    if name == "delete_subexperiment":
        # No caller-supplied lifecycle action. Top-level deletion stays panel-only.
        target = a["target"]
        if (not re.fullmatch(r"[\w][\w .-]*", a["experiment"])
                or "/" in target or target.casefold() in ("fig","tab","report","raw")
                or any(not part or part.startswith((".", "__", "~")) or part.endswith((" ", "."))
                       or any(c in part for c in "\\:\r\n\0*?[]") for part in target.split("/"))):
            raise ValueError("请指定顶层实验名和该实验下的准确子实验相对路径。")
        scope = dict(a, action="delete_stage")
        revision = remote("experiment_prepare", scope)["revision"]
        if not revision:
            raise ValueError("未找到对应子实验。")
        local = sync.deletion_preview(conn.ROOT, scope)
        return sync.delete_with_mirror(
            conn.ROOT, scope, local,
            lambda: remote("experiment_confirm", dict(scope, revision=revision)))
    if name in ("remove_local_copy", "restore_local_sync"):
        if a["confirm"] != a["experiment"]:
            raise ValueError("请重新确认本地实验名称")
        return sync.change_local_copy(conn.ROOT, conn.SERVER, a["workspace"], a["id"],
                                      a["experiment"], name == "remove_local_copy")
    if name == "list_experiments":
        from . import chats, organize
        result = remote(name, a)
        result["pins"] = organize.pins(a["server"],a["workspace"])
        result["chats"] = chats.listing(a["server"], a["workspace"])
        return result
    if name == "disable_sync":
        return cli("sync", "--disable")
    if name == "sync_status":
        from .transport import endpoint
        client=endpoint(conn.SERVER,conn.PROFILE["project"])
        status=client.inventory(names=1) if client else remote("workspace_status", {})
        if not status["id"]:
            raise ValueError("Select a registered workspace")
        return {**sync_state(status["id"]), "experiments": status["experiments"]}
    if name == "open_workspace" and conn.PROFILE.get("transport")=="shared":
        if a["workspace"]!=conn.PROFILE["workspace"]:
            raise ValueError("请使用邀请指定的工作区。")
        scope=dict(server=conn.SERVER, workspace=a["workspace"])
        status=call("workspace_status",scope,panel=True)
        workspace.save_selection(a["workspace"])
        return dict(saved=scope,status=status)
    if name == "open_workspace":
        conn.setup(quiet=True)
        if not conn.KEY.exists():
            raise ValueError("Configured private key not found")
        # Resolve and validate the entire selection before changing saved preferences.
        resolved = workspace.resolve_workspace(a["workspace"])
        status = call("workspace_status", dict(server=conn.SERVER, workspace=resolved), panel=True)
        if status["workspace"] != resolved:
            raise ValueError("工作区路径已变化，请重新选择。")
        env = a.get("environment", status["environment"])
        if env not in status["environments"]:
            raise ValueError("Select an available environment")
        if env != status["environment"]:
            save_environment(resolved, env)
            status["environment"] = env
        workspace.save_selection(resolved)
        return {"saved": dict(server=conn.SERVER, workspace=resolved), "status": status}
    if name == "open_vscode":
        return cli("start")
    if name == "diagnose_server":
        return cli("doctor")
    if name == "write_file":
        return cli("write", "--", a["path"], content=a["content"])
    if name == "preview_changes" or name == "sync_outputs" or name == "enable_sync":
        if a.get("module") and not a.get("experiment"):
            raise ValueError("Select an experiment first")
        if a.get("experiment","").startswith(("-", ".")) or "/" in a.get("experiment", ""):
            raise ValueError("请选择有效的实验名")
        return cli(
            "sync",
            *[a[k] for k in ("experiment", "module") if a.get(k)],
            *({"preview_changes": ["--dry-run"], "enable_sync": ["--enable"]}.get(name, [])),
        )
    if name in ("list_workspaces", "connect_server"):
        return remote("list_workspaces", {})
    if name in ("register_workspace", "unregister_workspace"):
        result = remote(name, a)
        if name == "unregister_workspace" and sync_state()["enabled"]:
            cli("sync", "--disable")
        return result
    if name in (
        "list_files",
        "read_file",
        "search_files",
        "list_environments",
        "experiment_status",
        "stop_experiment",
    ):
        return remote(name, a)
    if name in ("open_folder", "review_sync", "review_diff", "monitor_sessions"):
        return desktop.handle(name, a, remote)
    if name in ("monitor_frame", "gpu_status", "dashboard", "list_sessions", "terminal_output"):
        return remote(name, {k: a[k] for k in ("session", "experiment", "component") if k in a})
    if name == "ensure_layout":
        return remote("occam_ensure", a)
    if name == "audit_layout":
        return cli("layout", "audit", audit=True)
    if name == "create_experiment":
        return cli("layout", "extend", "experiment", a["experiment"])
    if name == "extend_layout":
        args = a.get("arguments", [])
        if any(v.startswith("--root") for v in args):
            raise ValueError("Use the pinned root")
        return cli("layout", "extend", a["area"], *([a["name"]] if a.get("name") else []), *args)
    status = live or remote("panel_start" if panel and name == "workspace_status" else "workspace_status", {})
    prefs = conn.ROOT / "config/environments.json"
    mapping = json.loads(prefs.read_text()) if prefs.exists() else {}
    key = conn.SERVER + ":" + status["workspace"]
    env = a.get("environment", mapping.get(key, "system"))
    if name == "workspace_status":
        return {
            **status,
            "system": conn.PROFILE.get("distribution") or status["system"],
            "environment": env,
            "sync": sync_state(status["id"]),
        }
    if env not in status["environments"]:
        raise ValueError("Select an available environment")
    if name == "select_environment":
        save_environment(status["workspace"], env)
        return {"environment": env}
    python = status["environments"][env]
    if name in ("plot_figure", "validate_figure"):
        return cli(
            "plot" if name == "plot_figure" else "check-figure",
            "--python",
            python,
            a["path"],
            *a.get("arguments", []),
        )
    command = a["command"]
    if env != "system":
        prefix = Path(python).parents[1]
        command = (
            "export CONDA_PREFIX="
            + shlex.quote(str(prefix))
            + '; export PATH="$CONDA_PREFIX/bin:$PATH"; '
            + command
        )
    if name == "run_command":
        return cli("run", "--", command)
    if name in ("start_experiment", "resume_experiment"):
        return remote(name, dict(a, command=command))
    raise ValueError("Unknown operation")
