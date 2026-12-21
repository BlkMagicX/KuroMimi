"""Compose both clients from the same reviewed source tree."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

from install import HERE, ROOT, files, copy

PLUGIN = Path("plugins/kuromimi")
OVERLAY = HERE / "adapters/agy"
VERSION = json.loads((HERE/PLUGIN/"plugin.json").read_bytes())["version"]
HOST = {Path("AGENTS.md"), *(PLUGIN/n for n in (
    "plugin.json","skills/kuromimi/SKILL.md",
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


def native():
    build = HERE / "backend"
    target = build / "target"
    if not os.environ.get("KUROMIMI_NATIVE_DIR"):
        env = os.environ.copy()
        env["RUSTFLAGS"] = env.get("RUSTFLAGS","") + f" --remap-path-prefix={Path.home()}=/build"
        cargo = shutil.which("cargo") or Path.home()/".cargo/bin/cargo"
        linker = ROOT/"cache/toolchains/llvm-mingw/bin/kuromimi-link"
        if linker.is_file():
            env["PATH"]=str(linker.parent)+os.pathsep+env["PATH"]
            env.setdefault("CC_x86_64_pc_windows_gnu","x86_64-w64-mingw32-clang")
            env.setdefault("AR_x86_64_pc_windows_gnu","llvm-ar")
            env.setdefault("CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER",str(linker))
        for triple in ("aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-gnu"):
            subprocess.run([cargo,"build","--release","--locked","--target",triple],cwd=build,check=True,env=env)
        subprocess.run(["lipo","-create",target/"aarch64-apple-darwin/release/kuromimi-mcp",
                        target/"x86_64-apple-darwin/release/kuromimi-mcp","-output",target/"kuromimi-mcp"],check=True)
        copy(target/"x86_64-pc-windows-gnu/release/kuromimi-mcp.exe", target/"kuromimi-mcp.exe")
    else:
        target = Path(os.environ["KUROMIMI_NATIVE_DIR"])
    return {platform:target/name for platform,name in
            (("macOS","kuromimi-mcp"),("Windows","kuromimi-mcp.exe"))}


def release():
    binaries = native()
    for agy in (False, True):
        name = "AGY" if agy else "Codex"
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp)
            selected = compose(stage,agy)
            assert not any(p.suffix == ".py" and PLUGIN in p.parents for p in selected)
            for binary in binaries.values():
                copy(binary, stage/PLUGIN/binary.name)
            subprocess.run([sys.executable,"-B","-X","utf8","share.py"],cwd=stage,check=True)
            for platform,launcher in (("macOS","Install-macOS.command"),("Windows","Install-Windows.cmd")):
                path = ROOT / "exports" / f"KuroMimi-{name}-{platform}-{VERSION}.zip"
                with zipfile.ZipFile(path) as z:
                    expected = {"KuroMimi/"+p.as_posix() for p in selected} | {"KuroMimi/"+launcher,"KuroMimi/START-HERE.txt"}
                    binary = binaries[platform]
                    entry = "KuroMimi/plugins/kuromimi/" + binary.name
                    expected.add(entry)
                    assert z.read(entry) == binary.read_bytes()
                    assert z.testzip() is None and len(z.namelist())==len(expected) and set(z.namelist())==expected
                    for member in z.infolist():
                        assert not member.extra and not member.comment
                        if member.filename.endswith(".json"):
                            json.loads(z.read(member))


if __name__ == "__main__":
    release()
