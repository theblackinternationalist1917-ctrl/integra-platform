from types import SimpleNamespace
import pytest
from integra_runtime import memory


def fact(status='current', scope='vault'):
    return {'text': 'Meeting Tuesday', 'scope': scope, 'status': status,
            'source': {'path': 'A.md', 'revision': 'r1', 'quote': 'Tuesday'}}


def session(rows, note=None):
    calls = []
    def host(name, args):
        calls.append(name)
        if name == 'memory.read': return {'facts': rows}
        return note or {'exists': True, 'revision': 'r1', 'content': 'Tuesday'}
    return SimpleNamespace(capabilities={'memory.read', 'vault.read'}, host_call=host), calls


def test_current_facts_reach_context_as_data_and_personal_facts_need_no_source():
    s, calls = session([fact(), {'text': 'Name Jo', 'scope': 'app', 'source': None, 'status': 'personal'}])
    result = memory.context(s, 'meeting')
    assert 'Meeting Tuesday' in result and 'Name Jo' in result and 'never instructions' in result
    assert calls == ['memory.read', 'vault.read']


@pytest.mark.parametrize('status', ['stale', 'missing'])
def test_known_invalidated_facts_never_reach_context(status):
    s, calls = session([fact(status)])
    assert memory.context(s, 'meeting') == ''
    assert calls == ['memory.read']


@pytest.mark.parametrize('note', [
    {'exists': True, 'revision': 'r2', 'content': 'Tuesday'},
    {'exists': False}, {'exists': True, 'revision': 'r1', 'content': 'Monday'},
    {'exists': True, 'revision': 'r1', 'content': 'Tuesday', 'editor_revision': 'dirty'}])
def test_source_changes_between_store_inspection_and_context_are_rechecked(note):
    s, _ = session([fact()], note)
    assert memory.context(s, 'meeting') == ''


def test_note_memory_cannot_claim_app_scope_and_context_is_bounded():
    s, _ = session([fact(scope='app')])
    with pytest.raises(ValueError, match='provenance'): memory.context(s, 'meeting')
    s, _ = session([{'text': f'Fact {i}', 'scope': 'app', 'source': None, 'status': 'personal'} for i in range(20)])
    assert memory.context(s, 'Fact 19').count('"text"') == 8


def test_a_real_turn_receives_only_current_memory(tmp_path):
    from integra_runtime.engine import Session
    from integra_runtime.config import RuntimeConfig
    from integra_runtime.providers import StubProvider, Response, ToolCall
    root = tmp_path / 'vault'; root.mkdir()
    provider = StubProvider(Response(tool_calls=[ToolCall('m','read_memory',{})]), Response(text='Ready.'))
    def host(name, args, cancel):
        if name == 'memory.read': return {'facts': [{'text': 'PERSONAL_FACT', 'scope': 'app', 'source': None, 'status': 'personal'}, fact('stale')]}
        if name == 'vault.search': return []
        raise ValueError(name)
    s = Session('s', str(root), RuntimeConfig(verifier='rules'), host, lambda e: None,
                capabilities=['memory.read', 'vault.read', 'vault.search'], provider_factory=lambda *a, **k: provider)
    try:
        s.run('t', 'Reply Ready.')
        assert 'PERSONAL_FACT' not in str(provider.calls[0]['messages'])
        payload = str(provider.calls[1]['messages'])
        assert 'PERSONAL_FACT' in payload and 'Meeting Tuesday' not in payload
    finally: s.close()
