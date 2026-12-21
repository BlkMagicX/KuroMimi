"""Export reviewed runtime files only, independent of the developer's profiles."""

import json
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from install import HERE, ROOT, files, AGY

VERSION = json.loads((HERE / "plugins/kuromimi/plugin.json").read_text(encoding="utf-8"))["version"]
MAC = r"""#!/bin/sh
cd "$(dirname "$0")" || exit 1
exec python3 -B -X utf8 install.py "$@"
"""
WINDOWS = r"""@echo off
setlocal
pushd "%~dp0"
where py >nul 2>&1
if errorlevel 1 (
  python -B -X utf8 install.py %*
) else (
  py -3 -B -X utf8 install.py %*
)
if errorlevel 1 goto failed
echo KuroMimi installed. Reopen the desktop app.
popd
pause
exit /b 0
:failed
echo Installation incomplete. Check Python 3.9+, OpenSSH and Codex CLI.
popd
pause
exit /b 1
"""


if AGY:
    WINDOWS = r"""@echo off
    setlocal
    pushd "%~dp0"
    where py >nul 2>&1
    if errorlevel 1 (
      python -B -X utf8 install.py %*
    ) else (
      py -3 -B -X utf8 install.py %*
    )
    if errorlevel 1 goto failed
    echo KuroMimi for Antigravity installed. Open KuroMimi from the Antigravity sidebar or side pane.
    popd
    pause
    exit /b 0
    :failed
    echo Installation incomplete. Check Python 3.9+ and OpenSSH.
    popd
    pause
    exit /b 1
    """


def add(archive, name, data, executable=False):
    # Fixed ZIP metadata omits host filesystem times, ACLs and extended attributes.
    member = ZipInfo("KuroMimi/" + name)
    member.create_system = 3
    member.external_attr = (0o100755 if executable else 0o100644) << 16
    archive.writestr(member, data, compress_type=ZIP_DEFLATED)


def package(target, windows):
    target.parent.mkdir(exist_ok=True, parents=True)
    with ZipFile(target.with_suffix(".tmp"), "w", ZIP_DEFLATED) as archive:
        for rel in files():
            if rel.parts[0]=="plugins" and rel.suffix==".py":
                raise ValueError("Python plugin entry: "+str(rel))
            if rel.name == ("kuromimi-mcp" if windows else "kuromimi-mcp.exe"):
                continue
            p = HERE / rel
            if not p.is_file() or p.is_symlink() or HERE not in p.resolve().parents:
                raise ValueError(str(p))
            content = p.read_bytes()
            if p.name in ("mcp.json","mcp_config.json"):
                data = json.loads(content)
                server = data["mcpServers"]["kuromimi"]
                binary = "kuromimi-mcp.exe" if windows else "kuromimi-mcp"
                if not (p.parent / binary).is_file():
                    raise FileNotFoundError(binary)
                # AGY expands PLUGIN_ROOT in cwd only. Preserve each host's launcher.
                server["command"] = server["command"].removesuffix(".exe") + (".exe" if windows else "")
                content = json.dumps(data, indent=2)
            if windows and p.name=="hooks.json":
                content = content.decode().replace("kuromimi-mcp", "kuromimi-mcp.exe").replace("kuromimi-mcp.exe.exe","kuromimi-mcp.exe")
            add(archive, rel.as_posix(), content, rel.as_posix() in ("kuromimi","plugins/kuromimi/kuromimi-mcp","plugins/kuromimi/assets/tmux-layout.sh"))
        if windows:
            add(archive, "Install-Windows.cmd", WINDOWS.replace("\n", "\r\n"))
        else:
            add(archive, "Install-macOS.command", MAC, executable=True)
        client = "Antigravity (agy CLI)" if AGY else "Codex (Codex CLI)"
        launcher = "Install-Windows.cmd" if windows else "Install-macOS.command"
        add(archive, "START-HERE.txt", f"KuroMimi {VERSION} for {client}\n\n"
            f"Extract the whole folder and open {launcher}. Use Python 3.9+, Git and OpenSSH.\n"
            "Use the same local account in your desktop app and CLI. Restart the app after setup.\n"
            "Open an invitation link or paste a KM code into Settings. Each device needs administrator approval.\n"
            "Use your own authorized SSH key. No profiles, credentials or chats are included.\n"
            "Read plugins/kuromimi/skills/kuromimi/references/install.md for setup and review controls.\n")
    target.with_suffix(".tmp").replace(target)
    print(target)


if __name__ == "__main__":
    client = "AGY" if AGY else "Codex"
    for platform in ("macOS","Windows"):
        package(ROOT / f"exports/KuroMimi-{client}-{platform}-{VERSION}.zip", platform=="Windows")
