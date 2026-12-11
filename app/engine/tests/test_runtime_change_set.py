"""propose_change_set: one coherent change across several notes.

Two notes that only make sense changed together are staged as a set: the whole set is planned before
anything is staged, each note keeps its own card and its own verdict, and the set reports how far it
got so a partial landing is a reading rather than something the person has to count.

What this file is deliberately about: the engine's own seam. No app surface, no model.
"""
import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall
from integra_runtime.tools import validate_call

A = '# Marx\nSurplus value is extracted from labour.\nThe factory Act limited hours.\n'
B = '# Reading list\nStart with Capital, volume one.\nThen the Grundrisse.\n'


class Notes:
    """A vault of several notes, so a change can span them."""
    def __init__(self, notes=None):
        self.notes = dict(notes or {'a.md': A, 'b.md': B})
        self.applied = []
        self.refuse = set()          # paths whose apply the host refuses, as a moved-on editor would

    def _hash(self, text):
        from integra_runtime.evidence import content_hash
        return content_hash(text)

    def __call__(self, name, args, cancel):
        if name == 'vault.search':
            from integra_runtime.evidence import content_hash
            return [{'path': p, 'text': t, 'revision': content_hash(t)} for p, t in self.notes.items()]
        if name == 'vault.read':
            text = self.notes.get(args['path'])
            return {'content': text or '', 'revision': self._hash(text or ''), 'exists': text is not None,
                    'editor_revision': None, 'author': 'unknown'}
        if name == 'vault.apply':
            if args['path'] in self.refuse:
                return {'ok': False, 'conflict': True, 'message': 'the note changed while you were reviewing'}
            if self._hash(self.notes.get(args['path'], '')) != args['old_hash']:
                return {'ok': False, 'conflict': True}
            self.notes[args['path']] = args['new_text']
            self.applied.append(args['path'])
            return {'ok': True, 'path': args['path']}
        raise AssertionError(name)


def session(responses, notes=None):
    host = notes or Notes()
    events = []
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), host, events.append,
                provider_factory=lambda config, **kw: StubProvider(*responses))
    return s, events, host


def read_everything():
    return [ToolCall('r1', 'read_note', {'path': 'a.md'}), ToolCall('r2', 'read_note', {'path': 'b.md'})]


def change_set(*items, objective='Make the two notes agree on the Grundrisse'):
    return ToolCall('c', 'propose_change_set',
                    {'objective': objective,
                     'changes': [{'path': p, 'edits': [{'old_text': o, 'new_text': n}]} for p, o, n in items]})


def proposals(events):
    return [e for e in events if e['type'] == 'proposal']


def test_a_set_across_two_notes_is_one_objective_and_one_card_per_note():
    s, events, _ = session([Response(tool_calls=read_everything()),
                            Response(tool_calls=[change_set(('a.md', 'extracted from labour', 'taken from labour'),
                                                            ('b.md', 'Then the Grundrisse.', 'Then the Grundrisse, 1857-58.'))]),
                            Response(text='Two notes are ready for your review.')])
    try:
        s.run('t', 'make the two notes agree about the Grundrisse')
        cards = proposals(events)
        assert [c['proposal']['path'] for c in cards] == ['a.md', 'b.md']
        groups = {c['proposal']['change_set']['id'] for c in cards}
        assert len(groups) == 1                                     # one change, two notes
        assert [c['proposal']['change_set']['index'] for c in cards] == [0, 1]
        assert all(c['proposal']['change_set']['size'] == 2 for c in cards)
        assert all(c['proposal']['change_set']['objective'] for c in cards)
        announced = [e for e in events if e['type'] == 'change_set']
        assert len(announced) == 1 and announced[0]['change_set']['pending'] == 2
        assert announced[0]['change_set']['partial'] is False
        assert s.change_set_state(cards[0]['proposal']['change_set']['id'])['accepted'] == 0
    finally:
        s.close()


def test_a_set_that_cannot_be_built_in_full_stages_nothing_and_names_the_note():
    """The coherent half: a half-staged set would show a change that no longer does what it says."""
    s, events, host = session([Response(tool_calls=read_everything()),
                               Response(tool_calls=[change_set(('a.md', 'extracted from labour', 'taken from labour'),
                                                               ('b.md', 'a sentence this vault never held', 'x'))]),
                               Response(text='I could not stage that.')])
    try:
        s.run('t', 'make the two notes agree')
        errors = [e['error'] for e in events if e['type'] == 'tool' and e.get('error')]
        assert any('Change 2 (b.md)' in e and 'is not in the note text you have seen' in e for e in errors), errors
        assert proposals(events) == []                              # not even a.md was staged
        assert s.change_sets == {} and host.applied == []
    finally:
        s.close()

    # The negative control: the same set without the impossible note does stage, so the refusal above
    # is the bad item and not the tool failing at everything.
    s2, events2, _ = session([Response(tool_calls=read_everything()),
                              Response(tool_calls=[change_set(('a.md', 'extracted from labour', 'taken from labour'),
                                                              ('b.md', 'Then the Grundrisse.', 'Then the Grundrisse, 1857-58.'))]),
                              Response(text='Two notes are ready.')])
    try:
        s2.run('t', 'make the two notes agree')
        assert len(proposals(events2)) == 2
    finally:
        s2.close()


def test_one_note_of_a_set_named_once_and_accepted_alone_reports_the_set_as_partial():
    s, events, host = session([Response(tool_calls=read_everything()),
                               Response(tool_calls=[change_set(('a.md', 'extracted from labour', 'taken from labour'),
                                                               ('b.md', 'Then the Grundrisse.', 'Then the Grundrisse, 1857-58.'))]),
                               Response(text='Two notes are ready.')])
    try:
        s.run('t', 'make the two notes agree')
        first, second = [c['proposal_id'] for c in proposals(events)]
        result = s.accept(first)
        assert result['ok'] and host.notes['a.md'].count('taken from labour') == 1
        state = result['change_set']
        assert (state['accepted'], state['pending'], state['size']) == (1, 1, 2)
        assert state['partial'] is True and state['remaining'] == ['b.md']
        done = s.accept(second)
        assert done['change_set']['partial'] is False and done['change_set']['pending'] == 0
        assert host.notes['b.md'].count('1857-58') == 1
    finally:
        s.close()


def test_a_note_the_vault_refuses_leaves_the_rest_of_the_set_acceptable_and_says_it_landed_in_part():
    notes = Notes(); notes.refuse = {'b.md'}
    s, events, host = session([Response(tool_calls=read_everything()),
                               Response(tool_calls=[change_set(('a.md', 'extracted from labour', 'taken from labour'),
                                                               ('b.md', 'Then the Grundrisse.', 'Then the Grundrisse, 1857-58.'))]),
                               Response(text='Two notes are ready.')], notes=notes)
    try:
        s.run('t', 'make the two notes agree')
        first, second = [c['proposal_id'] for c in proposals(events)]
        assert s.accept(first)['ok']
        refused = s.accept(second)
        assert refused['ok'] is False and refused.get('conflict')
        state = refused['change_set']
        assert (state['accepted'], state['refused'], state['pending']) == (1, 1, 0)
        assert state['partial'] is True                             # one of the two landed, and it says so
        assert host.notes['b.md'] == B                              # the refused note was not half-written
    finally:
        s.close()


def test_a_full_access_refusal_is_counted_and_the_reply_says_the_set_landed_in_part():
    """The gate's finding 1: an uncounted refusal read as "still pending" with nothing pending."""
    notes = Notes(); notes.refuse = {'b.md'}
    s, events, host = session([Response(tool_calls=read_everything()), Response(text='ready')], notes=notes)
    try:
        s.run('t', 'prepare')
        s.permissions = 'full-access'
        result = s.tool_propose_change_set({'objective': 'same', 'changes': [
            {'path': 'a.md', 'edits': [{'old_text': 'extracted from labour', 'new_text': 'taken from labour'}]},
            {'path': 'b.md', 'edits': [{'old_text': 'Then the Grundrisse.',
                                        'new_text': 'Then the Grundrisse, 1857-58.'}]}]}, 'change')
        state = result['change_set']
        assert (state['accepted'], state['refused'], state['pending']) == (1, 1, 0)
        assert state['partial'] is True
        assert 'Nothing is written yet' not in result['note']
        assert '1 of 2 notes were written' in result['note'], result['note']
        assert host.applied == ['a.md']
    finally:
        s.close()


def test_a_note_refined_after_it_was_staged_keeps_its_place_in_the_set():
    """The gate's finding 2: the refined note's new proposal left the set, so the set read 1 pending
    with nothing on screen. The refinement is the same note changed again."""
    s2, events2, host2 = session([Response(tool_calls=read_everything()), Response(text='ready')])
    try:
        s2.run('t', 'prepare')
        staged = s2.tool_propose_change_set({'objective': 'same', 'changes': [
            {'path': 'a.md', 'edits': [{'old_text': 'extracted from labour', 'new_text': 'taken from labour'}]},
            {'path': 'b.md', 'edits': [{'old_text': 'Then the Grundrisse.',
                                        'new_text': 'Then the Grundrisse, 1857-58.'}]}]}, 'change')
        ident = staged['change_set']['id']
        refined = s2.tool_edit_note({'path': 'a.md', 'reason': 'refine',
                                     'edits': [{'old_text': 'taken from labour',
                                                'new_text': 'derived from labour'}]}, 'change')
        assert refined['proposal_id'] != [c['proposal_id'] for c in proposals(events2)][0]
        state = s2.change_set_state(ident)
        assert (state['size'], state['pending'], state['remaining']) == (2, 2, ['a.md', 'b.md']), state
        assert s2.proposals[refined['proposal_id']]['change_set']['id'] == ident
        for one in list(s2.proposals):
            assert s2.accept(one)['ok']
        done = s2.change_set_state(ident)
        assert (done['accepted'], done['pending'], done['partial']) == (2, 0, False), done
        assert 'derived from labour' in host2.notes['a.md']
        assert '1857-58' in host2.notes['b.md']
    finally:
        s2.close()


def test_the_schema_rejects_a_set_item_without_edits_and_a_set_that_names_a_note_twice():
    validate_call('propose_change_set', {'objective': 'x', 'changes': [
        {'path': 'a.md', 'edits': [{'old_text': 'a', 'new_text': 'b'}]}]}, general=False)
    with pytest.raises(ValueError):
        validate_call('propose_change_set', {'objective': 'x', 'changes': [{'path': 'a.md'}]}, general=False)
    s, events, _ = session([Response(tool_calls=read_everything()),
                            Response(tool_calls=[change_set(('a.md', 'extracted from labour', 'x'),
                                                            ('a.md', 'factory Act', 'y'))]),
                            Response(text='Named twice.')])
    try:
        s.run('t', 'change one note twice in a set')
        errors = [e['error'] for e in events if e['type'] == 'tool' and e.get('error')]
        assert any('appears twice' in e for e in errors), errors
        assert proposals(events) == []
    finally:
        s.close()
