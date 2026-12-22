"""Integration checks with temporary legacy stores, native hooks and two offline packages."""
import json, os, sqlite3, subprocess, sys, tempfile, time, statistics
from pathlib import Path
from contextlib import closing

codex,agy=[Path(p).resolve()/"plugins/kuromimi" for p in sys.argv[1:]]
binary=codex/"kuromimi-mcp"
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp).resolve()
    os.environ["KUROMIMI_HOME"]=str(root)
    base=root/"conversations"
    originals={}
    for agent in ["codex","antigravity"]:
        old=base/agent/"chats.sqlite3"
        old.parent.mkdir(parents=True)
        with closing(sqlite3.connect(old)) as db,db:
            db.executescript("""
              CREATE TABLE chats(server TEXT,workspace TEXT,experiment TEXT,version TEXT,binding TEXT PRIMARY KEY,thread TEXT,environment TEXT,state TEXT);
              CREATE TABLE panel_pins(server TEXT,workspace TEXT,kind TEXT,target TEXT);
              CREATE TABLE chat_context(binding TEXT PRIMARY KEY,edition INTEGER,registration TEXT,cursor TEXT);
              INSERT INTO chats VALUES('s','/w','study','note:same','same-binding','t','env','ready');
              INSERT INTO chats VALUES('s','/else','study','note:other','other','t2','env','archived');
              INSERT INTO panel_pins VALUES('s','/w','chat','same-binding');
              INSERT INTO chat_context VALUES('same-binding',1,'w','{}');
            """)
        originals[old]=old.read_bytes()
    for plugin in [codex,agy]:
        subprocess.run([plugin/"kuromimi-mcp","--init-memory"],check=True)
    assert all(p.read_bytes()==data for p,data in originals.items())
    def handle(event):
        return json.loads(subprocess.check_output([agy/"kuromimi-mcp","--agy-hook"],input=json.dumps(event).encode()))
    with closing(sqlite3.connect(base/"chats.sqlite3")) as db:
        assert db.execute("SELECT count(*) FROM conversation").fetchone()[0]==4
        with db:
            db.execute("INSERT INTO antigravity_chats VALUES('s','/theory','@mainline-1','note:test','test-theory','theory-t','env','ready')")
        for name in ("math_check","mcp__kuromimi__theory_read","mcp__kuromimi__theory_manage","search_web","run_command","read_file","workspace_status"):
            result=handle(dict(hookEventName="PreToolUse",conversationId="theory-t",toolCall=dict(name=name,args={})))
            assert result["decision"]==("deny" if name in ("run_command","read_file","workspace_status") else "allow")
        with db:
            db.execute("DELETE FROM antigravity_chats WHERE binding='test-theory'")
        assert db.execute("SELECT count(*) FROM panel_pins").fetchone()[0]==2
        assert db.execute("SELECT count(*) FROM reference").fetchone()[0]==0
        with db:
            db.execute("INSERT INTO binding VALUES ('same-binding','antigravity','mapped')")
            db.execute("INSERT INTO antigravity_chats VALUES('s','/w','study','note:same','mapped','agy-t','env','ready')")
        try:
            with db:db.execute("INSERT INTO antigravity_chat_context VALUES('mapped',2,'w','{}')")
        except sqlite3.IntegrityError:pass
        else:raise AssertionError('future context')
        with db:
            db.execute("INSERT INTO antigravity_chat_context VALUES('mapped',1,'w',?)",(json.dumps(dict(documents={},spine=[dict(version=1)],valid={'e':dict(version=1)},focus={'experiment':'study','evidence':['outputs/study/p.png']})),))
            db.execute("INSERT INTO chat_injections VALUES(NULL,'mapped','init','init',0,0)")
        assert db.execute("SELECT count(*) FROM reference").fetchone()[0]==0
        event=dict(hookEventName='PreInvocation',conversationId='agy-t')
        assert len(handle(event)['injectSteps'])==1
        assert handle(event)=={}
        assert not db.execute("SELECT 1 FROM reference WHERE source LIKE 'f:%'").fetchone()
        with db:
            db.execute("UPDATE antigravity_chat_context SET cursor=? WHERE binding='mapped'",(json.dumps(dict(documents={},spine=[],valid={})),))
            db.execute("INSERT INTO chat_injections VALUES(NULL,'mapped','revision','{}',0,0)")
        assert handle(event)["injectSteps"]
        assert db.execute("SELECT 1 FROM reference WHERE source='e:e' AND status='withdrawn'").fetchone()
        cwd=base/'codex/same-binding'
        cwd.mkdir()
        def hook(turn,**args):
            payload=dict(session_id='t',turn_id=turn,hook_event_name='UserPromptSubmit',prompt='user',cwd=str(cwd))
            return json.loads(subprocess.check_output([binary,'--codex-hook'],input=json.dumps(dict(payload,**args)).encode()))
        assert hook('0',session_id='unknown')=={}
        assert hook('0',cwd=str(base))=={}
        assert hook('1')=={}
        assert hook('1',hook_event_name='Stop',last_assistant_message='final')=={}
        assert hook('1',hook_event_name='Stop',last_assistant_message='final')=={}
        assert len(handle(event)['injectSteps'])==1 and not handle(event)
        transcript=root/'.gemini/antigravity/brain/agy-t/.system_generated/logs/transcript.jsonl'
        transcript.parent.mkdir(parents=True)
        transcript.write_text("".join(json.dumps(dict(type=t,content=body,status='DONE'))+"\n" for t,body in
            [('USER_INPUT','check'),('PLANNER_RESPONSE','intermediate'),('TOOL_RESULT','private step'),('PLANNER_RESPONSE','complete')]))
        for _ in range(2):
            subprocess.run([agy/'kuromimi-mcp','--agy-history'],input=json.dumps(dict(hookEventName='Stop',
                fullyIdle=True,conversationId='agy-t',transcriptPath=str(transcript))).encode(),env=dict(os.environ,HOME=str(root)),check=True)
        answer=str(hook('4'))
        assert 'complete' in answer and 'check' in answer and 'intermediate' not in answer and 'private step' not in answer,answer
        assert not hook('5')
        with db:
            db.execute("DELETE FROM received WHERE seq=(SELECT min(seq) FROM received WHERE agent='antigravity')")
        incoming=handle(event)['injectSteps'][0]['systemMessage']['systemMessage']
        assert 'user' in incoming and 'final' not in incoming and handle(event)=={}
        with db:
            for n in range(100):
                db.execute("INSERT INTO codex_chats VALUES('s','/w','study','note:bench',?,NULL,'env','ready')",('row'+str(n),))
        proc=subprocess.Popen([binary],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        times=[]
        for i in range(101):
            if i==1:
                with db:
                    db.execute("INSERT INTO message(id,agent,origin,external,role,body,attachments) VALUES('row3','antigravity','row3','reply','assistant','test body','[]')")
            if i==2:
                assert not hook('resume')
            start=time.perf_counter()
            print(json.dumps(dict(id=i,method='tools/call',jsonrpc='2.0',params=dict(name='chat_list',arguments=dict(server='s',workspace='/w')))),file=proc.stdin,flush=True)
            view=json.loads(proc.stdout.readline())['result']['structuredContent']
            times.append((time.perf_counter()-start)*1000)
            assert len(view['chats'])==102 and 'review' not in str(view)
            # The most recently active chat predates 100 empty ones.
            latest=min(view['chats'],key=lambda c:c['activityRank'])
            assert latest['binding']==('row3' if i==1 else 'same-binding')
            assert 'test body' not in str(view)
            assert view['chats'][0]['binding']=='row99'
            assert sorted(c['activityRank'] for c in view['chats'])==list(range(1,103))
            refs=next(c for c in view['chats'] if c['binding']=='same-binding')['agents']['antigravity']['current']
            assert all(r['source']!='e:e' for r in refs)
        proc.stdin.close()
        proc.wait(5)
        print('PASS 102 chats, 100 warm native lists, median %.2f ms p95 %.2f ms'%(statistics.median(times[1:]),sorted(times[1:])[94]))
        with db:db.execute("UPDATE conversation SET state='deleted' WHERE id IN ('same-binding','row3')")
        assert not db.execute("SELECT 1 FROM message").fetchone()
        assert not db.execute("SELECT 1 FROM reference").fetchone()
        assert all(p.read_bytes()==data for p,data in originals.items())
        print('PASS collision-safe migration, causal binding, withheld, delivered and withdrawn evidence, sparse receipts and privacy')
