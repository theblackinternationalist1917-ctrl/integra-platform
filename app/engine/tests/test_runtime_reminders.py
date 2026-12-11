"""Reminders the assistant sets: offered only to hosts that keep them (reminders.set and
reminders.list), given the local time each turn, and refused for a time that has passed."""
import json
from datetime import datetime, timedelta

from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session, reminder_time
from integra_runtime.providers import Response, StubProvider, ToolCall

KEEPS = ('vault.search', 'vault.read', 'vault.apply', 'reminders.set', 'reminders.list')


class Host:
    def __init__(self): self.saved = []
    def __call__(self, name, args, cancel):
        if name == 'vault.search': return []
        if name == 'reminders.set':
            self.saved.append(args); return {'id': f'r{len(self.saved)}', 'at': args['at']}
        if name == 'reminders.list':
            return {'reminders': [{**r, 'fired': False} for r in self.saved]}
        raise AssertionError(name)


def session(*responses, capabilities=KEEPS):
    host, events, provider = Host(), [], StubProvider(*responses)
    s = Session('s', '/nowhere', RuntimeConfig.from_dict({'verifier': 'rules'}), host, events.append,
                provider_factory=lambda config, **kw: provider, capabilities=capabilities)
    return s, host, provider


def offered(provider, n=0):
    return {t['function']['name'] for t in provider.calls[n]['tools']}


def test_reminder_tools_and_the_time_go_only_to_hosts_that_keep_reminders():
    s, _, provider = session(Response(text='Hello.'))
    s.run('t', 'hi'); s.close()
    assert {'set_reminder', 'list_reminders'} <= offered(provider)
    messages = provider.calls[0]['messages']
    assert 'Current local time' not in messages[0]['content'], 'the cached system prompt stays the same every turn'
    assert any(m['role'] == 'system' and m['content'].startswith('Current local time: ') for m in messages[1:])
    s, _, provider = session(Response(text='Hello.'), capabilities=KEEPS[:3])
    s.run('t', 'hi'); s.close()
    assert not {'set_reminder', 'list_reminders'} & offered(provider)
    assert not any('Current local time' in m['content'] for m in provider.calls[0]['messages'])


def test_the_assistant_sets_a_reminder_and_hears_it_back_in_words():
    at = (datetime.now() + timedelta(days=1)).replace(hour=9, minute=30, second=0, microsecond=0)
    s, host, provider = session(
        Response(tool_calls=[ToolCall('r', 'set_reminder', {'text': '  Call   the printer ', 'at': at.strftime('%Y-%m-%d %H:%M')})]),
        Response(tool_calls=[ToolCall('l', 'list_reminders', {})]),
        Response(text='Done.'))
    s.run('t', 'remind me tomorrow at 9:30 to call the printer'); s.close()
    assert host.saved == [{'text': 'Call the printer', 'at': int(at.astimezone().timestamp() * 1000)}]
    result = json.loads(provider.calls[1]['messages'][-1]['content'])
    assert result['ok'] and result['reminder']['at'].endswith('at 09:30') and result['reminder']['id'] == 'r1'
    listed = json.loads(provider.calls[2]['messages'][-1]['content'])
    assert listed['upcoming'][0]['text'] == 'Call the printer' and listed['already_shown'] == []


def test_a_time_that_has_passed_or_is_not_a_time_is_refused_with_how_to_fix_it():
    s, host, provider = session(
        Response(tool_calls=[ToolCall('r', 'set_reminder', {'text': 'x', 'at': '2001-01-01 10:00'})]),
        Response(tool_calls=[ToolCall('q', 'set_reminder', {'text': 'x', 'at': 'tomorrow morning'})]),
        Response(text='Sorry.'))
    s.run('t', 'remind me'); s.close()
    assert host.saved == []
    assert 'has passed' in json.loads(provider.calls[1]['messages'][-1]['content'])['error']
    assert 'YYYY-MM-DD HH:MM' in json.loads(provider.calls[2]['messages'][-1]['content'])['error']


def test_reminder_time_reads_the_iso_t_and_seconds():
    later = datetime.now() + timedelta(hours=2)
    assert reminder_time(later.strftime('%Y-%m-%dT%H:%M:%S')).tzinfo is not None


def test_offline_demo_keeps_citations_and_reviewed_edits_with_reminder_time_context():
    from integra_runtime.demo import DemoJudgments, DemoProvider
    from test_runtime import Host as VaultHost

    host, events = VaultHost(), []
    s = Session('demo', '/nowhere', RuntimeConfig.from_dict({'escalation_model': 'synthetic-demo'}),
                host, events.append, provider_factory=DemoProvider, judge_factory=DemoJudgments,
                demo=True, capabilities=KEEPS)
    try:
        s.run('answer', 'deadline', {'path': 'n.md'})
        assert events[-1]['status'] == 'completed'
        answered = next(e for e in events if e['type'] == 'answer')
        assert 'deadline is Friday' in answered['text'] and answered['sources'][0]['path'] == 'n.md'
        events.clear()
        s.run('edit', 'Friday => Monday', {'path': 'n.md'})
        assert events[-1]['status'] == 'completed'
        assert any(e['type'] == 'proposal' for e in events)
        assert host.applied == [], 'the synthetic edit still requires review'
    finally:
        s.close()
