"""Run against the real packaged panel session API in clients.py."""

def verify(call):
    for module in ('Explore','Sync','Monitor'):
        def lease(action,token):
            return call('panel_session',panelSession=token*32,panelModule=module,action=action)['structuredContent']['active']
        assert lease('claim','a') and not lease('claim','b')
        assert call('panel_start',server='demo',workspace='/demo',panelModule=module,panelSession='b'*32)['structuredContent']['inactive']
        assert lease('renew','a') and lease('take','b') and not lease('renew','a')
        assert not lease('release','b')
