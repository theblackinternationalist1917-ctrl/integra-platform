"""Internet research works without a vault corpus; only fetched receipts can be cited."""
import json
import pytest
from integra_runtime import workorders as work, research_web as web, workorders_state as state
from integra_runtime.providers import Response, ToolCall
from test_workorders import Host, session, definition, execute


class InternetProvider:
    model = 'fixture'
    def __init__(self): self.calls = 0
    def complete(self, messages, **kwargs):
        self.calls += 1
        assert {t['function']['name'] for t in kwargs['tools']} == {'search_web', 'fetch_url'}
        if self.calls == 1:
            return Response(tool_calls=[ToolCall('search', 'search_web', {'query': 'public question'})], model='fixture', input_tokens=10, output_tokens=5)
        if self.calls == 2:
            return Response(tool_calls=[ToolCall('read', 'fetch_url', {'url': 'https://example.com/'})], model='fixture', input_tokens=10, output_tokens=5)
        page = json.loads(messages[-1]['content'])
        return Response(text=json.dumps({'decision': 'complete', 'reason': 'Fetched evidence',
            'artifact': {'name': 'Draft 0', 'content': 'Example evidence.'},
            'evidence': [{'path': page['path'], 'revision': page['revision'], 'quote': 'Example evidence.'}],
            'uncertainties': []}), model='fixture', input_tokens=10, output_tokens=5)


def fixture_fetch(url, **kwargs):
    if 'bing.com' in url:
        return {'text': '<rss><channel><item><title>Example</title><link>https://example.com/</link></item></channel></rss>'}
    return {'path': url, 'text': 'Example evidence.', 'truncated': False, 'links': []}


def test_internet_only_workflow_durable_sources_and_all_model_calls_metered(tmp_path, monkeypatch):
    monkeypatch.setattr(web, 'fetch_url', fixture_fetch)
    host = Host(tmp_path); provider = InternetProvider(); s = session(host, provider)
    spec = definition(1); spec['orders'][0]['inputs'] = []
    try:
        work.create(s, {'workflow_id': 'research', 'definition': spec})
        result = execute(s)
        assert result['state'] == 'completed'
        assert result['usage']['requests'] == 3
        assert result['usage']['web_requests'] == 2
        assert result['usage']['input_tokens'] == 30
        assert result['web_sources']['https://example.com/']['retrieved_at']
        assert not any(name == 'vault.read' for name, _ in host.calls)
        assert not work.in_flight()
    finally: s.close()


def test_web_round_respects_model_request_budget(tmp_path, monkeypatch):
    monkeypatch.setattr(web, 'fetch_url', fixture_fetch)
    host = Host(tmp_path); provider = InternetProvider(); s = session(host, provider)
    spec = definition(1, {'max_requests': 1}); spec['orders'][0]['inputs'] = []
    try:
        work.create(s, {'workflow_id': 'research', 'definition': spec})
        result = execute(s)
        assert result['state'] == 'budget_exhausted'
        assert provider.calls == 1
    finally: s.close()


def test_unfetched_internet_citation_is_rejected():
    order = state.definition({**definition(1), 'orders': [{**definition(1)['orders'][0], 'inputs': []}]})['orders'][0]
    with pytest.raises(ValueError, match='outside'):
        state.check_result({'decision': 'complete', 'reason': 'claim', 'uncertainties': [],
            'artifact': {'name': 'Draft 0', 'content': 'claim'},
            'evidence': [{'path': 'https://invented.example/', 'revision': 'fake', 'quote': 'claim'}]}, order, {})


def test_refetch_keeps_immutable_evidence_for_earlier_draft(tmp_path, monkeypatch):
    import threading
    from integra_runtime import research_check
    monkeypatch.setattr(web, 'fetch_url', fixture_fetch)
    host=Host(tmp_path);s=session(host,InternetProvider())
    spec=definition(1);spec['orders'][0]['inputs']=[]
    try:
        work.create(s,{'workflow_id':'research','definition':spec})
        runner=work.Runner(s,'research',threading.Event(),lambda *a,**k:None)
        original=web.tool(runner,'fetch_url',{'url':'https://example.com/'})
        def changed(url,**kwargs):return {**fixture_fetch(url,**kwargs),'text':'Changed page.'}
        monkeypatch.setattr(web,'fetch_url',changed)
        web.tool(runner,'fetch_url',{'url':'https://example.com/'})
        record=runner.journal.read()
        value={'decision':'complete','reason':'Original evidence','uncertainties':[],
            'artifact':{'name':'Draft 0','content':'Example evidence.'},
            'evidence':[{'path':original['path'],'revision':original['revision'],'quote':'Example evidence.'}]}
        checked=state.check_result(value,record['orders'][0],record['web_sources'],record['web_source_versions'])
        def save(r):r['orders'][0]['result']=checked;return r
        runner.journal.change(save)
        seen=[]
        def check(plan,sources,judge=None):
            seen.extend(sources);return {'status':'no_unsupported_found','note':'Saved sources checked.'}
        monkeypatch.setattr(research_check.grounding,'check',check)
        report=research_check.check(s,{'workflow_id':'research','order_id':'order0'})
        assert report['status']=='no_unsupported_found'
        assert [source['text'] for source in seen]==['Example evidence.']
        assert len(record['web_source_versions']['https://example.com/'])==2
    finally:s.close()
