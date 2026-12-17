import shlex
from pathlib import Path

from . import server as conn


def write_script(destination):
    if not destination or destination.startswith("/") or ".." in Path(destination).parts:
        raise ValueError("Use a path relative to the workspace without .. components.")
    if Path(destination).as_posix().casefold() == "core/mainline.md":
        raise ValueError("Use Explore for the mainline. Keep core/ for shared code.")
    target = shlex.quote(destination)
    # Resolve parents to prevent symlinks from silently writing outside the project.
    return """set -e
target={target}
project=$(pwd -P)
parent=$(realpath -e -- "$(dirname -- "$target")")
actual="$parent/$(basename -- "$target")"
case "${{actual,,}}" in */core/mainline.md|*/.explore/*|*/.explore) echo 'Protected user document' >&2; exit 2;; esac
case "$parent/" in "$project/"*) ;; *) echo 'Target is outside the workspace' >&2; exit 2;; esac
test ! -L "$target" || {{ echo 'Refusing to overwrite a symbolic link' >&2; exit 2; }}
if test -e .explore || test -L .explore; then
python3 -I -B -c 'import json,sys,pathlib
p=pathlib.Path(".explore")
if not p.is_dir() or p.is_symlink(): sys.exit("Invalid mainline root")
v=json.loads((p/"index.json").read_text())["versions"]
rel=pathlib.Path(sys.argv[1]).relative_to(pathlib.Path.cwd()).parts
if len(rel)>=2 and rel[0].casefold() in ("experiments","outputs") and any(
 rel[1].casefold()==name.casefold() for old in v[:-1] for name in old["experiments"]):
 sys.exit("Historical experiment is read-only")' "$actual"
fi
tmp=$(mktemp "$parent/.kuromimi-write.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp"
if test -f "$target"; then chmod --reference="$target" "$tmp"; else chmod 644 "$tmp"; fi
mv -f -- "$tmp" "$target"
""".format(target=target)


def read(args):
    path = shlex.quote(args.path)
    sliced = args.start is not None or args.lines is not None
    start = args.start if args.start is not None else 1
    lines = args.lines if args.lines is not None else 200
    if start < 1 or lines < 1:
        raise ValueError("Line start and count must be positive.")
    if args.raw and sliced:
        raise ValueError("Use --raw or line ranges separately.")
    if args.raw:
        return conn.remote(f"exec cat -- {path}").returncode
    binary_action = (
        "echo 'Use --raw to read a binary file.' >&2; exit 2" if sliced else 'exec cat -- "$path"'
    )
    return conn.remote(f'''path={path}
    if command -v file >/dev/null; then
      mime=$(file -bL --mime -- "$path") || exit 1
    elif LC_ALL=C od -An -v -N 8192 -tx1 < "$path" | grep -qw 00; then
      mime='charset=binary'
    else
      mime=text/plain
    fi
    case "$mime" in
      image/*|audio/*|video/*|application/pdf\\;*|*charset=binary) {binary_action} ;;
    esac
    exec sed -n '{start},{start + lines - 1}p' -- "$path"''').returncode
