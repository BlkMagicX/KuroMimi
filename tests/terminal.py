"""Signed end-to-end test against a disposable Linux tmux socket and workspace."""
import json, os, shlex, shutil, subprocess, sys, tempfile, time
from pathlib import Path

def check(root, helper):
    project=root/'workspace'
    name='task.v2'
    (project/'experiments'/name).mkdir(parents=True)
    reg=root/'.local/share/kuromimi'
    (reg/'access').mkdir(parents=True)
    key=root/'key'
    subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',key],check=True)
    actor=' '.join(key.with_suffix('.pub').read_text().split()[:2])
    (reg/'workspaces.json').write_text(json.dumps({'fixture':str(project)}))
    acl=dict(id='fixture',workspace=str(project),admin=actor,members={})
    (reg/'access/fixture.json').write_text(json.dumps(acl))
    sock=root/'test.sock'
    tmux=[shutil.which('tmux'),'-S',str(sock),'-f','/dev/null']
    wrapper=root/'tmux'
    wrapper.write_text('#!/bin/sh\nexec '+shlex.join(tmux)+' "$@"\n')
    wrapper.chmod(0o700)
    env=dict(os.environ,HOME=str(root),PATH=str(root)+':'+os.environ['PATH'],CUDA_VISIBLE_DEVICES='')
    env.pop('TMUX',None)
    def call(op, fail=False, **args):
        args.setdefault('experiment',name)
        proof=dict(device=actor,workspace=str(project),expires=int(time.time())+90)
        wire=json.dumps(dict(proof,action=op,arguments=args),sort_keys=True)
        proof['signature']=subprocess.check_output(['ssh-keygen','-Y','sign','-q','-f',key,'-n','kuromimi-workspace'],input=wire,text=True)
        out=json.loads(subprocess.check_output([helper,'--once'],input=json.dumps([op,args,proof])+'\n',text=True,env=env,cwd=project,timeout=14))
        assert ('error' in out)==fail,str(out)[:350]
        return out
    def frame(**more):
        return call('monitor_frame',component='terminal',**more)
    def wait(marker,active=False):
        for _ in range(65):
            t=frame()
            if marker in t.get('journal',{}).get('text','') and t['running']==active:
                return t
            time.sleep(.07)
        print('last frame',str(t)[:550],flush=True)
        raise AssertionError(marker)
    try:
        first=call('start_experiment',command='echo SETUP; sleep 2; echo DONE',step='准备')
        t=wait('SETUP',True)
        assert first['pane']==t['pane'] and len(t['tasks'])==1
        cursor=t['journal']
        assert call('resume_experiment',command='echo DUP')['state']=='running'
        assert call('start_experiment',command='echo QUEUED',enqueue=True)['state']=='queued'
        call('run_command',command='echo NEVER',fail=True)
        t=wait('QUEUED')
        assert 'DUP' not in t['journal']['text']
        part=frame(journal=cursor['id'],offset=cursor['end'])['journal']
        assert not frame(journal=cursor['id'],offset=part['end'])['frames']
        assert 'DONE' in part['text'] and 'QUEUED' in part['text'] and 'SETUP' not in part['text']
        print('PASS single pane, busy protection, serial queue, detached incremental replay',flush=True)
        sync=call('run_command',command='echo TEST; echo WARN >&2',experiment='',boundExperiment=name,registration='fixture',ceiling=0)
        assert sync['output']=='TEST\n' and sync['stderr']=='WARN\n',sync
        t=wait('WARN')
        assert 'SETUP' in t['journal']['text'] and t['pane']==first['pane']
        print('PASS same pane after resume, sync stdout/stderr, experiment binding',flush=True)
        script=Path('experiments')/name/"plot test.py"
        (project/script).write_text("import sys\nprint('PLOT-OK',sys.argv[1])\n")
        call("plot_figure",path=str(script),environment="/usr/bin/python3",arguments=["quoted' arg"])
        assert wait("PLOT-OK quoted' arg")['pane']==first['pane']
        call('run_command',experiment='other',boundExperiment=name,registration='fixture',ceiling=0,command='echo DENIED',fail=True)
        print('PASS figure arguments and binding isolation',flush=True)
        call('resume_experiment',command="seq 1 16000 | sed 's/^/记录-/' ; echo ALLDONE")
        t=wait('ALLDONE')
        j=t['journal']
        full=j['text']
        pages=1
        while j['start']:
            j=frame(journal=j['id'],before=j['start'])['journal']
            full=j['text']+full
            pages+=1
            assert pages<10
        assert [s for s in full.splitlines() if s.startswith('记录-')]==['记录-'+str(i) for i in range(1,16001)]
        assert 'SETUP' in full
        print('PASS 16000 lines preserved across',pages,'pages',flush=True)
        call('start_experiment',command='echo FAILING; sleep 1; exit 7')
        wait('FAILING',True)
        assert call('start_experiment',command='echo FORBIDDEN',enqueue=True)['state']=='queued'
        t=wait('exit 7')
        assert 'FORBIDDEN' not in t['journal']['text']
        call('resume_experiment',command='echo STOPPING; exec sleep 25')
        wait('STOPPING',True)
        call('stop_experiment')
        t=wait('exit 130')
        assert t['pane']==first['pane'] and len(t['tasks'])==1
        print('PASS failure cancels followers, stop and reuse, no extra window',flush=True)
    finally:
        if sock.is_socket():
            subprocess.run(tmux+['kill-server'],env=env,timeout=5)

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        check(Path(tmp).resolve(),Path(sys.argv[1]).resolve())
