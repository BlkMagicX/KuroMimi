"""Zero-dependency cross-platform clipboard helper for the KuroMimi Antigravity MCP App."""

from __future__ import annotations

import shutil
import subprocess
import sys


def copy_text(text: str) -> dict:
    if not isinstance(text, str) or not text:
        return {"ok": False, "error": "Empty clipboard text"}
    data = text.encode("utf-8")
    try:
        if sys.platform == "darwin":
            subprocess.run(["/usr/bin/pbcopy"], input=data, check=True, timeout=5)
            return {"ok": True}
        if sys.platform == "win32":
            subprocess.run(
                ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"],
                input=data,
                check=True,
                timeout=8,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return {"ok": True}
        for cmd in (["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
            if shutil.which(cmd[0]):
                subprocess.run(cmd, input=data, check=True, timeout=5)
                return {"ok": True}
        return {"ok": False, "error": "No system clipboard utility available"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}
