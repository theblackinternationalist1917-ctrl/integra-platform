"""OpenUI is opt-in per host; its syntax survives streaming and conversation history."""
import pytest
from integra_runtime.config import RuntimeConfig
from integra_runtime.demo import DemoJudgments
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider
from test_runtime import Host


@pytest.mark.parametrize('enabled', [False, True])
def test_only_a_capable_host_gets_openui_instructions_and_answers_are_preserved(enabled):
    text = 'From the notes.\n```openui\nroot = Stack([Text("Friday")])\n```'
    provider = StubProvider(Response(text=text, model='synthetic'))
    events = []
    session = Session('s', 'scratch', RuntimeConfig(), Host(), events.append,
                      provider_factory=lambda *a, **kw: provider, judge_factory=DemoJudgments,
                      demo=True, capabilities=['ui.openui'] if enabled else [])
    try:
        session.run('t', 'Show the deadline.')
        system = provider.calls[0]['messages'][0]['content']
        assert ('This host supports interactive OpenUI views' in system) is enabled
        assert next(e['text'] for e in events if e['type'] == 'answer') == text
        assert ''.join(e['text'] for e in events if e['type'] == 'answer_delta') == text
    finally:
        session.close()


@pytest.mark.parametrize('view, expected', [('expanded', 'expanded into the main workspace'), ('panel', 'compact side panel')])
def test_model_gets_current_layout_on_each_turn(view, expected):
    provider = StubProvider(Response(text='Hello.', model='synthetic'))
    session = Session('s', 'scratch', RuntimeConfig(), Host(), lambda e: None,
                      provider_factory=lambda *a, **kw: provider, judge_factory=DemoJudgments,
                      demo=True, capabilities=['ui.openui'])
    try:
        session.run('t', 'Explain it.', active={'assistant_view': view})
        assert any(expected in m['content'] for m in provider.calls[0]['messages'] if m['role'] == 'system')
    finally:
        session.close()
