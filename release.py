"""Compose both clients from the same reviewed source tree."""
import argparse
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
    "plugin.json","skills/kuromimi/references/desktop.md",
    "skills/kuromimi/references/install.md"))}


def check_version():
    parts = VERSION.split(".")
    if len(parts) != 4 or any(not (p.isascii() and p.isdecimal() and len(p) <= 7 and str(int(p)) == p) for p in parts):
        raise SystemExit("Use A.B.C.D for launch, major update, small feature and patch.")
    for manifest in (HERE/PLUGIN/".codex-plugin/plugin.json", OVERLAY/PLUGIN/"plugin.json"):
        if json.loads(manifest.read_bytes())["version"] != VERSION:
            raise SystemExit(f"Version mismatch in {manifest}")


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
        if agy and (rel.name == "SKILL.md" or rel.name == "commands.md"):
            # Only invocation syntax differs. Both clients use the same permission rules.
            text = dest.read_text(encoding="utf-8")
            for name in ("kuromimi", "cube-plot-style", "occam-code-skill"):
                text = text.replace("$" + name, "/" + name)
            text = text.replace("/kuromimi/kuromimi", "/kuromimi/kuromimi-agy")
            dest.write_text(text, encoding="utf-8")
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


def installers():
    for client in ("Codex", "AGY"):
        for platform in ("macOS", "Windows"):
            yield ROOT / "exports" / f"KuroMimi-{client}-{platform}-{VERSION}.zip"


def publish():
    """Publish existing ZIPs from a clean, already pushed main commit."""
    if not shutil.which("gh"):
        raise SystemExit("Install GitHub CLI and run gh auth login before publishing.")
    if subprocess.check_output(["git", "status", "--porcelain"], cwd=HERE):
        raise SystemExit("Commit the release source before publishing.")
    source = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=HERE, text=True).strip()
    tag = f"v{VERSION}"
    manual = (HERE / PLUGIN / "assets/manual.html").read_bytes()
    if f"<title>KuroMimi · 操作手册 {VERSION}</title>".encode() not in manual:
        raise SystemExit("Update the manual for the release version before publishing.")
    packages = list(installers())
    for path in packages:
        if path.is_symlink() or not path.is_file():
            raise SystemExit(f"Missing installer: {path}")
        with zipfile.ZipFile(path) as archive:
            root = "KuroMimi/plugins/kuromimi/"
            if archive.read(root + "assets/manual.html") != manual:
                raise SystemExit(f"Installer manual differs from the release source: {path}")
            manifest = json.loads(archive.read(root + "plugin.json"))
            config = "mcp_config.json" if "-AGY-" in path.name else "mcp.json"
            binary = "kuromimi-mcp.exe" if "-Windows-" in path.name else "kuromimi-mcp"
            if (manifest["version"] != VERSION or manifest["name"] != "kuromimi"
                    or root + config not in archive.namelist() or not archive.getinfo(root + binary).file_size):
                raise SystemExit(f"Unexpected package: {path}")

    def api(endpoint):
        return json.loads(subprocess.check_output(
            ["gh", "api", "repos/{owner}/{repo}/" + endpoint], cwd=HERE))

    if api("git/ref/heads/main")["object"]["sha"] != source:
        raise SystemExit("Push the release commit to main before publishing.")
    if any(item["ref"] == f"refs/tags/{tag}" for item in api(f"git/matching-refs/tags/{tag}")):
        raise SystemExit(f"Tag {tag} already exists. Nothing uploaded.")

    subprocess.run(["gh", "release", "create", tag, *packages, "--target", source,
                    "--title", f"KuroMimi {VERSION}", "--latest", "--notes-file",
                    ".github/release.md"], cwd=HERE, check=True)
    latest = api("releases/latest")
    uploaded = {a["name"]: a["size"] for a in latest["assets"] if a["state"] == "uploaded"}
    if (latest["tag_name"] != tag or latest["draft"] or latest["prerelease"]
            or uploaded != {p.name: p.stat().st_size for p in packages}):
        raise SystemExit(f"Check the published release and its assets on GitHub for {tag}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--publish", action="store_true", help="Upload four existing ZIPs with gh after pushing main. Never builds.")
    mode.add_argument("--build", action="store_true", help="Explicitly rebuild and replace local packages.")
    args = parser.parse_args()
    check_version()
    # Exercise both staged packages before building or uploading any assets.
    subprocess.run([sys.executable, "-B", str(HERE / "tests/skills.py")], cwd=HERE, check=True)
    if args.publish:
        publish()
    elif args.build or not any(p.exists() for p in installers()):
        release()
    else:
        print("Existing packages preserved. Use --publish to publish or --build to rebuild.")
