import json
import shlex
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

from . import server as conn
from .server import ROOT, STATE, STATE_PATH


def save_selection(workspace):
    STATE.update(server=conn.SERVER, workspace=workspace)
    temp = ROOT / (".state-" + uuid.uuid4().hex + ".tmp")
    temp.write_text(json.dumps(STATE, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.chmod(0o600)
    temp.replace(STATE_PATH)
    conn.PROFILE["project"] = workspace


def resolve_workspace(path):
    # Windows drive paths are converted by the selected WSL distribution.
    if len(path) > 2 and path[1] == ":":
        if conn.PROFILE.get("transport") == "linux":
            raise ValueError("Use an absolute Linux path for a direct Linux connection.")
        expression = "$(wslpath -u -- " + shlex.quote(path) + ")"
    elif path == "~":
        expression = '"$HOME"'
    elif path.startswith("~/"):
        expression = '"$HOME"/' + shlex.quote(path[2:])
    else:
        if not path.startswith("/"):
            path = conn.PROFILE["project"].rstrip("/") + "/" + path
        expression = shlex.quote(path)
    script = (
        "set -e; target="
        + expression
        + '; cd -- "$target"; test -r .; test -w .; printf "KUROMIMI_WORKSPACE=%s\\n" "$(pwd -P)"'
    )
    result = conn.remote(script, project=False, capture=True, fresh=True)
    if result.returncode:
        raise ValueError(result.stderr.strip() or "无法访问该工作区，请检查路径和权限。")
    matches = [x.split("=", 1)[1] for x in result.stdout.splitlines() if x.startswith("KUROMIMI_WORKSPACE=")]
    if len(matches) != 1 or not matches[0].startswith("/"):
        raise ValueError("Remote directory verification failed. The selection was not saved.")
    return matches[0]


def choose_workspace(path):
    save_selection(resolve_workspace(path))
    print("Selected server: " + conn.SERVER + "\nSelected workspace: " + conn.PROFILE["project"])
    return 0


def open_editor():
    from urllib.parse import quote

    code = shutil.which("code")
    if not code and sys.platform == "darwin":
        path = Path("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code")
        code = str(path) if path.is_file() else None
    if not code:
        raise ValueError("VS Code CLI not found. Use start --no-editor for a headless workspace.")
    alias = conn.editor_host()
    workspace = conn.PROFILE["project"]
    verify = "cd -- " + shlex.quote(workspace) + ' && test "$(uname -s)" = Linux && pwd -P && id -un'
    result = subprocess.run(["ssh", "-F", str(conn.CONFIG), "-o", "BatchMode=yes", alias, verify])
    if result.returncode:
        raise ValueError(
            "VS Code SSH connection failed. For first-time WSL authorization, run --server NAME authorize-wsl."
        )
    uri = "vscode-remote://ssh-remote+" + alias + quote(workspace, safe="/")
    subprocess.run([code, "--folder-uri", uri], check=True)
    print("Requested VS Code workspace: " + alias + " " + workspace)
    return 0


def session_context():
    print(
        "Workspace session: "
        + json.dumps({"server": conn.SERVER, "workspace": conn.PROFILE["project"]}, ensure_ascii=False)
    )
    print(
        "Use this workspace for follow-up tasks. Apply Occam for research and Cube for figures automatically."
    )
