"""Shared workflow tools delegate to the host; there is no second progression engine."""
import json
from pathlib import Path
import pytest
from integra_runtime import shared_workflows as wf

class Session:
    def __init__(self, version=1):
        self.capabilities = {'workflows.capabilities', 'workflows.inspect', 'workflows.apply'}
        self.calls = []
        self.version = version
    def host_call(self, name, args):
        self.calls.append((name, args))
        return {'version': self.version} if name.endswith('capabilities') else {'id': 'p', 'revision': 3, 'record': 'hash'}
    def journaled(self, kind, intent, dispatch, outcome):
        return dispatch('journal_operation')

def test_contract_fixture_is_shared_with_gui_when_source_checkout_is_present():
    fixture = wf.contract()
    assert fixture['version'] == 1
    gui = Path(__file__).resolve().parents[2] / 'Integra GUI/contracts/workflow-v1.json'
    if gui.exists():
        assert json.loads(gui.read_text()) == fixture

def test_commands_forward_revision_and_idempotency_without_progression_in_prompts():
    s = Session()
    command = {'operationId': 'bounded_1', 'action': 'edit', 'workflow': 'p', 'expectedRevision': 2, 'patch': {'title': 'Research'}}
    assert wf.apply_command(s, {'command': command})['revision'] == 3
    assert s.calls[-1] == ('workflows.apply', command)
    wf.inspect_workflow(s, {'workflow': 'p'})
    assert s.calls[-1] == ('workflows.inspect', {'workflow': 'p'})

def test_models_have_no_completion_or_secret_capability():
    s = Session()
    for action in ('declareCompletion', 'prepareCredentials', 'pair', 'saveLearning'):
        with pytest.raises(ValueError, match='direct user'):
            wf.apply_command(s, {'command': {'action': action}})
    assert not any(name.endswith('declareCompletion') for name, _ in s.calls)
    with pytest.raises(ValueError, match='Incompatible'):
        wf.inspect_workflow(Session(version=99), {})
    s.capabilities = set()
    with pytest.raises(ValueError, match='does not support'):
        wf.inspect_workflow(s, {})
