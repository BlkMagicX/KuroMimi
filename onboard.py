import os, sys
"""Load a trusted team's non-secret connection settings during installation."""

import base64
import json
import re
import subprocess
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile




def manifest(path):
    if path.suffix.lower() == ".zip":
        try:
            with ZipFile(path) as archive:
                name = "KuroMimi-config.json"
                if archive.namelist().count(name) != 1 or archive.getinfo(name).file_size > 16384:
                    raise ValueError("Expected a single KuroMimi-config.json in the internal ZIP.")
                raw = archive.read(name)
        except BadZipFile as e:
            raise ValueError("Invalid internal ZIP.") from e
    else:
        if path.stat().st_size > 16384:
            raise ValueError("Configuration too large.")
        raw = path.read_bytes()
    data = json.loads(raw.decode("utf-8-sig"))
    if (not isinstance(data, dict) or set(data) != {"schema", "server", "profile", "workspace",
                                                    "id", "environment", "host_key"}
            or data["schema"] != "kuromimi/1"):
        raise ValueError("Expected a KuroMimi team configuration.")
    profile = data["profile"]
    if not isinstance(profile, dict) or profile.get("transport") not in ("linux", "windows-wsl"):
        raise ValueError("Unknown transport.")
    fields = {"transport", "host", "port", "user"}
    if profile["transport"] == "windows-wsl":
        fields |= {"distribution", "linux_user"}
    if (set(profile) != fields or type(profile["port"]) is not int or not 1 <= profile["port"] <= 65535
            or not all(isinstance(v, str) for k, v in {**data, **profile}.items()
                       if k not in ("profile", "port"))
            or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.:-]*", profile["host"])
            or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]*", data["server"])
            or not all(re.fullmatch(r"[\w][\w.-]*", profile[k]) for k in fields - {"transport","host","port"})
            or not re.fullmatch(r"[\w-]+", data["id"])
            or not re.fullmatch(r"[\w.-]+", data["environment"])):
        raise ValueError("Invalid connection settings.")
    folder = PurePosixPath(data["workspace"])
    if (not folder.is_absolute() or not folder.name or ".." in folder.parts
            or any(ord(c) < 32 for c in data["workspace"])):
        raise ValueError("Choose a registered absolute Linux project path.")
    key = data["host_key"]
    if (not re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]{68}", key)
            or not base64.b64decode(key.split()[1], validate=True).startswith(b"\0\0\0\x0bssh-ed25519\0\0\0 ")):
        raise ValueError("Invalid public server host key.")
    return data


def local_identity(root, existing, explicit):
    if explicit:
        key = explicit.expanduser().absolute()
    elif existing.get("identity_file"):
        key = root / Path(existing["identity_file"]).expanduser()
    else:
        key = root / "private/id_ed25519"
        if not key.exists():
            choices = [Path.home() / ".ssh" / n for n in ("id_ed25519", "id_rsa")]
            found = [p for p in choices if p.is_file()]
            if len(found) == 1:
                key = found[0]
    if not key.is_file() or key.suffix == ".pub":
        raise ValueError("Select your authorized local SSH identity with --identity PATH. "
                         "If not yet authorized, ask the administrator to register your public key.")
    return str(key)


def apply_profile(root, path, identity):
    config=manifest(path)
    profiles=json.loads((root/"config/servers.json").read_bytes())
    config["profile"]["identity_file"]=local_identity(root,profiles.get(config["server"],{}),identity)
    binary=Path(__file__).resolve().parent/"plugins/kuromimi"/("kuromimi-mcp.exe" if sys.platform=="win32" else "kuromimi-mcp")
    subprocess.run([str(binary),"--onboard"],input=json.dumps(config).encode(),check=True,
                   env={**os.environ,"KUROMIMI_HOME":str(root)})
