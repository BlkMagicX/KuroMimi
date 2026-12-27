"""Validate a packaged desktop client with no interpreter available to the runtime."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile
import time

plugin=Path('plugins/kuromimi').resolve()
agy=(plugin/'mcp_config.json').is_file()
executable=plugin/'kuromimi-mcp'
manifest=plugin/('mcp_config.json' if agy else 'mcp.json')
config=json.loads(manifest.read_bytes())['mcpServers']['kuromimi']
binary = 'kuromimi-mcp.exe' if (plugin/'kuromimi-mcp.exe').is_file() else 'kuromimi-mcp'
if agy:
    assert config['cwd'] == '${PLUGIN_ROOT}' and config['command'] == './' + binary
else:
    assert config['command'] == '${PLUGIN_ROOT}/' + binary
assert not config['args'] and not list(plugin.rglob('*.py'))
hooks=(plugin/('hooks.json' if agy else 'hooks/hooks.json')).read_text()
assert 'kuromimi-mcp' in hooks and 'python' not in hooks
if agy:
    bridge=plugin/'sidecars/conversations/main.mjs'
    assert "spawn(binary, ['--sidecar']" in bridge.read_text()

with tempfile.TemporaryDirectory() as temp:
    home=Path(temp).resolve()
    env=dict(HOME=str(home),KUROMIMI_HOME=str(home),PATH=str(home))
    def run(*args,data=None):
        return subprocess.check_output([executable,*args],input=json.dumps(data).encode() if data else b'',env=env,timeout=15)
    assert 'list_servers' in json.loads(run('--cli','tool','list'))
    if agy:
        cwd = config['cwd'].replace('${PLUGIN_ROOT}', str(plugin))
        command = config['command'].removesuffix('.exe')
    else:
        # Codex may start stdio literally. Never perform host substitution in the test.
        env_install=dict(os.environ,HOME=str(home),USERPROFILE=str(home),CODEX_HOME=str(home/'.codex'))
        subprocess.run([sys.executable,'-B','install.py','--runtime-only'],env=env_install,check=True)
        installed=home/'kuromimi/clients/codex/plugins/kuromimi'
        command=json.loads((installed/'mcp.json').read_bytes())['mcpServers']['kuromimi']['command']
        assert Path(command)==installed/executable.name
        cwd=home
    with subprocess.Popen([command],cwd=cwd,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        def rpc(method,**params):
            print(json.dumps(dict(jsonrpc='2.0',id=1,method=method,params=params)),file=proc.stdin,flush=True)
            reply=json.loads(proc.stdout.readline())
            assert 'result' in reply,str(reply)[:250]
            return reply['result']
        def call(name,**args):
            return rpc('tools/call',name=name,arguments=args)
        assert rpc('initialize')['serverInfo']['name']=='kuromimi'
        tools=rpc('tools/list')['tools']
        names={i['name'] for i in tools}
        assert len(names)==len(tools) and {'mainline_read','theory_read','theory_manage','theory_review','math_check','delete_subexperiment','layout_confirm','chat_open'}<=names
        assert ('chat_bind' in names)==agy
        assert call("math_check",expression="2**3**2")["structuredContent"]["value"]==512
        assert call("theory_read",operation="documents",server="example",workspace="/demo")["isError"]
        assert 'servers' in call('list_servers')['structuredContent']
        assert call('chat_list',server='example',workspace='/demo')['structuredContent']['chats']==[]
        manual = next(t for t in tools if t['name']=='open_manual')
        assert manual['_meta']['ui']['visibility']==['app']
        assert call('open_manual')['isError']
        page = (plugin if agy else installed)/'assets/manual.html'
        assert 'CNN 猫狗分类' in page.read_text(encoding='utf-8')
        import panels
        panels.verify(call)
        if os.name != "nt":
            # Capture the desktop handoff without opening a real browser during tests.
            opener=home/('open' if sys.platform=='darwin' else 'xdg-open')
            opener.write_text('#!/bin/sh\n[ "$#" = 1 ] && echo "$1" > "$HOME/opened"\n')
            opener.chmod(0o700)
            session=dict(panelSession='c'*32,panelModule='Explore')
            assert call('panel_session',action='claim',**session)['structuredContent']['active']
            assert call('open_manual',**session)['structuredContent']['opened']
            assert Path((home/'opened').read_text().strip()).samefile(page)
            call('panel_session',action='release',**session)
            opener.unlink()
        cache=home/'cache'/('release-antigravity.json' if agy else 'release-codex.json')
        current=json.loads((plugin/'plugin.json').read_text())['version']
        for version,newer in [('2.7.2',False),(current,False),('99.1.0.0',True)]:
            cache.write_text(json.dumps(dict(checked=int(time.time()),draft=False,prerelease=False,tag_name='v'+version,assets=[])))
            check=call('update_check')['structuredContent']
            assert check['current']==current and check['version']==version
            assert check['newer']==newer and not check['ready']
        assert call('update_confirm',ticket='invalid',confirm='99.1.0.0')['isError']
        if agy:
            assert call('chat_bind',binding='a'*32,conversationId='unknown')['isError']
            payload=dict(hookEventName='PreToolUse',toolCall=dict(name='write_file',args=dict(path='.explore/index.json')))
            assert json.loads(run('--agy-hook',data=payload))['decision']=='deny'
            reply=json.loads(run('--sidecar',data=dict(jsonrpc='2.0',id=2,method='sidecar/html',params=dict(module='Sync'))))
            assert 'data-module="Sync"' in reply.get('result',''),str(reply)[:250]
        else:
            assert json.loads(run('--codex-hook',data=dict(hook_event_name='UserPromptSubmit',session_id='unbound')))=={}
            resources=rpc('resources/list')['resources']
            assert len(resources)==3
            for entry,module in zip(resources,['Explore','Monitor','Sync']):
                html=rpc('resources/read',uri=entry['uri'])['contents'][0]['text']
                assert f'data-module="{module}"' in html and 'ui/update-model-context' not in html
        proc.stdin.close()
        proc.wait(10)
    print('PASS native client with empty PATH, tools, hooks, views, leases and update gate',manifest.name)
