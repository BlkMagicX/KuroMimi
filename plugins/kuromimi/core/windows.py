"""Windows desktop integration for registered output folders."""
import base64
import json
import os
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path, PureWindowsPath


def validate_part(name):
    if (not name or name.startswith(".") or name.endswith((" ", "."))
            or PureWindowsPath(name).is_reserved()
            or any(c in '<>:"/\\|?*' or ord(c) < 32 for c in name)):
        raise ValueError("Windows 无法使用此文件名 " + repr(name))


def powershell(script, **data):
    env = dict(os.environ, **data)
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                    "$ErrorActionPreference='Stop';" + script], check=True,
                   capture_output=True, timeout=25, env=env)


def recycle(path):
    powershell("""
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:KUROMIMI_FOLDER,
  [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
  [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,
  [Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
""", KUROMIMI_FOLDER=str(path))


def flag(root, server, workspace):
    tag = base64.b32encode((server + "\n" + str(workspace)).encode()).decode().rstrip("=")
    return root / "private" / ("KuroMimi-" + tag + ".watch")


def schedule(root, server, workspace, disable):
    # Opt in per workspace only. Use the signed-in user's desktop session.
    marker = flag(root, server, workspace)
    if marker.is_symlink() or len(marker.name)>225:
        raise ValueError("请检查工作区路径长度或同步配置。")
    entries = [root / folder / "plugins/kuromimi/cli.py" for folder in ("clients/codex","clients/antigravity")]
    entry = next((p for p in entries if p.is_file()),entries[0])
    other = next(p for p in entries if p!=entry)
    cmd = [sys.executable, "-B", "-X", "utf8", str(entry),
           "--server", server, "--workspace", str(workspace), "sync", "--watch"]
    env = dict(KUROMIMI_TASK=marker.stem, KUROMIMI_PROGRAM=cmd[0],
               KUROMIMI_ARGUMENTS=subprocess.list2cmdline(cmd[1:]),
               KUROMIMI_OTHER=subprocess.list2cmdline(cmd[1:4]+[str(other)]+cmd[5:]))
    if disable:
        powershell("""
$t=Get-ScheduledTask -TaskName $env:KUROMIMI_TASK -ErrorAction SilentlyContinue
if($t){
 if($t.Description -ne 'KuroMimi output sync' -or $t.Actions.Arguments -notin @($env:KUROMIMI_ARGUMENTS,$env:KUROMIMI_OTHER)){throw 'Task mismatch'}
 Stop-ScheduledTask -InputObject $t
 Unregister-ScheduledTask -InputObject $t -Confirm:$false
}
""", **env)
        marker.unlink(missing_ok=True)
    else:
        powershell("""
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$a=New-ScheduledTaskAction -Execute $env:KUROMIMI_PROGRAM -Argument $env:KUROMIMI_ARGUMENTS
$t=New-ScheduledTaskTrigger -AtLogOn -User $user
$p=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$old=Get-ScheduledTask -TaskName $env:KUROMIMI_TASK -ErrorAction SilentlyContinue
if($old -and ($old.Description -ne 'KuroMimi output sync' -or $old.Actions.Arguments -notin @($env:KUROMIMI_ARGUMENTS,$env:KUROMIMI_OTHER))){throw 'Task mismatch'}
Register-ScheduledTask -TaskName $env:KUROMIMI_TASK -Description 'KuroMimi output sync' -Action $a -Principal $p -Trigger $t -Settings $s -Force | Out-Null
Start-ScheduledTask -TaskName $env:KUROMIMI_TASK
""", **env)
        marker.touch()


# Read only the files selected by the inventory. Revalidate registration and
# metadata before each transfer. The SSH stream carries no remote shell paths.
READER = """
import os, sys, json, shutil
from pathlib import Path
os.chdir(sys.argv[1])

def stream():
    key, entries = json.load(sys.stdin)
    if key != registration(): raise ValueError('Workspace changed')
    base = Path.cwd() / 'outputs'
    for item, meta in entries:
        p = base / item
        if not p.is_relative_to(base) or p.resolve(strict=True) != p or not p.is_file():
            raise ValueError('Invalid file')
        with p.open('rb') as f:
            st = os.fstat(f.fileno())
            if [st.st_size,st.st_mtime_ns,st.st_ctime_ns,st.st_ino] != meta:
                raise ValueError('File changed')
            shutil.copyfileobj(f,sys.stdout.buffer)
            if os.fstat(f.fileno()).st_ctime_ns != st.st_ctime_ns: raise ValueError('File changed')
stream()
"""


def download(ssh, host, workspace, key, dest, files, current):
    registry = Path(__file__).with_name("watch_outputs.py").read_text(encoding="utf-8").split("def directory(")[0]
    cmd = shlex.join(["python3","-IB","-c",registry+READER,str(workspace)])
    staged = []
    try:
        with subprocess.Popen(ssh+[host,cmd],stdin=subprocess.PIPE,stdout=subprocess.PIPE) as proc:
            try:
                proc.stdin.write(json.dumps([key,[(n,current[n]) for n in files]]).encode())
                proc.stdin.close()
                for name in files:
                    target = dest / name
                    remaining, modified = current[name][:2]
                    with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
                        staged.append((Path(f.name),target))
                        while remaining:
                            data = proc.stdout.read(min(1048576,remaining))
                            if not data:
                                raise ValueError("同步中断，原文件已保留。")
                            remaining -= len(data)
                            f.write(data)
                    os.utime(f.name, ns=(modified,modified))
                if proc.stdout.read(1) or proc.wait(timeout=30):
                    raise ValueError("远程文件已变化，请重新同步。")
            finally:
                if proc.poll() is None:
                    proc.kill()
        for source,target in staged:
            os.replace(source,target)
    finally:
        for source,_ in staged:
            source.unlink(missing_ok=True)
