#!/usr/bin/env python3
import argparse
import json
import shlex
import subprocess
import sys

sys.dont_write_bytecode = True
from core import api, desktop, execution, filesystem, sync
from core import server as conn
from core.bundle import bundle
from core.plot import run_companion
from core.server import ROOT, SERVERS, STATE
from core.workspace import choose_workspace, open_editor, session_context


def check_access(args):
    # The CLI also backs MCP writes and editor launches. Recheck live, never trust
    # the last panel snapshot. The sync service checks its own device grants.
    action = args.action
    scope = "full"
    if action in ("read","ls"):
        return api.remote("read_check",{})
    if action == "layout":
        options = args.arguments
        if args.python == "python3" and options in (["audit"], ["inspect"]):
            return api.remote("read_check",{})
        if (args.python == "python3" and not any(x.startswith("--root") for x in options)
                and (options[:1] == ["ensure"] or options[:2] in (["extend","experiment"], ["extend","output"]))):
            scope = "experiment"
    elif action in ("write", "plot"):
        from pathlib import PurePosixPath
        path = args.path if action == "write" else args.script
        parts = PurePosixPath(path).parts
        if (
            (len(parts)==3 and parts[0].casefold()=="outputs" and parts[2].casefold()=="conclusion.md")
            or (len(parts)==4 and parts[0].casefold()=="outputs" and parts[2].casefold()=="report"
                and parts[3].casefold()=="conclusion.md")
        ):
            raise ValueError("请在探索栏手动填写实验结论。")
        if (action == "write" and len(parts) >= 4 and parts[0].casefold() == "outputs"
                and parts[2].casefold() == "report" and PurePosixPath(path).suffix.lower() not in (".md", ".markdown")):
            raise ValueError("实验记录只支持 Markdown (.md)。")
        if parts and parts[0] in ("experiments","outputs"):
            scope = "experiment"
    elif action not in ("run","shell","tunnel","bootstrap","check-figure","start","use"):
        return
    api.remote("access_check",dict(scope=scope,operation=action))


def main():
    import os
    from core.chats import bound_theory
    if bound_theory(os.environ.get("ANTIGRAVITY_CONVERSATION_ID" if (conn.PACKAGE/"mcp_config.json").exists() else "CODEX_THREAD_ID")):
        raise ValueError("主线对话只读，请在实验栏执行。")
    parser = argparse.ArgumentParser(
        description="Open and develop in a remote Linux or WSL workspace over SSH"
    )
    parser.add_argument("--server", help="Server for this invocation")
    parser.add_argument("--workspace", help="Absolute workspace override for this invocation")
    sub = parser.add_subparsers(dest="action", required=True)
    for name in ("setup", "bootstrap", "doctor", "shell", "status", "servers", "authorize-wsl"):
        sub.add_parser(name)
    start = sub.add_parser("start", help="Verify and open a workspace for this chat")
    start.add_argument("name", nargs="?")
    start.add_argument("path", nargs="?")
    start.add_argument(
        "--no-editor", action="store_true", help="Verify the workspace without launching VS Code"
    )
    connect = sub.add_parser("connect", help="Connect and browse from the remote home directory")
    connect.add_argument("name")
    use = sub.add_parser(
        "use", help="Verify and select a workspace using a Windows drive path or a Linux path"
    )
    use.add_argument("path")
    use.add_argument("--no-editor", action="store_true")
    ls = sub.add_parser("ls", help="List a remote directory")
    ls.add_argument("path", nargs="?", default=".")
    run = sub.add_parser("run", help="Execute a Linux command in the remote workspace")
    run.add_argument("command")
    layout = sub.add_parser(
        "layout", help="Run the installed Occam layout helper in the remote workspace"
    )
    layout.add_argument("--python", default="python3", help="Remote Python interpreter")
    layout.add_argument("arguments", nargs=argparse.REMAINDER)
    plot = sub.add_parser("plot", help="Run a remote plotting script with the installed Cube helpers")
    plot.add_argument("--python", default="python3", help="Remote project Python interpreter")
    plot.add_argument("script", help="Path to the plotting script on the server")
    plot.add_argument("arguments", nargs=argparse.REMAINDER)
    read = sub.add_parser("read", help="Read a remote project file")
    read.add_argument("path")
    read.add_argument("--start", type=int)
    read.add_argument("--lines", type=int)
    read.add_argument("--raw", action="store_true", help="Read the entire file as raw bytes")
    write = sub.add_parser("write", help="Write standard input to a remote project file")
    write.add_argument("path")
    tunnel = sub.add_parser("tunnel", help="Forward a local port to a remote service")
    tunnel.add_argument("local_port", type=int)
    tunnel.add_argument("remote_port", type=int)
    tunnel.add_argument(
        "--target-host", help="WSL address reachable from Windows (default: detect the WSL IPv4 address)"
    )
    view = sub.add_parser("monitor", help="Read registered workspace resources or view a tmux pane over SSH")
    view.add_argument("--terminal", nargs="?", const="", metavar="SESSION")
    sub.add_parser("review-sync", help="Review published changes with Git without writing files")
    sys.dont_write_bytecode = True
    sync.configure(sub)
    checker = sub.add_parser("check-figure", help="Validate a remote vector PDF with Cube")
    checker.add_argument("--python", default="python3")
    checker.add_argument("arguments", nargs=argparse.REMAINDER)
    action = sub.add_parser(
        "tool", help="Call an KuroMimi tool with a JSON object or list supported operations"
    )
    action.add_argument("name", nargs="?", default="list")
    action.add_argument("params", nargs="?", default="{}")
    export = sub.add_parser("bundle", help="Export portable connection settings without private keys")
    export.add_argument("destination", nargs="?", default=str(ROOT / "exports/kuromimi-config.tar.gz"))
    args = parser.parse_args()
    if args.action == "tool":
        if args.name == "list":
            print(json.dumps(list(api.TOOLS)))
            return 0
        params = json.load(sys.stdin) if args.params == "-" else json.loads(args.params)
        if args.server:
            params["server"] = args.server
        if args.workspace:
            params["workspace"] = args.workspace
        print(json.dumps(api.call(args.name, params), ensure_ascii=False))
        return 0
    if args.action == "setup":
        conn.setup()
        return 0
    if args.action == "servers":
        print(json.dumps(SERVERS, ensure_ascii=False, indent=2))
        return 0
    if args.action == "bundle":
        return bundle(args.destination)
    name = (
        args.name
        if args.action == "connect"
        else (
            (args.name if args.action == "start" else None)
            or args.server
            or STATE.get("server")
            or (next(iter(SERVERS), None) if args.action == "bootstrap" else None)
        )
    )
    if not name:
        raise ValueError("Select a server with kuromimi connect NAME first.")
    conn.select_server(name, args.workspace)
    if args.action == "review-sync":
        return desktop.review_terminal(api.remote)
    if args.action == "monitor" and args.terminal is not None:
        return desktop.attach(args.terminal, api.remote)
    if args.action == "monitor":
        print(json.dumps(api.call("dashboard", dict(server=conn.SERVER, workspace=conn.PROFILE["project"])), ensure_ascii=False))
        return 0
    if args.action == "sync":
        from core.transport import endpoint
        if args.disable or endpoint(conn.SERVER,conn.PROFILE["project"]):
            return sync.pull(args, ROOT, conn.SERVER, conn.PROFILE, conn.editor_host)
    if conn.PROFILE.get("transport")=="shared":
        raise ValueError("此连接仅支持查看与同步。")
    conn.setup(quiet=True)
    if not conn.KEY.exists():
        raise ValueError("Configured private key not found: " + str(conn.KEY))
    if args.action not in ("start","use"):
        check_access(args)
    if args.action == "sync":
        return sync.pull(args, ROOT, conn.SERVER, conn.PROFILE, conn.editor_host)
    if args.action == "start":
        if args.path:
            code = choose_workspace(args.path)
            if code:
                return code
        elif not args.workspace and (STATE.get("server") != conn.SERVER or not STATE.get("workspace")):
            code = choose_workspace("~")
            if code:
                return code
        code = conn.doctor()
        if code == 0:
            session_context()
            if not args.no_editor:
                check_access(args)
                return open_editor()
        return code
    if args.action == "connect":
        return choose_workspace("~")
    if args.action == "use":
        code = choose_workspace(args.path)
        if code == 0:
            session_context()
            if not args.no_editor:
                check_access(args)
                return open_editor()
        return code
    if args.action == "authorize-wsl":
        return conn.authorize_wsl()
    if args.action == "status":
        print(
            json.dumps(
                {
                    "server": conn.SERVER,
                    "workspace": conn.PROFILE["project"],
                    "connection": SERVERS[conn.SERVER],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0
    if args.action in ("write", "plot"):
        from pathlib import PurePosixPath
        path = args.path if args.action == "write" else args.script
        parts = PurePosixPath(path).parts
        if ".." in parts or "\\" in path or (parts and parts[0].casefold() in (".archive", ".explore")):
            raise ValueError("Use a current project path")
        if parts and parts[0].casefold() in ("experiments", "outputs"):
            if len(parts) < 3 or parts[0] not in ("experiments", "outputs"):
                raise ValueError("Select an existing experiment")
            api.remote("occam_ensure", dict(experiment=parts[1]))
    if args.action in ("layout", "plot", "check-figure"):
        return run_companion(args)
    if args.action == "ls":
        return conn.remote("ls -la -- " + shlex.quote(args.path)).returncode
    if args.action == "bootstrap":
        return conn.bootstrap()
    if args.action == "doctor":
        return conn.doctor()
    if args.action == "run":
        return conn.remote(args.command).returncode
    if args.action == "read":
        return filesystem.read(args)
    if args.action == "write":
        script=filesystem.write_script(args.path)
        if len(parts)>=3 and parts[0] in ("experiments","outputs"):
            from core.plot import receipt_source
            code=receipt_source()+"activity_receipt(_layout_actor,'edit',"+repr("e:"+parts[1])+")"
            script+="\npython3 -I -B -c "+shlex.quote(code)+"\n"
        return conn.remote(script).returncode
    if args.action == "shell":
        return execution.shell(args)
    if args.action == "tunnel":
        return execution.tunnel(args)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print("kuromimi: " + str(error), file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        sys.exit(130)
