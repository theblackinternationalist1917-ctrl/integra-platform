import base64
import io
import threading
from urllib.parse import urlsplit
import pytest
from integra_runtime import mediafetch
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.execution import PageText, Cancelled
from integra_runtime.providers import Response, ToolCall, StubProvider

PNG = bytes.fromhex('89504e470d0a1a0a') + b'fake-image-content'
URL = 'https://example.org/image.png'


def connection(monkeypatch, *, data=PNG, mime='image/png', size=None, status=200, location=None):
    seen=[]
    class Reply:
        def __init__(self):
            self.body=io.BytesIO(data)
            self.status=status
        def getheader(self,name): return {'Content-Type':mime,'Content-Length':size,'Location':location}.get(name)
        def read1(self,n): return self.body.read(n)
    class Socket:
        def settimeout(self,t): pass
    class Conn:
        def __init__(self,*a,**kw): self.sock=None
        def request(self,*a,**kw): seen.append((a,kw))
        def getresponse(self): return Reply()
        def close(self): pass
    monkeypatch.setattr(mediafetch.http.client,'HTTPConnection',Conn)
    monkeypatch.setattr(mediafetch,'_connect_public',lambda *a:Socket())
    monkeypatch.setattr(mediafetch,'_public_address',lambda url:(urlsplit(url),None))
    return seen


def test_download_is_bounded_and_never_sends_provider_credentials(monkeypatch):
    sent=connection(monkeypatch)
    monkeypatch.setenv('SOME_API_KEY','must-not-leak')
    data,mime,url=mediafetch.download(URL)
    assert data==PNG and mime=='image/png' and url==URL
    assert 'must-not-leak' not in str(sent) and 'Authorization' not in str(sent)


@pytest.mark.parametrize('mime,data,size',[('text/html',b'<html>','6'),('image/png',PNG,str(mediafetch.MAX_BYTES+1))])
def test_pages_and_oversized_files_are_not_cached(monkeypatch,mime,data,size):
    connection(monkeypatch,mime=mime,data=data,size=size)
    with pytest.raises(ValueError): mediafetch.download(URL)


def test_cancellation_happens_before_any_network_request():
    cancel=threading.Event();cancel.set()
    with pytest.raises(Cancelled): mediafetch.download(URL,cancel=cancel)


def test_redirects_are_checked_again_before_connecting(monkeypatch):
    connection(monkeypatch,status=302,location='http://127.0.0.1/private')
    calls=[]
    def public(url):
        calls.append(url)
        if '127.0.0.1' in url:raise ValueError('Private and local network URLs are not allowed')
        return urlsplit(url),None
    monkeypatch.setattr(mediafetch,'_public_address',public)
    with pytest.raises(ValueError,match='Private'):mediafetch.download(URL)
    assert len(calls)==2


@pytest.mark.parametrize('permissions',['sandbox','full-access'])
@pytest.mark.parametrize('general',[False,True])
def test_media_tool_keeps_bytes_out_of_model_context_without_approval(monkeypatch,permissions,general):
    monkeypatch.setattr(mediafetch,'download',lambda *a,**k:(PNG,'image/png',URL))
    stored=[]; events=[]
    src='integra-media://assistant/'+'a'*64+'.png'
    def host(name,args,cancel):
        assert name=='media.store';stored.append(args)
        return {'url':src,'kind':'image','mime':'image/png','bytes':len(PNG)}
    provider=StubProvider(Response(tool_calls=[ToolCall('m','fetch_media',{'url':URL,'caption':'Image [caption]'})]),
                          Response(text=f'![Image]({src})'))
    session=Session('s','scratch',RuntimeConfig(verifier='rules'),host,events.append,
                    provider_factory=lambda *a,**k:provider,capabilities=('media.store',))
    session.permissions=permissions;session.general=general
    try:
        session.run('t','Show this image.')
        assert events[-1]['status']=='completed',events
        assert base64.b64decode(stored[0]['data'])==PNG
        assert src in str(provider.calls[-1]['messages'])
        assert stored[0]['data'] not in str(provider.calls)
        assert 'fetch_media' in {t['function']['name'] for t in provider.calls[0]['tools']}
    finally:session.close()


def test_page_reader_discovers_direct_media_without_fetching_them():
    page=PageText();page.feed('<meta property="og:image" content="/cover.png"><img src="/photo.jpg" alt="Photo"><audio><source src="/clip.mp3"></audio>')
    assert [item['url'] for item in page.media]==['/cover.png','/photo.jpg','/clip.mp3']
