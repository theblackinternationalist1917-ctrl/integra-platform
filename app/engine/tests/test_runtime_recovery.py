import threading
import pytest
from integra_runtime.engine import Session
from integra_runtime.config import RuntimeConfig
from integra_runtime.providers import ProviderError, Response, StubProvider


class QuickCancel:
    def is_set(self):return False
    def wait(self, seconds):return False


@pytest.mark.parametrize('status',[0,429,500,502,503,504])
def test_transient_provider_errors_retry_without_replaying_tools(status):
    class Provider:
        def __init__(self):self.calls=0
        def complete(self,*a,**kw):
            self.calls+=1
            if self.calls<3:raise ProviderError(status,'temporary')
            return Response(text='Recovered.')
    p=Provider();events=[]
    s=Session('s','scratch',RuntimeConfig(verifier='rules'),lambda *a:None,events.append)
    s.prepare('t');s.cancel=QuickCancel()
    try:
        assert s.complete(p,[],tools=[],streamed=[]).text=='Recovered.'
        assert p.calls==3
        assert len([e for e in events if e.get('mechanism')=='provider_retry'])==2
    finally:
        s.cancel=threading.Event();s.close()


@pytest.mark.parametrize('status',[400,401,403])
def test_permanent_failures_and_partial_streams_are_not_retried(status):
    class Provider:
        def __init__(self):self.calls=0
        def complete(self,*a,**kw):self.calls+=1;raise ProviderError(status,'permanent')
    p=Provider();s=Session('s','scratch',RuntimeConfig(),lambda *a:None,lambda *a:None);s.prepare('t')
    try:
        with pytest.raises(ProviderError):s.complete(p,[],tools=[],streamed=[])
        assert p.calls==1
        with pytest.raises(ProviderError):s.complete(p,[],tools=[],streamed=['already shown'])
        assert p.calls==2
    finally:s.close()


def test_partial_stream_is_not_retried_after_transient_failure():
    class Provider:
        calls=0
        def complete(self,*a,**kw):
            self.calls+=1
            raise ProviderError(503,'stream broke after partial output')
    p=Provider();s=Session('s','scratch',RuntimeConfig(),lambda *a:None,lambda *a:None);s.prepare('t')
    try:
        with pytest.raises(ProviderError):s.complete(p,[],tools=[],streamed=['already shown'])
        assert p.calls==1
    finally:s.close()
