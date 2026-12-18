"""Load a trusted team's non-secret connection settings during installation."""

import base64
import json
import re
import subprocess
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile

from core import api, server as conn, workspace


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


def verify(root, name, profile, config, host_line):
    # Use an isolated SSH configuration. Do not enroll machines or edit the remote registry.
    original = conn.ROOT, conn.CONFIG, conn.SERVERS
    try:
        with tempfile.TemporaryDirectory(dir=root) as temp:
            location = Path(temp)
            conn.ROOT, conn.CONFIG, conn.SERVERS = location, location / "private/ssh_config", {name:profile}
            (location / "private").mkdir()
            (location / "config").mkdir()
            (location / "private/known_hosts").write_text(host_line + "\n", encoding="utf-8")
            conn.write_ssh_config()
            scope = dict(server=name, workspace=config["workspace"])
            status = api.call("workspace_status", scope)
            if status["workspace"] != scope["workspace"] or status["id"] != config["id"]:
                raise ValueError("The workspace path or registration does not match the team configuration.")
            if config["environment"] not in status["environments"]:
                raise ValueError("Check the selected Python environment.")
            # The probe has no publication identity. Pending users may verify
            # the registered workspace but must not read any terminal content.
            descriptor = location / "config" / ("sync-" + name + ".json")
            if descriptor.exists():
                return json.loads(descriptor.read_text(encoding="utf-8"))
            return None
    finally:
        conn.ROOT, conn.CONFIG, conn.SERVERS = original


def apply_profile(root, path, identity, *, expected=None):
    if root.resolve() != conn.ROOT:
        raise ValueError("KUROMIMI_HOME must match the install destination.")
    config = manifest(path)
    name, profile = config["server"], config["profile"]
    existing = conn.SERVERS.get(name, {})
    upgrade=bool(expected and existing.get("transport")=="shared" and
                 existing.get("workspace")==config["workspace"] and existing.get("id")==config["id"])
    if not upgrade and existing and any(existing.get(k) != v for k, v in profile.items()):
        raise ValueError("A different connection already uses this server name. Existing settings preserved.")
    profile["identity_file"] = local_identity(root, existing, identity)
    addr = profile["host"] if profile["port"] == 22 else "[{}]:{}".format(profile["host"], profile["port"])
    known = root / "private/known_hosts"
    if known.is_symlink():
        raise ValueError("Cannot use a linked host file.")
    host_line = addr + " " + config["host_key"]
    keys = known.read_text(encoding="utf-8") if known.exists() else ""
    if keys:
        scan = subprocess.run(["ssh-keygen", "-F", addr, "-f", str(known)], capture_output=True, text=True)
        if scan.returncode not in (0, 1):
            raise ValueError("Cannot verify saved SSH hosts.")
        for line in scan.stdout.splitlines():
            parts = line.split()
            if parts and parts[0] == "@revoked":
                raise ValueError("A saved host key is revoked. Contact the server administrator.")
            if len(parts) >= 3 and parts[1] == "ssh-ed25519" and " ".join(parts[1:3]) != config["host_key"]:
                raise ValueError("Host key conflict. Existing trust settings preserved.")
    try:
        service = verify(root, name, profile, config, host_line)
    except ValueError as exc:
        if "permission denied (publickey" in str(exc).lower():
            raise ValueError("Check --identity and SSH public-key authorization on each hop. "
                             "Unlock a passphrase-protected key in your local SSH agent first.") from exc
        raise
    if expected and (not service or any(service.get(k)!=v for k,v in expected.items())):
        raise ValueError("SSH workspace does not match the invitation.")
    merged = dict(profile) if upgrade else {**existing, **profile}
    merged.pop("monitor_port", None)
    conn.SERVERS[name] = merged
    conn.select_server(name, config["workspace"])
    conn.setup(quiet=True)
    if host_line not in keys.splitlines():
        conn.write_private(known, keys + ("" if not keys or keys.endswith("\n") else "\n") + host_line + "\n")
    if profile["transport"] == "windows-wsl":
        conn.editor_host()
    from core.sync import transfer_lock
    with transfer_lock(root):
        servers=json.loads((root/"config/servers.json").read_bytes())
        if servers.get(name,{})!=existing:
            raise ValueError("Server configuration changed. Retry.")
        conn.SERVERS={**servers,name:merged}
        conn.write_private(root / "config/servers.json", json.dumps(conn.SERVERS, indent=2) + "\n")
        conn.write_ssh_config()
    api.save_environment(config["workspace"], config["environment"])
    workspace.save_selection(config["workspace"])
    if service:
        from core.transport import enroll
        enroll(name, config["workspace"], config["id"], service)
    from core.publication import identity as device_identity
    device_identity(True)
    if expected:
        return
    status = api.call("workspace_status", dict(server=name, workspace=config["workspace"]))
    print("Verified SSH workspace:", name, config["id"], config["environment"])
    if status.get("role") == "pending":
        print("Pending approval. Open KuroMimi > Explore > Local public key.")
        print("Share only that public key with the workspace administrator. Refresh after approval.")
    elif status.get("isAdmin") or status.get("role") in ("read","experiment","full"):
        summary = api.call("monitor_frame", dict(server=name, workspace=config["workspace"]))
        if summary["id"] != config["id"] or not summary["connected"]:
            raise ValueError("Check SSH monitoring.")
        print("Verified SSH monitoring.")
