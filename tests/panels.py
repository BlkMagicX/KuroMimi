"""Run against an unpacked plugin with no user profile or network."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

with tempfile.TemporaryDirectory() as temp:
    os.environ["KUROMIMI_HOME"]=temp
    sys.path.insert(0,str(Path("plugins/kuromimi").resolve()))
    import server
    from core import panels
    a,b="a"*32,"b"*32

    def call(action,token):
        result=server.invoke(dict(name="panel_session",arguments=dict(action=action,panelSession=token)))
        return result["structuredContent"]["active"]

    assert call("claim",a)
    assert not call("claim",b)
    import time
    time.sleep(.15)
    subprocess.run([sys.executable,"-B","-c",
        "from core.panels import lease; assert lease('check','a'*32) and not lease('claim','b'*32)"],
        cwd=sys.path[0],check=True)
    assert call("renew",a)
    with patch.object(server,"_invoke",side_effect=AssertionError("inactive panel did work")):
        assert server.invoke(dict(name="panel_start",arguments=dict(panelSession=b)))["isError"]
    assert call("take",b)
    assert not call("renew",a)
    call("release",a)
    assert call("renew",b)
    with patch.object(panels.conn,"CLIENT","other"):
        assert call("claim",a)
    with patch.object(panels.time,"time",return_value=panels.time.time()+panels.TTL+1):
        assert call("claim",a)
    assert not call("renew",b)
    call("release",a)
    with panels.exclusive("monitor_frame",dict(component="gpu")) as ok:
        assert ok
        with panels.exclusive("monitor_frame",dict(component="terminal")) as separate:
            assert separate
        sub="""from core import panels
with panels.exclusive("monitor_frame",dict(component="gpu")) as ok: assert not ok
"""
        subprocess.run([sys.executable,"-B","-c",sub],cwd=sys.path[0],check=True)
    with panels.exclusive("monitor_frame",dict(component="gpu")) as ok:
        assert ok
    with panels.exclusive("team_panel",dict(action="status")) as first:
        with patch.object(panels.conn,"CLIENT","other"):
            with panels.exclusive("team_panel",dict(action="status")) as second:
                assert first and not second
    print("PASS single active panel, takeover, stale release, expiry, host isolation and cross-process deduplication")
