"""Every model request is accounted for: priced where a price is known, failures included, summed per turn."""
import io
import json
import pytest
from integra_runtime import metering
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session, accepts
from integra_runtime.providers import ProviderError, Response, StubProvider, ToolCall
from integra_runtime.server import Server
from integra_runtime.demo import DemoJudgments
from test_runtime_plans import setup as plan_setup


def rows(events, source=None):
    return [e for e in events if e['type'] == 'accounting' and (source is None or e['source'] == source)]


def test_cached_input_is_priced_at_its_own_rate_and_unknown_models_stay_unpriced():
    prices = metering.price(RuntimeConfig(), 'deepseek-flash')
    # 1M input of which 600k cached, 100k output: 400k x 0.30 + 600k x 0.006 + 100k x 1.20 per million
    assert metering.usd(prices, 1_000_000, 600_000, 100_000) == pytest.approx(0.12 + 0.0036 + 0.12)
    assert metering.price(RuntimeConfig(), 'someone-elses-model') is None
    own = RuntimeConfig.from_dict({'prices': {'someone-elses-model': {'input': 1, 'cached_input': 0.1, 'output': 2}}})
    assert metering.usd(metering.price(own, 'someone-elses-model'), 10, 0, 5) == pytest.approx(20e-6)
    with pytest.raises(ValueError):
        RuntimeConfig.from_dict({'prices': {'m': {'input': -1, 'cached_input': 0, 'output': 0}}})


def test_metering_keeps_streaming_and_records_a_failed_request():
    events = []
    provider = metering.meter(StubProvider(), RuntimeConfig(), lambda kind, **kw: events.append({'type': kind, **kw}))
    assert accepts(provider, 'on_text') and accepts(provider, 'on_thinking')
    def refuse(*a, **k): raise ProviderError(503, 'busy')
    failing = type('P', (), {'model': 'deepseek-flash', 'complete': staticmethod(refuse)})()
    metering.meter(failing, RuntimeConfig(), lambda kind, **kw: events.append({'type': kind, **kw}))
    with pytest.raises(ProviderError): failing.complete([])
    assert events[-1]['ok'] is False and events[-1]['http_status'] == 503 and events[-1]['usd'] is None


def test_a_turn_ends_with_its_totals_by_source():
    config = RuntimeConfig.from_dict({'verifier': 'rules', 'prices': {'synthetic': {'input': 1, 'cached_input': 0.5, 'output': 2}}})
    provider = StubProvider(Response(text='', model='synthetic', input_tokens=100, cached_input_tokens=40, output_tokens=10,
                                     tool_calls=[ToolCall('c', 'list_reminders', {})]),
                            Response(text='Nothing is due.', model='synthetic', input_tokens=120, output_tokens=5))
    events = []
    host = lambda name, args, cancel: [] if name == 'vault.search' else {'reminders': []}
    s = Session('s', '/nowhere', config, host, events.append, provider_factory=lambda c, **kw: provider,
                judge_factory=DemoJudgments, capabilities=('reminders.set', 'reminders.list'))
    try: s.run('t', 'what is due?')
    finally: s.close()
    done = events[-1]
    assert done['type'] == 'done' and done['status'] == 'completed'
    reasoning = done['totals']['by_source']['reasoning']
    assert reasoning['requests'] == 2 and reasoning['input_tokens'] == 220 and reasoning['cached_input_tokens'] == 40
    # (60 + 120) x 1 + 40 x 0.5 + 15 x 2, per million
    assert done['totals']['usd_known'] == pytest.approx(230e-6)
    assert done['totals']['cost_complete'] is True


def test_the_planner_inside_a_turn_is_accounted_for_but_not_against_the_turn_cap():
    s, saved, events, _, _ = plan_setup(planner=StubProvider(Response(text=json.dumps({'title': 'Move house', 'summary': 'x',
        'branches': [{'title': 'Prepare', 'summary': 'x', 'goals': [{'title': 'Pack', 'detail': 'x', 'kind': 'task',
        'offset_days': 3, 'sources': [], 'children': []}]}]}), input_tokens=5000, output_tokens=900)))
    try: s.run('t', 'Create an Integra plan to move house')
    finally: s.close()
    assert len(rows(events, 'reasoning')) == 4          # read, plan tool, final answer and planner
    assert s.tokens < 5000                              # the planner's tokens never stop the assistant's turn
    assert events[-1]['totals']['by_source']['reasoning']['input_tokens'] >= 5000


def test_denied_broader_access_is_recorded_without_the_command():
    events = []
    host = lambda name, args, cancel: {'approved': False} if name == 'permission.request' else []
    s = Session('s', '/nowhere', RuntimeConfig.from_dict({'verifier': 'rules', 'web_reader': 'builtin'}), host,
                events.append, judge_factory=DemoJudgments)
    s.general = True; s.prepare('t')
    try: assert not s.permitted('shell_broader',{'command':'echo private-command-marker','reason':'Broader access'})
    finally: s.close()
    permission = [e for e in events if e['type'] == 'permission']
    assert permission == [{**permission[0], 'scope': 'shell_broader', 'approved': False}]
    assert 'private-command-marker' not in json.dumps(permission)


def test_public_page_reads_do_not_request_permission(monkeypatch):
    from integra_runtime import engine
    monkeypatch.setattr(engine,'fetch_url',lambda url,*a,**k:{'path':url,'text':'Public page text','status':200})
    def host(*a):raise AssertionError('Public page reads need no host approval')
    s=Session('s','/nowhere',RuntimeConfig(verifier='rules',web_reader='builtin'),host,lambda e:None)
    s.general=True;s.prepare('t');s.judge=s.judge_factory(s.config,lambda *a,**k:None)
    try:assert s.tool_fetch_url({'url':'https://example.com/page'},'read it')['evidence']
    finally:s.close()


def test_metadata_traces_name_tools_and_actions_but_keep_their_arguments_out(tmp_path):
    trace = tmp_path / 'trace.jsonl'
    server = Server(io.StringIO(), io.StringIO(), RuntimeConfig(trace_path=str(trace)))
    server.send({'type': 'tool', 'name': 'shell', 'arguments': {'command': 'cat SECRET'}, 'status': 'started'})
    server.send({'type': 'action', 'action': 'compact_context', 'executed': True, 'messages': 3})
    tool, action = [json.loads(line) for line in trace.read_text().splitlines()]
    assert tool['name'] == 'shell' and 'arguments' not in tool and 'SECRET' not in trace.read_text()
    assert action['action'] == 'compact_context'
