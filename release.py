"""Compose both clients from the same reviewed source tree."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from install import HERE, ROOT, files, copy

PLUGIN = Path("plugins/kuromimi")
OVERLAY = HERE / "adapters/agy"
VERSION = json.loads((HERE/PLUGIN/"plugin.json").read_bytes())["version"]
HOST = {Path("AGENTS.md"), *(PLUGIN/n for n in (
    "core/chats.py","core/chat_actions.py","plugin.json","skills/kuromimi/SKILL.md",
    "skills/kuromimi/references/commands.md","skills/kuromimi/references/install.md"))}


def compose(stage, agy):
    selected = set(files(agy))
    extras = selected - set(files(False))
    if agy:
        actual = {p.relative_to(OVERLAY) for p in OVERLAY.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.name!=".DS_Store"}
        assert actual == HOST | extras, actual ^ (HOST | extras)
    for rel in selected:
        source = (OVERLAY if agy and rel in HOST | extras else HERE) / rel
        if source.is_symlink() or HERE not in source.resolve().parents:
            raise ValueError(str(rel))
        dest = stage/rel
        copy(source,dest)
        if agy and rel.name=="SKILL.md":
            dest.write_text(dest.read_text(encoding="utf-8").replace("$cube-plot-style","/cube-plot-style")
                .replace("$occam-code-skill","/occam-code-skill").replace("~/kuromimi/kuromimi ","~/kuromimi/kuromimi-agy "),encoding="utf-8")
        if rel.name=="plugin.json":
            assert json.loads(dest.read_bytes())["version"]==VERSION
    return selected


def release():
    for agy in (False, True):
        name = "AGY" if agy else "Codex"
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp)
            selected = compose(stage,agy)
            subprocess.run([sys.executable,"-B","-X","utf8","share.py"],cwd=stage,check=True)
            for platform,launcher in (("macOS","Install-macOS.command"),("Windows","Install-Windows.cmd")):
                path = ROOT / "exports" / f"KuroMimi-{name}-{platform}-{VERSION}.zip"
                with zipfile.ZipFile(path) as z:
                    expected = {"KuroMimi/"+p.as_posix() for p in selected} | {"KuroMimi/"+launcher,"KuroMimi/START-HERE.txt"}
                    assert z.testzip() is None and len(z.namelist())==len(expected) and set(z.namelist())==expected
                    for member in z.infolist():
                        assert not member.extra and not member.comment
                        if member.filename.endswith(".json"):
                            json.loads(z.read(member))


if __name__ == "__main__":
    release()
