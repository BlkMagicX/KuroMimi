"""Native invitation receiver. Applying requires explicit user confirmation."""
import os
import plistlib
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def register(root,source):
    handler=root/"clients/join.py"
    if handler.is_symlink():
        raise ValueError("Linked URL receiver")
    shutil.copyfile(source/"join.py",handler)
    command=[sys.executable,"-I","-B",str(handler)]
    if sys.platform=="win32":
        import winreg
        pythonw=Path(sys.executable).with_name("pythonw.exe")
        if pythonw.exists():
            command[0]=str(pythonw)
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER,r"Software\Classes\kuromimi") as scheme:
            winreg.SetValueEx(scheme,"",0,winreg.REG_SZ,"URL:KuroMimi")
            winreg.SetValueEx(scheme,"URL Protocol",0,winreg.REG_SZ,"")
            with winreg.CreateKey(scheme,r"shell\open\command") as key:
                winreg.SetValueEx(key,"",0,winreg.REG_SZ,subprocess.list2cmdline(command)+' "%1"')
    elif sys.platform=="darwin":
        app=root/"clients/KuroMimi Join.app"
        if app.is_symlink():
            raise ValueError("Linked URL receiver")
        cmd=shlex.join(command).replace("\\","\\\\").replace('"','\\"')
        script='on open location u\n do shell script "' + cmd + ' " & quoted form of u\nend open location'
        subprocess.run(["osacompile","-o",str(app),"-e",script],check=True)
        path=app/"Contents/Info.plist"
        data=plistlib.loads(path.read_bytes())
        data.update(LSUIElement=True,CFBundleIdentifier="app.kuromimi.join",
                    CFBundleURLTypes=[dict(CFBundleURLName="KuroMimi",CFBundleURLSchemes=["kuromimi"])])
        path.write_bytes(plistlib.dumps(data))
        subprocess.run(["codesign","--force","--sign","-",str(app)],check=True)
        subprocess.run(["/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
                        "-f",str(app)],check=True)


def windows_host(root):
    import ctypes
    import winreg
    def registered(name):
        try:
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, name) as key:
                winreg.QueryValueEx(key,"URL Protocol")
            return True
        except OSError:
            return False
    def installed(client):
        return (root/"clients"/client/"plugins/kuromimi/server.py").is_file()
    targets={}
    if installed("codex"):
        # Store apps may register the scheme through their AppxManifest only.
        from urllib.parse import quote
        market = quote(str(root / "clients" / "codex" / ".agents/plugins/marketplace.json"), safe="")
        targets["codex"]="codex://plugins/kuromimi?marketplacePath=" + market
    if installed("antigravity"):
        if registered("antigravity"):
            targets["antigravity"]="antigravity://"
        else:
            for folder in (Path.home()/"AppData/Local/Programs",Path(os.environ.get("ProgramFiles",r"C:\Program Files"))):
                exe=folder/"Antigravity/Antigravity.exe"
                if exe.is_file():
                    targets["antigravity"]=str(exe)
                    break
    if not targets:
        ctypes.windll.user32.MessageBoxW(None,"请安装并打开桌面客户端，在 KuroMimi 设置中粘贴邀请。","KuroMimi",0x30)
        return None
    if len(targets)==1:
        return next(iter(targets.items()))
    # One receiver is shared by both installers. Only the selected app may consume this link.
    choice=ctypes.windll.user32.MessageBoxW(None,"使用 Codex 打开？\n选择「否」使用 Antigravity。","KuroMimi",0x23)
    if choice not in (6,7):
        return None
    client="codex" if choice==6 else "antigravity"
    return client,targets[client]


def windows_join(root, client, code):
    """Give an open panel first refusal, then offer the same confirmation in Windows."""
    import ctypes
    import hashlib
    import json
    import time
    import uuid

    def message(text, flags=0x40):
        return ctypes.windll.user32.MessageBoxW(None, text, "KuroMimi", flags | 0x10000)

    package = root / "clients" / client / "plugins/kuromimi"
    sys.path.insert(0, str(package))
    try:
        from core import invitations, panels
        if invitations.ROOT != root.resolve():
            return
        def call(action, **data):
            args = {"action": action, "content": json.dumps(data)}
            with panels.exclusive("team_panel", args) as ready:
                if not ready:
                    raise RuntimeError("Join already in progress")
                return invitations.handle(args)
        # A host may already have a modal open. Both paths atomically claim the same link.
        for _ in range(20):
            time.sleep(.25)
            if invitations.local()[1] != code:
                return
        if not call("dismiss", code=code)["claimed"]:
            return
        with panels.try_lock(root / "cache" / "invite-dialog.lock") as ready:
            if not ready:
                message("请先完成已打开的邀请，再重新打开此链接。", 0x30)
                return
            v = call("preview", code=code)
            if v["state"] == "rejected":
                message("申请已被拒绝。", 0x30)
                return
            role = {"read": "仅阅读", "experiment": "仅访问实验", "full": "完全访问"}[v["role"]]
            action = "加入工作区" if v["state"] == "accepted" else "提交申请"
            if message(f'{action}？\n\n{v["id"]} · {role}\n{v["host"]} · {v["workspace"]}', 0x121) != 1:
                return
            result = call("apply", code=code, develop=v["role"] != "read")
        if result["state"] == "pending":
            # A short, bounded handoff. A live panel takes over the persisted request.
            owner = uuid.uuid4().hex
            key = hashlib.sha256(invitations.decode(code)[3].encode()).hexdigest()
            if not panels.lease("claim", owner, shared=True):
                return
            try:
                message("申请已提交，等待管理员审批。稍后也可在 KuroMimi 设置中查看申请。")
                for _ in range(15):
                    if not panels.lease("claim", owner, shared=True):
                        return
                    result = call("status", id=key)
                    if result["state"] != "pending":
                        break
                    time.sleep(4)
            finally:
                panels.lease("release", owner, shared=True)
        if result["state"] == "accepted":
            message("已接入工作区 " + v["id"] + "。请在客户端打开 KuroMimi。")
        elif result["state"] in ("expired", "rejected"):
            message("邀请已失效或申请被拒绝。", 0x30)
    except Exception:
        message("接入未完成，请检查邀请和网络连接，在 KuroMimi 设置中重试。", 0x30)
    finally:
        sys.path.pop(0)


def receive(url, root):
    match=re.fullmatch(r"kuromimi://join/(KM-[A-Z2-7-]{63,360})/?",url,re.I)
    if not match:
        return False
    folder=root/"private"
    if not folder.is_dir() or folder.is_symlink():
        return False
    queue=folder/"join.url"
    if sys.platform=="win32":
        target=windows_host(root)
        if not target:
            return False
        client,destination=target
        queue=folder/("join-"+client+".url")
    with tempfile.NamedTemporaryFile(dir=folder,delete=False) as f:
        f.write(match[1].upper().encode("ascii"))
    os.replace(f.name,queue)
    if sys.platform=="win32":
        try:
            # No invitation, arguments or remote paths are forwarded to the desktop app.
            os.startfile(destination)
        except OSError:
            import ctypes
            ctypes.windll.user32.MessageBoxW(None,"邀请已保存，请在桌面客户端打开 KuroMimi。","KuroMimi",0x30)
        windows_join(root, client, match[1].upper())
    return True


if __name__=="__main__":
    if len(sys.argv)!=2 or not receive(sys.argv[1],Path.home()/"kuromimi"):
        sys.exit(1)
