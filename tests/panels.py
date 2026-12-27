"""Run against the real packaged panel session API in clients.py."""

def verify(call):
    def lease(module, action, token):
        return call('panel_session',panelSession=token*32,panelModule=module,action=action)['structuredContent']['active']

    for first, second in [('Explore','Explore'), ('Explore','Sync'), ('Sync','Monitor'), ('Monitor','Explore')]:
        assert lease(first,'claim','a') and lease(second,'claim','b')
        assert lease(first,'renew','a')
        assert not lease(first,'release','a')
        assert not lease(first,'renew','a')
        assert call('panel_start',server='demo',workspace='/demo',panelModule=first,panelSession='a'*32)['structuredContent']['inactive']
        assert call('open_manual',panelModule=first,panelSession='a'*32)['structuredContent']['inactive']
        assert call('open_manual',panelModule=second,panelSession='b'*32,path='other.html')['isError']
        assert lease(second,'renew','b')
        assert not lease(second,'release','b')
