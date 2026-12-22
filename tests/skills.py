"""Check the actual Codex and Antigravity skill bundles against the MCP catalogue."""
import json
from pathlib import Path
import re
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from release import PLUGIN, compose

# These instructions used to contradict the scoped planning API or name obsolete UI.
OBSOLETE = (
    "use no tools", "hard-blocks all tool calls", "only the user manages kuromimi chats",
    "user-owned experiment conclusion", "choose take over here", "experiments tab",
    "experiments panel", "experiments menu", "four output modules", "layout inspect",
    "layout ensure ", "sync --watch", "output condition defaults to",
)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_bundle(root, agy, catalogue):
    plugin = root / PLUGIN
    skills = plugin / "skills"
    km = skills / "kuromimi"
    guide = (km / "SKILL.md").read_text(encoding="utf8")
    if agy:
        require(len(guide.encode("utf8")) <= 24000, "Antigravity would truncate the KuroMimi skill")
    occam = (skills / "occam-code-skill/SKILL.md").read_text(encoding="utf8")
    for path in [root / "AGENTS.md", *plugin.rglob("*.md")]:
        if "vendor" in path.parts:
            continue
        text = path.read_text(encoding="utf8")
        for phrase in OBSOLETE:
            require(phrase not in text.lower(), f"{path}: stale rule {phrase!r}")
        if path.is_relative_to(km) or path.name == "SKILL.md":
            for link in re.findall(r"\]\(([^:)#]+)\)", text):
                dest = (path.parent / link).resolve()
                require(dest.is_relative_to(plugin) and dest.is_file(), f"{path}: missing {link}")

    tools = {t["name"]: t for t in catalogue["tools"]}
    host = catalogue["antigravity"] if agy else catalogue
    instructions = host["initialize"]["instructions"]
    for name in ("theory_read", "math_check", "theory_manage"):
        require(name in tools and name in instructions and f"`{name}`" in guide, f"missing {name}")
    require("Use `workspace_status` for the bound scope only" in guide, "missing mainline exception")
    require("Only the user decides verdicts, inclusion, publication and deletion" in guide,
            "missing human decision boundary")
    require("Never replace a conclusion" in occam and "../kuromimi/SKILL.md" in occam,
            "Occam must defer to KuroMimi for managed conclusions")

    # The first table column lists operations, grouped by effect and approval path.
    section = guide.split("### Current mainline planning\n", 1)[1].split("\n## ", 1)[0]
    rows = [row.split("|")[1:3] for row in section.splitlines() if row.startswith("| `")]
    documented = {}
    for names, effect in rows:
        for op in re.findall(r"`(\w+)`", names):
            require(op not in documented, f"duplicate operation: {op}")
            documented[op] = effect
    expected = set(tools["theory_manage"]["inputSchema"]["properties"]["operation"]["enum"])
    require(expected == documented.keys(), f"planning operation mismatch: {expected ^ documented.keys()}")
    for op in ("read_markdown", "save_markdown"):
        require("local Markdown" in documented[op] and op in instructions and
                op in tools["theory_manage"]["description"], f"missing local document rule for {op}")
    for op in ("purpose", "conclusion", "summary", "evidence"):
        require("directly" in documented[op], f"{op} saves directly")
    for op in ("suggest_verdict", "rename_experiment", "archive_experiment", "restore_experiment",
               "archive_chat", "restore_chat", "goal", "evolution_summary", "propose_document", "next_edition"):
        require("Explore" in documented[op], f"{op} needs review in Explore")
    for op in ("request_history", "read_history"):
        require("approval" in documented[op] and "offset" in documented[op], f"missing privacy rule: {op}")

    refs = km / "references"
    desktop = (refs / "desktop.md").read_text(encoding="utf8")
    commands = (refs / "commands.md").read_text(encoding="utf8")
    client = "Antigravity" if agy else "Codex"
    require(desktop.startswith("# " + client + " desktop"), f"{client}: wrong desktop guide")
    require(("~/kuromimi/kuromimi-agy " if agy else "~/kuromimi/kuromimi ") in commands,
            f"{client}: wrong launcher")
    for command in re.findall(r"`tool (\w+)", commands + occam):
        require(command == "list" or command in catalogue["cli"], f"unknown CLI tool {command}")
    return guide.replace("/kuromimi ", "$kuromimi ").replace("/kuromimi`", "$kuromimi`")


def main():
    catalogue = json.loads((ROOT / "backend/protocol.json").read_bytes())
    creation = next(t for t in catalogue["tools"] if t["name"] == "create_experiment")
    require("outputs/<name>/" in creation["description"], "missing matching output directory")
    guides = []
    for agy in (False, True):
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp).resolve()
            compose(stage, agy)
            guides.append(check_bundle(stage, agy, catalogue))
    require(guides[0] == guides[1], "client research rules differ")
    print("PASS shared skills, planning operations, review boundaries, desktop guides and CLI")


if __name__ == "__main__":
    main()
