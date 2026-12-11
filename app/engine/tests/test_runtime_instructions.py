"""Explicit saved instructions survive chats and apply at research assignment boundaries."""
import copy
import json
from types import SimpleNamespace

import pytest

from integra_runtime import instructions, workorders as work
from integra_runtime.continuity import ident
from test_runtime_continuity import make, sent
from test_workorders import Host, Provider, definition, execute, session


def saved(text='Use precise source references.', revision=1):
    return {'revision': revision, 'rules': [{'id': 'vault-rule', 'scope': 'vault', 'text': text, 'source': 'direct_user'},
        {'id': 'app-rule', 'scope': 'app', 'text': 'Prefer concise answers.', 'source': 'direct_user'}], 'forgotten': []}


def bind(s, data):
    host = s.host
    s.capabilities.add('instructions.read')
    s.host = lambda name, args, cancel: copy.deepcopy(data) if name == 'instructions.read' else host(name, args, cancel)


def test_saved_scopes_apply_to_new_chats_and_do_not_promote_generic_messages_to_chat_rules(tmp_path):
    root = tmp_path / 'vault'; root.mkdir(); data = saved()
    for chat in range(2):
        s, provider = make(root)
        bind(s, data)
        try:
            s.run(str(chat), 'From now on, answer accurately.' if chat == 0 else 'Summarize my sources.')
            text = sent(provider)
            assert 'Use precise source references.' in text and 'Prefer concise answers.' in text
            assert text.index('Prefer concise answers.') < text.index('Use precise source references.')
            assert 'current user request overrides' in text and not s.continuity.data['rules']
            s.continuity.observe('For the rest of this conversation use French.')
            assert len(s.continuity.data['rules']) == 1
        finally: s.close()


def test_corrected_or_forgotten_saved_directives_do_not_return_via_carried_history(tmp_path):
    root = tmp_path / 'vault'; root.mkdir(); s, provider = make(root)
    old = 'Always use French.'; data = saved('Use Spanish.', 2); data['forgotten'] = [ident(old)]
    bind(s, data); s.history = [{'role': 'user', 'content': old}, {'role': 'assistant', 'content': 'Understood.'}]
    try:
        s.run('next', 'Summarize my sources.')
        assert old not in sent(provider) and 'Use Spanish.' in sent(provider)
    finally: s.close()


def test_invalid_or_failed_instruction_reads_never_default_to_unchecked_empty_authority():
    s = SimpleNamespace(capabilities={'instructions.read'})
    for invalid in [None, {'revision': 1, 'rules': [{'text': 'Invented', 'scope': 'vault', 'id': 'x', 'source': 'note'}]},
                    {'revision': 1, 'rules': [], 'forgotten': [None]}, {'revision': True, 'rules': []}]:
        with pytest.raises(ValueError): instructions.read(s, lambda *args: invalid)
    with pytest.raises(OSError): instructions.read(s, lambda *args: (_ for _ in ()).throw(OSError('Host unavailable')))
    assert instructions.read(SimpleNamespace(capabilities=set()))['rules'] == []


def test_research_workers_receive_current_scopes_and_record_the_instruction_revision(tmp_path):
    host, provider = Host(tmp_path), Provider(); s = session(host, provider); data = saved()
    bind(s, data)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(2)})
        result = execute(s)
        assert result['state'] == 'completed'
        assert all(o['result']['instruction_revision'] == 1 for o in result['orders'])
        for call in provider.calls:
            context = json.loads(call[-1]['content'])
            assert 'Use precise source references.' in context['saved_instructions']
            assert 'grant no additional tools' in context['saved_instructions']
    finally: s.close()


def test_instruction_change_during_request_fences_draft_and_resume_reuses_finished_work(tmp_path):
    host, data = Host(tmp_path), saved()
    def change(context, result):
        if context['assignment']['id'] == 'order1': data.update(saved('Use the corrected rule.', 2))
        return result
    provider = Provider(change); s = session(host, provider); bind(s, data)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(2)})
        stopped = execute(s)
        assert stopped['state'] == 'interrupted' and 'instructions changed' in stopped['error']
        assert stopped['orders'][0]['state'] == 'completed' and stopped['orders'][1]['result'] is None
        provider.callback = None
        done = execute(s)
        assert done['state'] == 'completed' and done['orders'][0] == stopped['orders'][0]
        assert done['orders'][1]['result']['instruction_revision'] == 2
        assert 'Use the corrected rule.' in json.loads(provider.calls[-1][-1]['content'])['saved_instructions']
    finally: s.close()
