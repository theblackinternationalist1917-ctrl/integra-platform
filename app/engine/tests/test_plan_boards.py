import pytest
from integra_runtime import plan_boards

class Session:
    def __init__(self):
        self.calls = []
    def host_call(self, name, args):
        self.calls.append((name, args))
        return {'key': 'plan', 'revision': 'revision', 'overview': {'kind': 'note'}}
    def journaled(self, kind, intent, dispatch, outcome):
        result = dispatch('operation')
        assert outcome(result)['status'] == 'applied'
        return result

def test_board_tools_forward_revisions_and_read_the_canonical_overview():
    s = Session()
    plan_boards.inspect(s, {'source': {'plan': 'plan'}})
    assert s.calls[-1] == ('boards.overview', {'plan': 'plan'})
    command = {'operationId': 'one', 'source': {'plan': 'plan'}, 'expectedRevision': 'revision',
               'changes': [{'action': 'editCard', 'id': 'card', 'patch': {'title': 'Read'}}]}
    plan_boards.apply(s, command)
    assert s.calls[-1] == ('boards.apply', command)

def test_models_cannot_complete_board_work_or_manufacture_credentials():
    s = Session()
    for action in ['complete', 'declareCompletion', 'pair', 'publishRequirements', 'source']:
        with pytest.raises(ValueError, match='content and organization'):
            plan_boards.apply(s, {'changes': [{'action': action}]})
    assert s.calls == []


def test_group_tools_forward_the_same_revision_checked_host_contract():
    s = Session()
    plan_boards.groups(s, {})
    assert s.calls[-1] == ('boards.groups', {})
    command = {'operationId': 'two', 'source': {'workflow': 'shared'}, 'expectedRevision': 7,
               'action': 'configureResponsibility', 'expectedRequirementRevision': 2,
               'requirement': {'item': 'report', 'policy': 'assigned', 'people': ['person'], 'excused': []}}
    plan_boards.coordinate(s, command)
    assert s.calls[-1] == ('boards.coordinate', command)


def test_group_models_cannot_send_private_requests_activate_protocol_or_sign_completions():
    s = Session()
    for action in ['support', 'prepare', 'activate', 'complete', 'declareCompletion', 'pair']:
        with pytest.raises(ValueError, match='responsibility commands'):
            plan_boards.coordinate(s, {'action': action})
    assert s.calls == []
