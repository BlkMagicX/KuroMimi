#!/usr/bin/env python3
"""Install KuroMimi from the portable marketplace without touching existing credentials."""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path.home() / "kuromimi"
AGY = (HERE / "plugins/kuromimi/mcp_config.json").is_file()
SOURCE = ROOT / "clients" / ("antigravity" if AGY else "codex")
DEFAULT_PLUGIN_DIR = Path.home() / ".gemini/config/plugins/kuromimi"


def files(agy=AGY):
    for rel in common_files():
        if agy and rel.as_posix() in {
            ".agents/plugins/marketplace.json", "plugins/kuromimi/.codex-plugin/plugin.json",
            "plugins/kuromimi/mcp.json", "plugins/kuromimi/skills/kuromimi/agents/openai.yaml",
            "plugins/kuromimi/skills/cube-plot-style/agents/openai.yaml",
        }:
            continue
        yield rel
    if agy:
        for n in ["README.md","mcp_config.json","hooks.json","hooks/kuromimi_hook.py","rules/AGENTS.md",
                  "sidecars/conversations/sidecar.json","sidecars/conversations/worker.py","core/desktop_chat.py",
                  "ui/host.js","ui/host.css","ui/vendor/ext-apps/app-with-deps.js","ui/vendor/ext-apps/LICENSE","core/clipboard.py"]:
            yield Path("plugins/kuromimi") / n


def plugin_files():
    for path in files(True):
        if path.parts[:2]==("plugins","kuromimi"):
            yield Path(*path.parts[2:])


def common_files():
    for n in [
        "LICENSE",
        "NOTICE.md",
        "install.py",
        "onboard.py",
        "join.py",
        "share.py",
        "kuromimi",
        "kuromimi.ps1",
        "AGENTS.md",
        ".agents/plugins/marketplace.json",
    ]:
        yield Path(n)
    plug = Path("plugins/kuromimi")
    for n in [
        ".codex-plugin/plugin.json",
        "plugin.json",
        "mcp.json",
        "server.py",
        "cli.py",
        "assets/kuromimi.png",
        "assets/kuromimi.svg",
        "assets/environment.toml",
        "assets/server-authorize.ps1",
        "assets/servers.example.json",
        "assets/tmux-layout.sh",
        "ui/panel.html",
        "ui/panel.css",
        "ui/panel.js",
        "ui/updates.js",
        "ui/invites.js",
        "ui/status.js",
        "ui/occam.js",
        "ui/monitor.js",
        "ui/chats.js",
        "ui/activity.js",
        "ui/explore.js",
        "ui/explore.css",
        "ui/workbench.js",
        "ui/workbench.css",
        "ui/vendor/katex/katex.min.js",
        "ui/vendor/katex/katex.min.css",
        "ui/vendor/katex/LICENSE",
        "ui/reader.css",
        "ui/reader.js",
        "ui/vendor/marked/marked.umd.js",
        "ui/vendor/marked/LICENSE.md",
        "ui/vendor/pdfjs/pdf.min.mjs",
        "ui/vendor/pdfjs/pdf.worker.min.mjs",
        "ui/vendor/pdfjs/LICENSE",
        "ui/vendor/xterm/xterm.js",
        "ui/vendor/xterm/xterm.css",
        "ui/vendor/xterm/LICENSE",
        "ui/vendor/preact/LICENSE",
    ]:
        yield plug / n
    for n in [
        "__init__",
        "api",
        "chats",
        "bindings",
        "chat_actions",
        "windows",
        "bundle",
        "server",
        "sync",
        "transport",
        "updates",
        "invitations",
        "activity",
        "panels",
        "watch_outputs",
        "remote",
        "monitor",
        "workspace",
        "experiment",
        "lifecycle",
        "explore",
        "publication",
        "reader",
        "organize",
        "execution",
        "desktop",
        "filesystem",
        "layout",
        "occam",
        "occam_remote",
        "check_palette",
        "cube_plot",
        "plot",
        "render_palette",
    ]:
        yield plug / "core" / (n + ".py")
    for n in [
        "kuromimi/SKILL.md",
        "kuromimi/agents/openai.yaml",
        "kuromimi/assets/kuromimi.png",
        "kuromimi/references/commands.md",
        "kuromimi/references/install.md",
        "occam-code-skill/LICENSE",
        "occam-code-skill/SKILL.md",
        "cube-plot-style/LICENSE",
        "cube-plot-style/SKILL.md",
        "cube-plot-style/agents/openai.yaml",
        "cube-plot-style/references/style-spec.md",
        "cube-plot-style/references/palette.png",
        "cube-plot-style/references/palette.json",
    ]:
        yield plug / "skills" / n


def copy(src, dst):
    if src.is_symlink() or not src.is_file():
        raise ValueError("Invalid package member " + str(src))
    if dst.is_symlink():
        raise ValueError("Refusing linked destination " + str(dst))
    if src.resolve() == dst.resolve():
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)


def install_plugin_bundle(src_plugin: Path, dst_plugin: Path):
    if dst_plugin.is_symlink():
        raise ValueError("Refusing linked plugin directory " + str(dst_plugin))
    dst_plugin.mkdir(parents=True, exist_ok=True)
    for rel in plugin_files():
        copy(src_plugin / rel, dst_plugin / rel)
    # Remove legacy Codex-only files if upgrading an older directory.
    for obsolete in (".codex-plugin/plugin.json", "mcp.json", "skills/kuromimi/agents/openai.yaml", "skills/cube-plot-style/agents/openai.yaml"):
        target = dst_plugin / obsolete
        if target.is_file() and not target.is_symlink():
            target.unlink()
    mcp_path = dst_plugin / "mcp_config.json"
    config = json.loads(mcp_path.read_text(encoding="utf-8"))
    if os.name == "nt":
        config["mcpServers"]["kuromimi"]["command"] = sys.executable
        mcp_path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
        worker = dst_plugin / "sidecars/conversations/sidecar.json"
        settings = json.loads(worker.read_text(encoding="utf-8"))
        settings["command"] = sys.executable
        worker.write_text(json.dumps(settings, indent=2), encoding="utf-8")
        hooks_path = dst_plugin / "hooks.json"
        hooks = json.loads(hooks_path.read_text(encoding="utf-8"))
        for events in hooks.values():
            for entries in events.values():
                for entry in entries:
                    for hook in entry.get("hooks",[entry]):
                        hook["command"] = hook["command"].replace("python3 -B",f'"{sys.executable}" -B')
        hooks_path.write_text(json.dumps(hooks,indent=2), encoding="utf-8")
    else:
        for script in ("server.py", "cli.py", "hooks/kuromimi_hook.py", "assets/tmux-layout.sh"):
            (dst_plugin / script).chmod(0o755)


def desktop_cli(name):
    cli = shutil.which(name)
    if cli or os.name != "nt":
        return cli
    if name == "agy":
        path = Path.home()/".gemini/bin/agy.exe"
        return str(path) if path.is_file() else None
    # The Store desktop app supplies a versioned CLI outside PATH.
    root = Path(os.environ.get("LOCALAPPDATA",Path.home()/"AppData/Local"))/"OpenAI/Codex/bin"
    candidates = [p for p in root.glob("*/codex.exe") if p.is_file() and not p.is_symlink()]
    return str(max(candidates,key=lambda p:p.stat().st_mtime)) if candidates else None


def desktop_access(root, directories):
    # Python 3.13 creates mode 0700 with OWNER RIGHTS. When an installer
    # runs elevated the owner can be Administrators, not the desktop user.
    if os.name != "nt" or root != ROOT:
        return
    import ctypes
    if not ctypes.windll.shell32.IsUserAnAdmin():
        return
    sid = subprocess.check_output([
        "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
        "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    ], text=True).strip()
    if not sid.startswith("S-1-") or not all(n.isdigit() for n in sid[2:].split("-")):
        raise ValueError("Cannot identify the desktop user")
    for path in [root] + [root / d for d in directories]:
        if path.resolve() != path:
            raise ValueError("Linked data directory")
        subprocess.run(["icacls.exe", str(path), "/grant", "*" + sid + ":(OI)(CI)F", "/Q"],
                       check=True, stdout=subprocess.DEVNULL)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, help="Trusted team JSON or internal ZIP")
    parser.add_argument("--identity", type=Path, help="Path to your already authorized local SSH identity")
    parser.add_argument("--runtime-only", action="store_true")
    parser.add_argument("--skills-dir", type=Path)
    parser.add_argument("--project", type=Path, help="Add macOS terminal actions to a local Codex project")
    parser.add_argument("--plugin-dir", type=Path, default=DEFAULT_PLUGIN_DIR)
    parser.add_argument("--plugin-only", action="store_true")
    parser.add_argument("--home", type=Path, default=ROOT)
    args = parser.parse_args()
    if args.home != ROOT:
        if not AGY:
            parser.error("--home is an Antigravity option")
        os.environ["KUROMIMI_HOME"] = str(args.home.expanduser().resolve())
    if args.plugin_only and (not AGY or args.runtime_only):
        parser.error("--plugin-only needs Antigravity and cannot combine with --runtime-only")
    root = args.home.expanduser().resolve()
    source = root / "clients" / ("antigravity" if AGY else "codex")
    if sys.version_info < (3, 9):
        parser.error("Use Python 3.9 or newer")
    if not shutil.which("ssh") or not shutil.which("ssh-keygen"):
        parser.error("Install an OpenSSH client first")
    codex = desktop_cli("codex") if not AGY else None
    agy = desktop_cli("agy") if AGY else None
    manifest = args.config
    if not manifest and (HERE / "KuroMimi-config.json").is_file():
        manifest = HERE / "KuroMimi-config.json"
    if args.identity and not manifest:
        parser.error("--identity needs a team configuration")
    if not AGY and (manifest or os.name=="nt") and not args.runtime_only and not codex:
        parser.error("Install the Codex CLI or make codex available on PATH first.")
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    directories = ("config","private","cache","workspaces","conversations","clients")
    for directory in directories:
        if (root/directory).is_symlink():
            parser.error("Linked data directory")
        (root/directory).mkdir(mode=0o700,exist_ok=True)
    desktop_access(root, directories)
    if not (root / "config/servers.json").exists():
        (root / "config/servers.json").write_text("{}\n")
    if args.plugin_only:
        source = HERE
    else:
        for rel in files():
            copy(HERE / rel, source / rel)
        for item in ("AGENTS.md", "kuromimi", "kuromimi.ps1"):
            dst = root / item
            if AGY:
                if item=="AGENTS.md":
                    if not dst.exists():
                        copy(source/item,dst)
                    continue
                if not (root/"clients/codex/plugins/kuromimi/cli.py").is_file():
                    copy(source/item,dst)
                dst = root / item.replace("kuromimi","kuromimi-agy")
                if dst.is_symlink():
                    raise ValueError("Linked launcher")
                dst.write_text((source/item).read_text().replace("clients/codex/plugins","clients/antigravity/plugins"))
            else:
                copy(source / item, dst)
        (root / "kuromimi").chmod(0o755)
        (root / ("kuromimi-agy" if AGY else "kuromimi")).chmod(0o755)
        (source / "plugins/kuromimi/assets/tmux-layout.sh").chmod(0o755)
    if not args.runtime_only and not args.plugin_only and root.resolve()==(Path.home()/"kuromimi").resolve():
        sys.path.insert(0,str(source))
        from join import register
        try:
            register(root,source)
        except (OSError,subprocess.SubprocessError):
            print("URL registration unavailable. Paste the invitation in KuroMimi Settings.")
    package = source / "plugins/kuromimi"
    if not AGY and os.name == "nt":
        config = json.loads((package / "mcp.json").read_text())
        config["mcpServers"]["kuromimi"]["command"] = sys.executable
        (package / "mcp.json").write_text(json.dumps(config, indent=2))
    if AGY and not args.runtime_only:
        plugin = args.plugin_dir.expanduser()
        if plugin.is_symlink():
            parser.error("Linked plugin directory")
        if agy and plugin == DEFAULT_PLUGIN_DIR:
            with tempfile.TemporaryDirectory(dir=root/"cache") as temp:
                stage = Path(temp) / "kuromimi"
                install_plugin_bundle(package,stage)
                subprocess.run([agy,"plugin","validate",str(stage),"--strict"],check=True)
                subprocess.run([agy,"plugin","install",str(stage)],check=True)
        else:
            install_plugin_bundle(package,plugin)
        if agy:
            (root/"private").mkdir(mode=0o700,exist_ok=True)
            (root/"private/agy-path.txt").write_text(agy,encoding="utf-8")
            subprocess.run([agy,"plugin","validate",str(plugin),"--strict"],check=True)
        print("Antigravity plugin installed in",plugin)
    if args.project:
        project = args.project.expanduser().resolve(strict=True)
        target = project / ".codex/environments/environment.toml"
        if not project.is_dir() or target.resolve() != target:
            parser.error("Choose a local project with an unlinked environment directory")
        template = package / "assets/environment.toml"
        if target.exists() and target.read_bytes() != template.read_bytes():
            print("Existing project actions preserved. Merge the KuroMimi actions from", template)
        elif not target.exists():
            copy(template, target)
    if args.skills_dir:
        for rel in files():
            if rel.parts[:3] != ("plugins", "kuromimi", "skills"):
                continue
            dst = args.skills_dir.expanduser() / Path(*rel.parts[3:])
            if rel.name == "SKILL.md" or rel.name == "style-spec.md":
                if dst.is_symlink():
                    raise ValueError("Refusing linked skill")
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_text(
                    (source / rel)
                    .read_text(encoding="utf-8")
                    .replace("../../core/", (package / "core").as_posix() + "/"),
                    encoding="utf-8",
                )
            else:
                copy(source / rel, dst)
    if not AGY and not args.runtime_only and codex:
        (root / "private").mkdir(mode=0o700, exist_ok=True)
        (root / "private/codex-path.txt").write_text(codex, encoding="utf-8")
        existing = json.loads(
            subprocess.check_output([codex, "plugin", "marketplace", "list", "--json"])
        )
        match = next((m for m in existing["marketplaces"] if m["name"] == "kuromimi-local"), None)
        # A case-insensitive volume can return different spellings for the same directory.
        if match and not (Path(match["root"]).is_dir() and source.samefile(match["root"])):
            parser.error("Another marketplace already owns kuromimi-local")
        if not match:
            subprocess.run([codex, "plugin", "marketplace", "add", str(source)], check=True)
        subprocess.run([codex, "plugin", "add", "kuromimi@kuromimi-local"], check=True)
    else:
        print("Local MCP command:", sys.executable, "-B -X utf8", package / "server.py")
    if manifest:
        sys.path[:0] = [str(source), str(package)]
        from onboard import apply_profile
        try:
            apply_profile(root, manifest.expanduser(), args.identity)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            parser.error("Team configuration incomplete. " + str(exc))
    print("KuroMimi installed in", root)
    print("Use the KuroMimi skill or read", source / "AGENTS.md")


if __name__ == "__main__":
    main()
