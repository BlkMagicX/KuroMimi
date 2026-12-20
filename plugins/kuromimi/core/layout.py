"""Extend one research project directory or inspect the tree for surplus artifacts."""
import argparse
import json
import os
import re
from pathlib import Path, PureWindowsPath

AREAS = {
    "experiment": "experiments",
    "method": "core",
    "output": "outputs",
    "model": "models",
    "features": "models",
    "data": "data",
    "configs": "configs",
}
MODULES = ("raw", "fig", "tab", "report")
FIGURES = {".pdf", ".png", ".svg", ".jpg", ".jpeg", ".eps", ".tif", ".tiff", ".webp"}
READABLE_OUTPUTS = FIGURES | {
    ".csv", ".json", ".jsonl", ".md", ".markdown", ".html", ".htm",
    ".txt", ".docx", ".tex", ".rst", ".ipynb",
}
MODEL_ID = re.compile(r"[^/\\]+-M[0-9]+")
MODEL_ARTIFACTS = {".safetensors", ".ckpt", ".pt", ".pth", ".onnx", ".gguf", ".npy", ".npz"}
SKIP = {".git", ".hg", ".svn", "node_modules"}
CACHES = {"__pycache__", ".pytest_cache", ".ruff_cache", ".mypy_cache", ".ipynb_checkpoints"}

FORBIDDEN = {
    ".runtime", "runtime", ".venv", "venv", ".conda", "archive", "archives",
    ".archive", "tmp", ".tmp", "temp", ".temp", ".cache", "scratch",
}


def component(value):
    if value in {"", ".", ".."} or "/" in value or "\\" in value or PureWindowsPath(value).drive:
        raise argparse.ArgumentTypeError("use a single directory name")
    if value.startswith(".") or value.casefold() in FORBIDDEN | CACHES | SKIP:
        raise argparse.ArgumentTypeError("keep runtime, environments, caches and archives outside the project")
    return value


def historical_names(root):
    """Read the protected index once. The last edition is the active one."""
    history = root / ".explore"
    if history.is_symlink():
        raise ValueError("invalid mainline directory")
    if not history.exists():
        return set()
    index = history / "index.json"
    if index.is_symlink() or not index.is_file():
        raise ValueError("check the mainline index before extending the project")
    data = json.loads(index.read_text(encoding="utf-8"))
    versions = data.get("versions") if isinstance(data, dict) else None
    if not isinstance(versions, list):
        raise ValueError("invalid mainline history")
    if not versions:
        return set()
    reserved = set()
    for number, version in enumerate(versions, 1):
        if not isinstance(version, dict) or version.get("version") != number:
            raise ValueError("invalid mainline sequence")
        if number == len(versions):
            break
        names = version.get("experiments")
        if not isinstance(names, list) or any(not isinstance(n, str) or not n for n in names):
            raise ValueError("invalid historical experiment list")
        reserved.update(name.casefold() for name in names)
    return reserved


def check_spelling(parent, name):
    """Path.exists() alone cannot distinguish case aliases on a Windows drive."""
    if parent.is_symlink():
        raise ValueError(f"cannot extend through a symbolic link: {parent}")
    if parent.is_dir():
        for path in parent.iterdir():
            if path.name.casefold() == name.casefold() and path.name != name:
                raise ValueError(f"use the exact existing spelling: {path}")


def extend(root, args, quiet=False):
    named = args.area not in {"data", "configs"}
    if named != (args.name is not None):
        raise ValueError("experiment, method, output, model, and features each take one name; data and configs take none")
    if args.condition and args.area not in {"output", "features"}:
        raise ValueError("--condition applies only to output or features")
    if args.area in {"model", "features"} and not MODEL_ID.fullmatch(args.name):
        raise ValueError("use a model ID in <short-name>-M<number> form, for example llama-M1")
    if args.area == "method" and args.name.casefold() == "mainline.md":
        raise ValueError("Mainline documents belong exclusively in Explore.")
    if args.module and args.area != "output":
        raise ValueError("--module applies only to output")
    if args.area in {"experiment", "output"}:
        if args.name.casefold() in historical_names(root):
            raise ValueError("Historical experiment names are reserved")
        for parent in ("experiments", "outputs"):
            check_spelling(root / parent, args.name)
        archive = root / ".archive"
        if archive.is_symlink() or (archive.exists() and not archive.is_dir()):
            raise ValueError("check the project archive directory")
        if archive.exists() and any(p.name.casefold() == args.name.casefold() for p in archive.iterdir()):
            raise ValueError("an archived experiment reserves this name")
        experiment = root / "experiments" / args.name
        if args.area == "experiment" and not experiment.exists() and (
            not re.fullmatch(r"\w[\w -]*", args.name) or args.name.startswith("__") or args.name.endswith(" ")
        ):
            raise ValueError("Use letters, numbers, underscores, spaces or hyphens for a tmux-compatible experiment name")
        output = root / "outputs" / args.name
        if args.area == "output" and not experiment.is_dir():
            raise ValueError("create the matching experiment first with extend experiment NAME")
        # Unit-cohesive 1:1 mirror: create experiments/<name> and outputs/<name>.
        # Optional --module (e.g. raw) and --condition create nested folders on demand.
        targets = [experiment, output]
        target = experiment if args.area == "experiment" else output
        if args.module:
            target = output / args.module
            targets.append(target)
        if args.condition:
            if args.condition.casefold() in (*MODULES,"venv","node_modules") or args.condition.startswith(("__", "~")):
                raise ValueError("Use a direct subexperiment name, not an output module")
            targets.append(experiment / component(args.condition))
            target = target / args.condition
            targets.append(target)
        for path in targets:
            current = root
            for part in path.relative_to(root).parts:
                check_spelling(current, part)
                current /= part
                if current.is_symlink() or (current.exists() and not current.is_dir()):
                    raise ValueError(f"not a regular directory: {current}")
        created = False
        for path in targets:
            if path == experiment and args.area == "experiment":
                try:
                    path.mkdir(parents=True)
                    created = True
                except FileExistsError:
                    if not path.is_dir() or path.is_symlink():
                        raise
            else:
                path.mkdir(exist_ok=True, parents=True)
        if created and root == Path.cwd() and globals().get("_layout_actor"):
            activity_receipt(_layout_actor, "create", "e:" + args.name)
        if not quiet:
            print(target.relative_to(root))
        return
    if args.area in {"model", "features"}:
        check_spelling(root / "models", args.name)
    parts = [AREAS[args.area]]
    if named:
        parts.append(args.name)
    if args.area == "features":
        parts.append("features")
    if args.condition:
        parts.append(args.condition)

    target = root
    for part in parts:
        target = target / part
        if target.is_symlink():
            raise ValueError(f"cannot extend through a symbolic link: {target}")
        target.mkdir(exist_ok=True)
    print(target.relative_to(root))


def ensure_layout(root, name):
    """Never infer a new experiment from a write or run."""
    extend(root, argparse.Namespace(area="output", name=component(name), module=None, condition=None), quiet=True)


def _valid_archive_members(entry):
    names = {p.name for p in entry.iterdir()}
    if names not in ({"code", "outputs"}, {"code", "fig", "tab", "report"}):
        return False
    return not any(p.is_symlink() or not p.is_dir() for p in entry.iterdir())


def audit(root, findings=None):
    def issue(path, reason):
        if findings is None:
            print(f"{path}  [{reason}]")
        else:
            findings.append({"path": str(path), "reason": reason})

    def raise_error(error):
        raise error

    count = 0

    def folders(folder):
        if not folder.is_dir() or folder.is_symlink():
            return set()
        return {
            p.name
            for p in folder.iterdir()
            if p.is_dir() and not p.is_symlink() and p.name not in CACHES | SKIP
        }

    experiments = folders(root / "experiments")
    outputs = folders(root / "outputs")
    frozen = historical_names(root)
    for group, names in (("experiments", experiments), ("outputs", outputs), ("models", folders(root / "models"))):
        seen = {}
        for name in sorted(names):
            other = seen.setdefault(name.casefold(), name)
            if other != name:
                issue(f"{group}/{name}/", f"case conflict with {group}/{other}/")
                count += 1
    archive = root / ".archive"
    if archive.is_symlink() or (archive.exists() and not archive.is_dir()):
        issue(".archive", "invalid archive root")
        count += 1
    elif archive.exists():
        active = {n.casefold() for n in experiments | outputs}
        for entry in sorted(archive.iterdir()):
            if (
                entry.name.startswith(".")
                or entry.is_symlink()
                or not entry.is_dir()
                or entry.name.casefold() in active
                or not _valid_archive_members(entry)
            ):
                issue(f".archive/{entry.name}/", "check archive structure or name conflict")
                count += 1
    # Historical trees stay in place. Never recommend repairing them as active work.
    experiments = {name for name in experiments if name.casefold() not in frozen}
    outputs = {name for name in outputs if name.casefold() not in frozen}
    for name in sorted(experiments - outputs):
        issue(f"outputs/{name}/", "missing experiment output tree")
        count += 1
    for name in sorted(outputs - experiments):
        issue(f"outputs/{name}/", "no matching experiment")
        count += 1
    for legacy in ("figures", "output"):
        if (root / legacy).exists():
            issue(f"{legacy}/", "move results to outputs/<experiment>/")
            count += 1
    for parent, dirs, files in os.walk(root, onerror=raise_error):
        here = Path(parent)
        relative = here.relative_to(root)
        descend = []
        for name in sorted(dirs):
            if here == root and name in (".archive", ".explore"):
                continue
            if relative in (Path("experiments"), Path("outputs")) and name.casefold() in frozen:
                continue
            if name.casefold() in FORBIDDEN or (not (here / name).is_symlink() and (here / name / "pyvenv.cfg").is_file()):
                issue(f"{relative / name}/", "keep environments, runtime and archives outside the project")
                count += 1
                continue
            if relative == Path("experiments") and name.startswith((".", "__")) and name not in CACHES | SKIP:
                issue(f"{relative / name}/", "hidden or internal directory cannot define an experiment")
                count += 1
                continue
            if (here / name).is_symlink() and (
                relative.parts[:1] == ("outputs",)
                or relative == Path("experiments")
                or relative / name in (Path("outputs"), Path("experiments"))
            ):
                issue(f"{relative / name}/", "symbolic links cannot define output units")
                count += 1
                continue
            if name in SKIP or (here / name).is_symlink():
                continue
            if name in CACHES:
                issue(f"{relative / name}/", "generated cache or notebook checkpoints")
                count += 1
            else:
                if relative == Path("models") and not MODEL_ID.fullmatch(name):
                    issue(f"{relative / name}/", "expected a <short-name>-M<number> model directory")
                    count += 1
                if relative.parts[:1] == ("outputs",) and name == "features":
                    issue(f"{relative / name}/", "review reusable features for storage with their model")
                    count += 1
                descend.append(name)
        dirs[:] = descend
        in_raw = relative.parts[:1] == ("outputs",) and any(p.casefold() == "raw" for p in relative.parts[2:])
        if relative.parts[:1] == ("outputs",) and not in_raw and sum(name.endswith(".json") for name in files) >= 32:
            issue(f"{relative}/", "review JSON fan-out for consolidation or raw/ isolation")
            count += 1
        for name in sorted(files):
            path = relative / name
            in_path_raw = path.parts[0] == "outputs" and any(p.casefold() == "raw" for p in path.parts[2:-1])
            if (here / name).is_symlink():
                if path.parts[0] == "outputs":
                    issue(f"{path}", "linked files cannot be synced")
                    count += 1
                continue
            if name in {".DS_Store", "Thumbs.db", "desktop.ini"}:
                reason = "operating system metadata"
            elif name.endswith((".lock", ".pid", ".tmp", ".partial")):
                reason = "review transient or coordination file for storage outside the project"
            elif name.endswith(("~", ".bak", ".orig", ".swp", ".swo", ".rej")):
                reason = "possible editor, backup, or patch artifact"
            elif relative == Path("experiments") and name != "__init__.py":
                reason = "place experiment-specific files inside the owning experiment"
            elif relative == Path("models"):
                reason = "review model files for placement in a numbered model directory"
            elif path.parts[0] == "outputs" and path.suffix.lower() in MODEL_ARTIFACTS:
                reason = "review model artifacts or arrays for storage with their model"
            elif path.parts[0] == "outputs" and len(path.parts) < 3:
                reason = "result must be inside outputs/<experiment>/"
            elif in_path_raw and path.suffix.lower() in FIGURES:
                reason = "review rendered figures in raw/ for placement in outputs/<experiment>/"
            elif path.parts[0] == "outputs" and not in_path_raw and path.suffix.lower() in {".sqlite", ".sqlite3", ".db", ".log"}:
                reason = "isolate databases and raw run logs inside raw/"
            elif path.parts[0] == "experiments" and path.suffix.lower() in MODEL_ARTIFACTS:
                reason = "review model state and reusable tensors for placement in models/<model-id>/"
            elif path.parts[0] == "experiments" and (
                name == "report.md"
                or path.suffix.lower() in FIGURES
                or path.suffix.lower() in {".sqlite", ".sqlite3"}
                or (path.suffix.lower() == ".csv" and re.search(r"(^|[-_ ])(table|summary|ablation)([-_ .]|$)", name.lower()))
                or (path.suffix.lower() in {".json", ".jsonl"} and re.search(r"^(metrics|observations|records|results)([-_.]|$)", name.lower()))
            ):
                reason = "review the artifact for placement in outputs/<experiment>/"
            else:
                continue
            issue(f"{path}", f"{reason}")
            count += 1
    if findings is None:
        print(f"{count} candidate(s) for review.")
    return 1 if count else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd(), help="existing project root (default: current directory)")
    commands = parser.add_subparsers(dest="command", required=True)
    add = commands.add_parser("extend", help="create only the selected directory and its parents")
    add.add_argument("area", choices=AREAS)
    add.add_argument("name", nargs="?", type=component, help="experiment name, method name, or model ID")
    add.add_argument("--module", choices=MODULES, help="optional subfolder such as raw")
    add.add_argument("--condition", type=component, help="subexperiment or condition inside outputs/<experiment>/ or model features")
    commands.add_parser("audit", help="list possible surplus files without changing the project")
    commands.add_parser("inspect", help="read-only structured findings")
    commands.add_parser("ensure", help="complete an existing experiment before writing or running").add_argument("name", type=component)
    args = parser.parse_args()
    try:
        root = args.root.resolve(strict=True)
        if not root.is_dir():
            raise ValueError("the project root must be a directory")
        if args.command == "extend":
            extend(root, args)
            return 0
        if args.command == "ensure":
            ensure_layout(root, args.name)
            return 0
        if args.command == "inspect":
            items = []
            audit(root, items)
            print(json.dumps({"issues": items}))
            return 0
        return audit(root)
    except (OSError, ValueError) as exc:
        print(f"layout: {exc}", file=os.sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
