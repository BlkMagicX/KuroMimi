import base64
import datetime
import json
import os
import shlex
import subprocess
import sys
import uuid
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent.parent
ROOT = Path(os.environ.get("KUROMIMI_HOME", Path.home() / "kuromimi")).expanduser().resolve()
ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
CLIENT = "antigravity" if (PACKAGE / "mcp_config.json").is_file() else "codex"
CONVERSATIONS = ROOT / "conversations" / CLIENT
for directory in ("config", "private", "cache", "workspaces", "conversations"):
    path = ROOT / directory
    if path.is_symlink():
        raise ValueError("Linked data directory")
    path.mkdir(exist_ok=True, mode=0o700)


def attach_preferences(db):
    path = ROOT / "config/preferences.sqlite3"
    if path.is_symlink():
        raise ValueError("Linked preferences database")
    db.execute("ATTACH DATABASE ? AS shared", (str(path),))
    db.execute("""CREATE TABLE IF NOT EXISTS shared.experiment_pins (
        server TEXT, workspace TEXT, kind TEXT CHECK(kind='experiment'), target TEXT,
        UNIQUE(server,workspace,kind,target))""")


if not (ROOT / "config/servers.json").exists():
    (ROOT / "config/servers.json").write_text("{}\n")
SERVERS = json.loads((ROOT / "config/servers.json").read_text(encoding="utf-8"))
STATE_PATH = ROOT / "config/state.json"
STATE = json.loads(STATE_PATH.read_text(encoding="utf-8")) if STATE_PATH.exists() else {}
PROFILE = {}
KEY = None
SERVER = None
CONFIG = ROOT / "private/ssh_config"


def ps_command(script):
    encoded = base64.b64encode(script.encode("utf-16le")).decode("ascii")
    return "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand " + encoded


def ssh_args(interactive=False, fresh=False):
    args = ["ssh", "-F", str(CONFIG)]
    if fresh and os.name != "nt":
        args += ["-S", "none", "-o", "ControlMaster=no"]
    args += ["-o", "BatchMode=" + ("no" if interactive else "yes")]
    return args + [PROFILE["alias"]]


def remote_command(script, project=True, *, direct=False):
    # Pass only a quote-free base64 launcher through Windows PowerShell's
    # legacy native argument conversion. The decoded source stays in WSL.
    encoded = base64.b64encode(script.encode("utf-8")).decode("ascii")
    launcher = "exec bash <(printf %s " + encoded + "|base64 -d)"
    cwd = PROFILE["project"] if project else "/"
    if direct or PROFILE.get("transport") == "linux":
        return "bash -lc " + shlex.quote("cd -- " + shlex.quote(cwd) + " && " + launcher)

    def quote_ps(value):
        return "'" + value.replace("'", "''") + "'"

    ps = "$ErrorActionPreference = 'Stop'; & wsl.exe --distribution {} --user {} --cd {} --exec bash -lc {}; exit $LASTEXITCODE".format(
        quote_ps(PROFILE["distribution"]),
        quote_ps(PROFILE["linux_user"]),
        quote_ps(cwd),
        quote_ps(launcher),
    )
    command = ps_command(ps)
    if len(command) > 7600:
        raise ValueError(
            "Command exceeds the Windows length limit. Upload the script with write and execute it with run."
        )
    return command


def remote(script, project=True, capture=False, fresh=False):
    argv = ssh_args(fresh=fresh)
    # The permission preflight already used the verified WSL host. Reuse its
    # multiplexed connection for project commands, including stdin writes.
    if (project and not fresh and PROFILE.get("transport", "windows-wsl") == "windows-wsl"
            and (ROOT / "private/vscode" / (SERVER + ".conf")).is_file()):
        argv[-1] = "kuromimi-wsl." + SERVER
        command = remote_command(script, project, direct=True)
    else:
        command = remote_command(script, project)
    return subprocess.run(
        argv + [command],
        capture_output=capture,
        text=capture,
        **({"encoding": "utf-8", "errors": "replace"} if capture else {}),
    )


def select_server(name, workspace=None):
    global PROFILE, KEY, SERVER
    if name not in SERVERS:
        raise ValueError("Unknown server. Check servers.json: " + str(name))
    import re

    if not re.fullmatch(r"[A-Za-z0-9_-]+", name):
        raise ValueError("Server names may contain only letters, digits, underscores, and hyphens.")
    SERVER = name
    PROFILE = dict(SERVERS[name])
    PROFILE["alias"] = "kuromimi-" + name
    PROFILE["project"] = (
        workspace or (STATE.get("workspace") if STATE.get("server") == name else "/") or "/"
    )
    if not PROFILE["project"].startswith("/"):
        raise ValueError(
            "--workspace requires an absolute Linux path. Use the use command to convert a Windows path."
        )
    raw_key = Path(PROFILE.get("identity_file", "private/id_ed25519")).expanduser()
    KEY = raw_key if raw_key.is_absolute() else ROOT / raw_key
    if PROFILE.get("transport", "windows-wsl") not in ("windows-wsl", "linux", "shared"):
        raise ValueError("Transport must be windows-wsl or linux.")


def setup(quiet=False):
    if PROFILE.get("transport")=="shared":
        raise ValueError("此连接仅支持查看与同步。")
    (ROOT / "private").mkdir(mode=0o700, exist_ok=True)
    ROOT.chmod(0o700)
    (ROOT / "private").chmod(0o700)
    # Only generate the managed default key. A custom key path must already exist.
    managed = ROOT / "private/id_ed25519"
    if os.name == "nt" and not managed.exists():
        # Windows OpenSSH needs ACLs; chmod does not secure Windows private keys.
        ps = "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"
        sid = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-Command", ps], text=True
        ).strip()
        subprocess.run(
            [
                "icacls.exe",
                str(ROOT / "private"),
                "/inheritance:r",
                "/grant:r",
                "*" + sid + ":(OI)(CI)F",
                "*S-1-5-18:(OI)(CI)F",
            ],
            check=True,
        )
    if not managed.exists() and (not SERVERS or any(not v.get("identity_file") for v in SERVERS.values())):
        subprocess.run(
            ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "kuromimi", "-f", str(managed)], check=True
        )
    if managed.exists():
        managed.chmod(0o600)
    known = ROOT / "private/known_hosts"
    known.touch(exist_ok=True)
    known.chmod(0o600)
    write_ssh_config()
    sshdir = Path.home() / ".ssh"
    sshdir.mkdir(mode=0o700, exist_ok=True)
    global_config = sshdir / "config"
    current = global_config.read_text(encoding="utf-8") if global_config.exists() else ""
    include = 'Include "{}"'.format(CONFIG.as_posix())
    if include not in current.splitlines():
        if global_config.exists():
            backup = (
                ROOT
                / "private"
                / ("ssh-config.before-" + datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
            )
            backup.write_text(current, encoding="utf-8")
            backup.chmod(0o600)
        global_config.write_text(include + "\n\n" + current, encoding="utf-8")
        global_config.chmod(0o600)
    if not quiet:
        print("Configuration loaded from " + str(ROOT / "config/servers.json"))


def write_ssh_config():
    known = ROOT / "private/known_hosts"
    sockets = ROOT / "private/vscode"
    sockets.mkdir(exist_ok=True, mode=0o700)
    multiplex = (
        ""
        if os.name == "nt" or len(os.fsencode(sockets)) > 52
        else (
            "ControlMaster auto\n    ControlPersist 120\n    ControlPath \""
            + (sockets / "%C").as_posix()
            + "\""
        )
    )
    lines = [
        "# Generated from servers.json. Do not edit this file.",
        'Include "{}"'.format((sockets / "*.conf").as_posix()),
    ]
    import re

    for name, profile in SERVERS.items():
        if profile.get("transport")=="shared":
            continue
        if not re.fullmatch(r"[A-Za-z0-9_-]+", name):
            raise ValueError("Invalid server name: " + name)
        key = Path(profile.get("identity_file", "private/id_ed25519")).expanduser()
        if not key.is_absolute():
            key = ROOT / key
        for value in (profile["host"], profile["user"], str(key), str(ROOT)):
            if any(c in str(value) for c in ("\n", "\r", '"')):
                raise ValueError("SSH configuration values cannot contain newlines or double quotes.")
        port = int(profile.get("port", 22))
        if not 1 <= port <= 65535:
            raise ValueError("Invalid SSH port.")
        mux = multiplex if profile.get("transport") == "linux" else ("" if os.name == "nt" else "ControlMaster no")
        lines.append(f'''Host kuromimi-{name}
    HostName "{profile["host"]}"
    User "{profile["user"]}"
    Port {port}
    IdentityFile "{key.as_posix()}"
    IdentitiesOnly yes
    UserKnownHostsFile "{known.as_posix()}"
    StrictHostKeyChecking ask
    ConnectTimeout 10
    ServerAliveInterval 30
    ServerAliveCountMax 3
    {mux}
    ForwardAgent no
''')
    generated = "\n".join(lines)
    if not CONFIG.exists() or CONFIG.read_text(encoding="utf-8") != generated:
        temp = ROOT / (".ssh-config-" + uuid.uuid4().hex + ".tmp")
        temp.write_text(generated, encoding="utf-8")
        temp.chmod(0o600)
        temp.replace(CONFIG)


def authorize_wsl():
    if PROFILE.get("transport") == "linux":
        raise ValueError("Use bootstrap for a direct Linux connection.")
    pub = Path(str(KEY) + ".pub")
    key = (
        pub.read_text(encoding="utf-8")
        if pub.exists()
        else subprocess.check_output(["ssh-keygen", "-y", "-f", str(KEY)], text=True)
    ).split()
    if len(key) < 2:
        raise ValueError("Invalid public key")
    script = """set -eu
umask 077
cd "$HOME"
mkdir -p .ssh
touch .ssh/authorized_keys
chmod 700 .ssh
chmod 600 .ssh/authorized_keys
if ! grep -Fqw -- KEY_BLOB .ssh/authorized_keys; then
    printf '\\n%s\\n' KEY_LINE >> .ssh/authorized_keys
fi
printf 'authorized_user=%s\\n' "$(id -un)"
""".replace("KEY_BLOB", shlex.quote(key[1])).replace("KEY_LINE", shlex.quote(" ".join(key[:2])))
    return remote(script, project=False).returncode


def write_private(path, text):
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    temp = path.with_name("." + uuid.uuid4().hex + ".tmp")
    temp.write_text(text, encoding="utf-8")
    temp.chmod(0o600)
    temp.replace(path)


def editor_host():
    if PROFILE.get("transport") == "linux":
        return PROFILE["alias"]
    # Keep wsl.exe attached for the lifetime of SSH, including cold starts.
    result = remote(
        "set -e; command -v nc >/dev/null; cat /etc/ssh/ssh_host_ed25519_key.pub",
        project=False,
        capture=True,
    )
    if result.returncode:
        raise ValueError("Check nc and the SSH host public key in WSL. " + result.stderr.strip())
    keyline = result.stdout.strip().splitlines()[-1]
    port = int(PROFILE.get("wsl_ssh_port", 22))
    user = PROFILE["linux_user"]
    distro = PROFILE["distribution"]
    import re

    if not 1 <= port <= 65535 or not all(
        re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*", v) for v in (user, distro)
    ):
        raise ValueError("Check distribution, linux_user, and wsl_ssh_port.")
    kind, key = keyline.split()[:2]
    if kind != "ssh-ed25519":
        raise ValueError("Unexpected WSL SSH host public key format.")
    base64.b64decode(key, validate=True)
    alias = "kuromimi-wsl." + SERVER
    directory = ROOT / "private" / "vscode"
    directory.mkdir(exist_ok=True, mode=0o700)
    known = directory / (SERVER + ".hosts")
    write_private(known, f"{alias} {kind} {key}\n")
    multiplex = (
        ""
        if os.name == "nt" or len(os.fsencode(directory)) > 52
        else (
            'ControlMaster auto\n    ControlPersist 120\n    ControlPath "'
            + (directory / "%C").as_posix()
            + '"'
        )
    )
    write_private(
        directory / (SERVER + ".conf"),
        f'''Host {alias}
    HostName 127.0.0.1
    User {user}
    Port {port}
    ProxyCommand ssh -T -F "{CONFIG.as_posix()}" -o BatchMode=yes {PROFILE["alias"]} wsl.exe -d {distro} -u {user} --exec nc 127.0.0.1 {port}
    IdentityFile "{KEY.as_posix()}"
    IdentitiesOnly yes
    BatchMode yes
    ForwardAgent no
    HostKeyAlias {alias}
    UserKnownHostsFile "{known.as_posix()}"
    StrictHostKeyChecking yes
    ConnectTimeout 45
    ServerAliveInterval 30
    {multiplex}
''',
    )
    return alias


def doctor():
    script = """set -e
printf 'distribution=%s\\n' "$WSL_DISTRO_NAME"
printf 'linux_user=%s\\n' "$(id -un)"
printf 'kernel=%s\\n' "$(uname -r)"
printf 'project=%s\\n' "$PWD"
test -d . && test -r . && test -x .
if test -w .; then echo project_access=read-write; else echo project_access=read-only; fi
if git rev-parse --show-toplevel >/dev/null 2>&1; then
  printf 'git_root=%s\\n' "$(git rev-parse --show-toplevel)"
fi
for tool in git python3 node npm nvidia-smi tmux; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf 'tool_%s=%s\\n' "$tool" "$(command -v "$tool")"
  fi
done
if test "$(cat /proc/1/comm)" = systemd && test -n "$WSL_DISTRO_NAME"; then
  timeout 8s systemctl is-active --quiet dbus.service
  timeout 8s systemctl --user is-active --quiet default.target
  test -S "$XDG_RUNTIME_DIR/bus"
  printf 'systemd_system_bus=ready\\n'
  printf 'systemd_user_session=ready\\n'
fi
printf 'kuromimi_check=ok\\n'
"""
    result = remote(script, capture=True, fresh=True)
    if result.stdout:
        print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)
    verified = result.returncode == 0 and "kuromimi_check=ok" in result.stdout.splitlines()
    if not verified and result.returncode == 0:
        print("The WSL check did not return its completion marker.", file=sys.stderr)
    status = {
        "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "verified": verified,
        "profile": PROFILE,
        "output": result.stdout,
        "error": result.stderr,
    }
    (ROOT / "config/status.json").write_text(
        json.dumps(status, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (ROOT / "config/status.json").chmod(0o600)
    return 0 if verified else (result.returncode or 2)


def bootstrap():
    from .workspace import choose_workspace

    # Try a new public-key connection first, never mistake a password-authenticated
    # multiplexed connection for a successful key authentication check.
    probe = subprocess.run(
        ssh_args(fresh=True) + ["echo kuromimi-key-ok"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if probe.returncode != 0:
        if not sys.stdin.isatty():
            print(
                'Run this in a local terminal: python -X utf8 "'
                + str(PACKAGE / "cli.py")
                + '" --server '
                + SERVER
                + " bootstrap",
                file=sys.stderr,
            )
            return 2
        print(
            "First-time authorization: enter the server password at the SSH prompt. It is not saved in configuration.",
            flush=True,
        )
        public_file = Path(str(KEY) + ".pub")
        if not public_file.exists():
            result = subprocess.run(
                ["ssh-keygen", "-y", "-f", str(KEY)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=True,
            )
            public_file.write_text(result.stdout, encoding="utf-8")
        public_key = public_file.read_text(encoding="utf-8").strip()
        if PROFILE.get("transport") == "linux":
            script = (
                "umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; key="
                + shlex.quote(public_key)
                + '; grep -qxF -- "$key" ~/.ssh/authorized_keys || printf "%s\\n" "$key" >> ~/.ssh/authorized_keys'
            )
            result = subprocess.run(ssh_args(interactive=True, fresh=True) + [script])
            return result.returncode or choose_workspace("~") or doctor()
        installer = (
            (PACKAGE / "assets/server-authorize.ps1")
            .read_text(encoding="utf-8")
            .replace("__PUBLIC_KEY__", public_key)
        )
        # Keep the command line short. SSH reads passwords from /dev/tty, while
        # PowerShell reads the authorization script from its standard input.
        loader = "& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))"
        result = subprocess.run(
            ssh_args(interactive=True, fresh=True) + [ps_command(loader)],
            input=installer.encode("utf-8"),
        )
        if result.returncode:
            return result.returncode
    code = choose_workspace("~") if STATE.get("server") != SERVER or not STATE.get("workspace") else 0
    code = code or doctor()
    if code == 0:
        print("Key-based SSH and remote workspace checks passed.")
    return code
