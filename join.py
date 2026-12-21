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
    receiver = source/"plugins/kuromimi"/("kuromimi-mcp.exe" if sys.platform=="win32" else "kuromimi-mcp")
    command=[str(receiver),"--join"]
    if sys.platform=="win32":
        import winreg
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
