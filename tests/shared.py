"""Exercise pins over real MCP pipes from two clients using the same temporary user profile."""
import subprocess,sys,tempfile,os,json,sqlite3
from pathlib import Path

with tempfile.TemporaryDirectory() as tmp:
    def call(client,name,workspace='/demo',**extra):
        args=dict(server='example',workspace=workspace,**extra)
        msg=dict(jsonrpc='2.0',id=1,method='tools/call',params=dict(name=name,arguments=args))
        binary=Path(sys.argv[client]).resolve()/'plugins/kuromimi/kuromimi-mcp'
        raw=subprocess.check_output([binary],input=json.dumps(msg).encode(),env=dict(HOME=tmp,PATH=tmp,KUROMIMI_HOME=tmp))
        return json.loads(raw)['result']['structuredContent']
    assert call(1,'chat_list')['chats']==[]
    with sqlite3.connect(Path(tmp)/'conversations/chats.sqlite3') as db:
        db.execute("INSERT INTO codex_chats VALUES ('example','/demo','trial','note:demo','local',NULL,'study','ready')")
    db.close()
    call(1,'panel_pin',experiment='trial',action='pin',binding='local')
    view=call(2,'chat_list')
    assert view['pins']['chat']==['local'] and view['chats'][0]['binding']=='local'
    call(2,'panel_pin',experiment='trial',action='pin')
    assert call(1,'chat_list')['pins']==dict(experiment=['trial'],chat=['local'])
    assert call(2,'chat_list','/other')['pins']==dict(experiment=[],chat=[])
    call(1,'panel_pin',experiment='trial',action='unpin')
    assert call(2,'chat_list')['pins']['experiment']==[]
    print('PASS scoped cross-client conversation and experiment pins')
