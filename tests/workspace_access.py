"""Exercise the local debug agent against an isolated registry and disposable device keys."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time


def verify(home):
    agent = Path(__file__).resolve().parents[1] / 'backend/agent/target/debug/kuromimi-agent'
    env = dict(os.environ, HOME=str(home))
    keys = {}
    for name in ('first', 'second', 'reader'):
        key = home / name
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', key], check=True, env=env)
        keys[name] = ' '.join(key.with_suffix('.pub').read_text().split()[:2])

    def call(root, who, op='register_workspace', fail=False, **args):
        proof = dict(workspace=str(root), device=keys[who], expires=int(time.time()) + 90)
        if op.endswith('_workspace'):
            args['workspace'] = str(root)
            body = json.dumps(dict(proof, action=op, arguments=args), sort_keys=True)
            proof['signature'] = subprocess.check_output(
                ['ssh-keygen', '-Y', 'sign', '-q', '-n', 'kuromimi-workspace', '-f', home / who],
                input=body, text=True, env=env)
        result = json.loads(subprocess.check_output(
            [agent, '--once'], cwd=root, env=env, text=True, input=json.dumps([op, args, proof]) + '\n'))
        assert ('error' in result) == fail, (op, who, result)
        return result

    root = home / 'project'
    root.mkdir()
    assert call(root, 'first', 'workspace_status')['registered'] is False
    label = '演算 / 试验.v2'
    identifier = call(root, 'first', id=label)['id']
    assert identifier.startswith('ws-')
    assert call(root, 'first', 'list_workspaces')['labels'][identifier] == label
    acl_path = home / '.local/share/kuromimi/access' / (identifier + '.json')
    acl = json.loads(acl_path.read_text())
    acl['members'] = {keys['second']: {'role': 'full'}, keys['reader']: {'role': 'read'}}
    acl_path.write_text(json.dumps(acl))
    rev = acl['accessRevision']
    for device, fail in [('reader', True), ('second', False)]:
        call(root, 'first', id=identifier, succession='nominate', target=keys[device],
             accessRevision=rev, fail=fail)
    call(root, 'second', id=identifier, succession='accept', accessRevision=rev, fail=True)
    status = call(root, 'second', 'workspace_status')
    assert status['canSucceed'] and not status['isAdmin']
    rev = status['accessRevision']
    call(root, 'reader', id=identifier, succession='accept', accessRevision=rev, fail=True)
    call(root, 'second', id=identifier, succession='accept', accessRevision=rev)
    acl = json.loads(acl_path.read_text())
    assert acl['activityOwner'] == keys['first'] and acl['admin'] == keys['second']
    assert acl['members'][keys['first']]['role'] == 'full'
    (root / '.explore').mkdir()
    (root / '.explore/index.json').write_text(json.dumps({'revision': 'initial', 'devices': [keys['first']]}))
    call(root, 'first', 'unregister_workspace', id=identifier, fail=True)
    call(root, 'second', 'unregister_workspace', id=identifier)
    call(root, 'first', id='another', fail=True)
    call(root, 'second', id=label)
    assert json.loads(acl_path.read_text())['members'] == {}

    parent = home / 'private'
    child = parent / 'workspaces' / 'child'
    child.mkdir(parents=True)
    call(parent, 'first', id='parent', isolated=True)
    call(child, 'first', id='child', fail=True)
    call(child, 'second', id='child', isolated=True, fail=True)
    call(child, 'first', id='child', isolated=True)
    unsafe = parent / 'outputs' / 'overlap'
    unsafe.mkdir(parents=True)
    call(unsafe, 'first', id='invalid', isolated=True, fail=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        verify(Path(directory).resolve())
    print('PASS signed workspace registration, admin succession and private nesting')
