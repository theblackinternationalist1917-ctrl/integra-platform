import json
import pytest
from integra_runtime import websearch
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session


def test_search_uses_only_configured_provider_and_returns_sources(monkeypatch):
    config=RuntimeConfig(base_url='https://api.venice.ai/api/v1',key_env='VENICE_API_KEY')
    monkeypatch.setenv('VENICE_API_KEY','test-only-not-a-real-key')
    calls=[]
    def post(url,headers,body,timeout):
        calls.append((url,body))
        return 200,json.dumps({'results':[{'url':'https://example.org/paper','title':'Paper','content':'A snippet','date':'2026-10-29'}]}).encode()
    rows=websearch.search(config,'current research',post=post)
    assert calls==[('https://api.venice.ai/api/v1/augment/search',{'query':'current research','limit':8,'search_provider':'brave'})]
    assert rows[0]['path']=='https://example.org/paper' and rows[0]['text']=='A snippet'


@pytest.mark.parametrize('url',['https://example.org/api/v1','http://api.venice.ai/api/v1','https://api.venice.ai.evil.org/api/v1'])
def test_search_never_forwards_provider_credentials_to_other_hosts(url):
    assert not websearch.available(RuntimeConfig(base_url=url))


def test_search_is_offered_in_vault_and_general_modes_without_background_queries():
    config=RuntimeConfig(base_url='https://api.venice.ai/api/v1')
    session=Session('s','scratch',config,lambda *a:None,lambda *a:None)
    try:
        for general in (True,False):
            session.general=general
            assert 'search_web' in {t['function']['name'] for t in session.tools()}
    finally:session.close()


def test_identical_parallel_searches_and_retry_turns_do_not_repeat_paid_requests(monkeypatch):
    import concurrent.futures
    from integra_runtime.verifiers import RulesJudgments
    sent=[]
    monkeypatch.setattr(websearch,'search',lambda config,query: sent.append(query) or [
        {'path':'https://example.org/result','text':'Source result'}])
    events=[]
    session=Session('s','scratch',RuntimeConfig(verifier='rules'),lambda *a:None,events.append)
    session.prepare('t');session.judge=RulesJudgments(session.config,session.scoped_emitter())
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            futures=[pool.submit(session.tool_search_web,{'query':'  Query here  '},'research') for _ in range(2)]
            results=[f.result() for f in futures]
        assert sent==['Query here']
        assert sum(r.get('cached',False) for r in results)==1
        session.prepare('retry')
        assert session.tool_search_web({'query':'query here'},'research')['cached'] is True
        assert len(sent)==1
        assert sum(e['type']=='accounting' and e.get('source')=='web_search' for e in events)==1
    finally:session.close()
