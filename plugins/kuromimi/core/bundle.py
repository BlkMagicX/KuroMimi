"""Export personal connection metadata separately from the portable package."""

import tarfile
from pathlib import Path

from .server import ROOT


def bundle(destination):
    output = Path(destination).expanduser().resolve()
    if ROOT in output.parents and ROOT / "exports" not in output.parents:
        raise ValueError("Use exports/ for local configuration archives")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(output, "w:gz") as archive:
        for p in [ROOT / "config/servers.json", ROOT / "private/known_hosts", *(ROOT / "references").glob("*.pub")]:
            if p.is_file() and not p.is_symlink():
                archive.add(p, arcname=str(Path("kuromimi") / p.relative_to(ROOT)), recursive=False)
    output.chmod(0o600)
    print("Personal connection metadata exported without private keys:", output)
    return 0
