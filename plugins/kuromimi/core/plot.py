import base64
import io
import shlex
import subprocess
import tarfile

from . import server as conn


def receipt_source():
    # check_access has already verified this device for the selected workspace.
    import inspect
    from .publication import identity
    from .watch_outputs import activity_receipt
    return inspect.getsource(activity_receipt)+"\n_layout_actor="+repr(identity())+"\n"


def run_companion(args):
    package = conn.PACKAGE
    python = shlex.quote(args.python)
    if args.action == "layout":
        payload = (package / "core/layout.py").read_bytes()
        if args.arguments[:2]==["extend","experiment"]:
            payload = receipt_source().encode()+payload
        command = "exec " + python + " - " + shlex.join(args.arguments)
    else:
        resources = {
            "scripts/cube_plot.py": "core/cube_plot.py",
            "scripts/check_palette.py": "core/check_palette.py",
            "skills/cube-plot-style/references/palette.json": "skills/cube-plot-style/references/palette.json",
        }
        with io.BytesIO() as buffer:
            with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
                for item, source in resources.items():
                    archive.add(package / source, arcname=item, recursive=False)
            payload = base64.b64encode(buffer.getvalue())
        script = (
            '"$stage/scripts/check_palette.py"'
            if args.action == "check-figure"
            else shlex.quote(args.script)
        )
        command = (
            """set -eo pipefail
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
base64 -d | tar -xz -C "$stage"
export PYTHONPATH="$stage/scripts:$HOME/.local/share/kuromimi/python${PYTHONPATH:+:$PYTHONPATH}"
"""
            + python
            + " -- "
            + script
            + " "
            + shlex.join(args.arguments)
        )
    return subprocess.run(conn.ssh_args() + [conn.remote_command(command)], input=payload).returncode
