import ipaddress
import shlex
import subprocess
import sys

from . import server as conn


def shell(args):
    if conn.PROFILE.get("transport") == "linux":
        command = "cd -- " + shlex.quote(conn.PROFILE["project"]) + " && exec bash -l"
        return subprocess.run(conn.ssh_args()[:-1] + ["-t", conn.PROFILE["alias"], command]).returncode
    command = conn.ps_command(
        "$ErrorActionPreference = 'Stop'; & wsl.exe --distribution {} --user {} --cd {}; exit $LASTEXITCODE".format(
            "'" + conn.PROFILE["distribution"].replace("'", "''") + "'",
            "'" + conn.PROFILE["linux_user"].replace("'", "''") + "'",
            "'" + conn.PROFILE["project"].replace("'", "''") + "'",
        )
    )
    return subprocess.run(conn.ssh_args()[:-1] + ["-t", conn.PROFILE["alias"], command]).returncode


def tunnel(args):
    if not (1 <= args.local_port <= 65535 and 1 <= args.remote_port <= 65535):
        raise ValueError("Port must be between 1 and 65535.")
    target = args.target_host or ("127.0.0.1" if conn.PROFILE.get("transport") == "linux" else None)
    if not target:
        result = conn.remote("hostname -I", project=False, capture=True)
        if result.returncode:
            print(result.stderr, end="", file=sys.stderr)
            return result.returncode
        addresses = []
        for item in result.stdout.split():
            try:
                addr = ipaddress.ip_address(item)
                if addr.version == 4 and not addr.is_loopback:
                    addresses.append(str(addr))
            except ValueError:
                continue
        if not addresses:
            raise ValueError("Could not detect a WSL IPv4 address. Specify --target-host.")
        target = addresses[0]
    if not target or any(c.isspace() for c in target) or ":" in target:
        raise ValueError("Use an IPv4 address or hostname for --target-host.")
    print(
        "Forwarding localhost:{} to {}:{}. Press Ctrl+C to stop.".format(
            args.local_port, target, args.remote_port
        ),
        flush=True,
    )
    return subprocess.run(
        conn.ssh_args()[:-1]
        + [
            "-N",
            "-o",
            "ExitOnForwardFailure=yes",
            "-L",
            "127.0.0.1:{}:{}:{}".format(args.local_port, target, args.remote_port),
            conn.PROFILE["alias"],
        ]
    ).returncode
