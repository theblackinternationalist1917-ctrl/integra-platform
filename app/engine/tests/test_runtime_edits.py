"""edit_note: the model sends only what changes; the engine assembles the note.

The same verification, review and undo as a full rewrite — at a fraction of the output tokens,
and without the 4,096-token output ceiling that made long notes uneditable.
"""
import json

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import READ_CHARS, Session
from integra_runtime.providers import Response, StubProvider, ToolCall
from integra_runtime.tools import validate_call
from test_runtime import Host

NOTE = 'Meeting notes.\nThe quote was 1,240 from Harbour Print.\nBen will follow up.\nThe quote was reviewed.\n'


def run(*responses, text=NOTE, read_first=False):
    if read_first:
        responses=(Response(tool_calls=[ToolCall('read','read_note',{'path':'n.md'})]), *responses)
    host = Host(); host.text = text
    events = []
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), host, events.append,
                provider_factory=lambda config, **kw: StubProvider(*responses))
    try:
        s.run('t', 'change the Harbour Print quote to 1,180')
        return s, events, host
    finally:
        pass


def edit(*pairs, reason='Asked'):
    return ToolCall('e', 'edit_note', {'path': 'n.md', 'edits': [{'old_text': o, 'new_text': n} for o, n in pairs], 'reason': reason})


def tool_results(events):
    return [e for e in events if e['type'] == 'tool' and e.get('status') == 'finished']


def test_an_edit_to_previously_read_text_changes_only_that_text():
    s, events, host = run(Response(tool_calls=[edit(('1,240 from Harbour', '1,180 from Harbour'))]), Response(text='Done.'), read_first=True)
    proposal = next(e for e in events if e['type'] == 'proposal')['proposal']
    assert proposal['new_text'] == NOTE.replace('1,240', '1,180')
    assert proposal['verification']['hunks']                  # a diff for the review card, not two whole notes
    assert len([e for e in events if e['type'] == 'tool' and e.get('name') == 'read_note' and e.get('status') == 'started']) == 1
    s.accept(next(e for e in events if e['type'] == 'proposal')['proposal_id'])
    assert host.text == NOTE.replace('1,240', '1,180')
    s.close()


def test_text_the_model_has_not_seen_or_that_is_ambiguous_is_refused_with_a_way_forward():
    s, events, _ = run(Response(tool_calls=[edit(('The quote was', 'The price was'))]),
                       Response(tool_calls=[edit(('a sentence it never saw', 'x'))]), Response(text='Stopped.'), read_first=True)
    errors = [e['error'] for e in tool_results(events) if e.get('error')]
    assert any('occurs 2 times' in e and 'more surrounding text' in e for e in errors), errors
    assert any('not in the note text you have seen' in e for e in errors), errors
    assert not [e for e in events if e['type'] == 'proposal']
    s.close()


def test_two_edits_to_one_note_become_one_proposal():
    s, events, _ = run(Response(tool_calls=[edit(('1,240', '1,180'))]),
                       Response(tool_calls=[edit(('Ben will follow up.', 'Ben will follow up on Monday.'))]),
                       Response(text='Done.'), read_first=True)
    proposals = [e for e in events if e['type'] == 'proposal']
    withdrawn = [e for e in events if e['type'] == 'proposal_withdrawn']
    assert len(proposals) == 2 and withdrawn and withdrawn[0]['proposal_id'] == proposals[0]['proposal_id']
    assert proposals[-1]['proposal']['new_text'] == NOTE.replace('1,240', '1,180').replace('follow up.', 'follow up on Monday.')
    assert list(s.proposals) == [proposals[-1]['proposal_id']]
    s.close()


@pytest.mark.parametrize('args', [
    {'path': 'n.md', 'edits': [], 'reason': 'r'},
    {'path': 'n.md', 'edits': [{'old_text': 'a'}], 'reason': 'r'},
    {'path': 'n.md', 'edits': [{'old_text': 'a', 'new_text': 1}], 'reason': 'r'},
    {'path': 'n.md', 'edits': 'a -> b', 'reason': 'r'},
])
def test_malformed_edits_are_refused_before_anything_runs(args):
    with pytest.raises(ValueError):
        validate_call('edit_note', args, False)


# --- efficiency: big outputs, repeated reads, parallel reads, a stable prompt prefix ---------------

def test_a_big_command_output_keeps_its_head_and_tail_and_saves_the_rest():
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules', 'max_tool_chars': 1000}), Host(), lambda e: None)
    try:
        text, path = s.spill('shell', ''.join(f'line {i}\n' for i in range(2000)))
        assert len(text) < 1300 and 'line 0\n' in text and 'line 1999\n' in text and path.startswith('outputs/')
        from pathlib import Path
        assert (Path(s.scratch.name) / path).read_text().count('\n') == 2000
        assert s.spill('shell', 'short') == ('short', None)
    finally:
        s.close()


def test_reading_the_same_window_twice_in_a_turn_points_back_instead_of_resending():
    s, events, _ = run(Response(tool_calls=[ToolCall('r1', 'read_note', {'path': 'n.md'})]),
                       Response(tool_calls=[ToolCall('r2', 'read_note', {'path': 'n.md'})]), Response(text='Done.'))
    s.close()
    host = Host(); host.text = NOTE; calls = []
    class Recording(StubProvider):
        def complete(self, messages, tools=None):
            calls.append(messages[-1]); return super().complete(messages, tools)
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), host, lambda e: None,
                provider_factory=lambda config, **kw: Recording(
                    Response(tool_calls=[ToolCall('r1', 'read_note', {'path': 'n.md'})]),
                    Response(tool_calls=[ToolCall('r2', 'read_note', {'path': 'n.md'})]), Response(text='Done.')))
    s.run('t', 'read it twice'); s.close()
    second = json.loads(calls[2]['content'])
    assert second.get('unchanged') is True and second['evidence_ids']


def test_several_reads_in_one_step_run_side_by_side():
    import threading, time as _time
    host = Host(); host.text = NOTE; active, peak = [0], [0]; lock = threading.Lock()
    def slow(name, args, cancel):
        if name == 'vault.read':
            with lock: active[0] += 1; peak[0] = max(peak[0], active[0])
            _time.sleep(0.2)
            with lock: active[0] -= 1
        return host(name, args, cancel)
    reads = [ToolCall(f'r{i}', 'read_note', {'path': 'n.md', 'start_line': i}) for i in (1, 2, 3)]
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), slow, lambda e: None,
                provider_factory=lambda config, **kw: StubProvider(Response(tool_calls=reads), Response(text='Done.')))
    s.run('t', 'read three parts'); s.close()
    assert peak[0] >= 2


def test_history_is_trimmed_in_one_step_so_the_prompt_prefix_stays_stable():
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), Host(), lambda e: None)
    s.history = [{'role': 'user', 'content': str(i)} for i in range(24)]
    s.trim_history(); assert len(s.history) == 24
    s.history.append({'role': 'user', 'content': '24'}); s.trim_history()
    assert [m['content'] for m in s.history] == [str(i) for i in range(13, 25)]
    s.close()


def test_reading_a_long_paragraph_note_in_windows_misses_nothing():
    """Transcriptions have paragraphs of hundreds of words: 80 of their lines far exceed one window.
    Each read holds as many whole lines as fit and says where to continue, so no line is skipped."""
    note = ''.join(f'Paragraph {i}: ' + 'word ' * 140 + '\n' for i in range(1, 121))
    host = Host(); host.text = note
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), host, lambda e: None)
    s.prepare('t'); s.judge = s.judge_factory(s.config, lambda *a, **k: None)
    seen, start, windows = [], 1, 0
    try:
        while start:
            result = s.execute('read_note', {'path': 'n.md', 'start_line': start}, 'read it all')
            ev = result['evidence'][0]
            assert len(ev['text']) <= READ_CHARS and ev['text'].count('\n') == ev['end_line'] - ev['start_line'] + 1
            seen += [int(line.split(':')[0].split()[1]) for line in ev['text'].splitlines()]
            start = result.get('next_start_line'); windows += 1
            assert result['has_more'] == bool(start)
    finally:
        s.close()
    assert seen == list(range(1, 121)) and windows > 1


def test_evidence_ids_never_reach_a_note():
    eid = 'e' + 'a' * 16
    s, events, _ = run(Response(tool_calls=[edit(('Ben will follow up.', f'Ben will follow up on Monday [{eid}].'),
                                                 reason=f'As the note says [{eid}]')]), Response(text='Done.'), read_first=True)
    proposal = next(e for e in events if e['type'] == 'proposal')['proposal']
    assert '[e' not in proposal['new_text'] and '[e' not in proposal['reason']
    assert 'Ben will follow up on Monday.' in proposal['new_text']
    s.close()


def test_a_long_transcription_can_be_edited():
    long = NOTE + ''.join(f'Paragraph {i} of a long transcription, ' + 'text ' * 150 + '\n' for i in range(900))
    assert len(long) > 600_000
    s, events, _ = run(Response(tool_calls=[edit(('1,240 from Harbour', '1,180 from Harbour'))]), Response(text='Done.'), text=long, read_first=True)
    assert next(e for e in events if e['type'] == 'proposal')['proposal']['new_text'] == long.replace('1,240', '1,180')
    s.close()


# --- find_in_note: locate before reading -----------------------------------------------------

LONG_NOTE = ''.join(f'Paragraph {i}: ' + 'text of the pamphlet ' * 40 + ('Kollontia spoke here. ' if i == 57 else '') + '\n'
                    for i in range(1, 121))


def test_find_in_note_locates_a_mention_and_an_edit_needs_no_read():
    s, events, host = run(Response(tool_calls=[ToolCall('f', 'find_in_note', {'path': 'n.md', 'text': 'kollontia'})]),
                          Response(tool_calls=[edit(('Kollontia spoke', 'Kollontai spoke'))]), Response(text='Done.'), text=LONG_NOTE)
    proposal = next(e for e in events if e['type'] == 'proposal')['proposal']
    assert proposal['new_text'] == LONG_NOTE.replace('Kollontia', 'Kollontai')
    assert not [e for e in events if e['type'] == 'tool' and e.get('name') == 'read_note']
    s.close()


def test_find_in_note_counts_every_match_and_shows_a_bounded_few():
    host = Host(); host.text = LONG_NOTE
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), host, lambda e: None)
    s.prepare('t'); s.judge = s.judge_factory(s.config, lambda *a, **k: None)
    try:
        one = s.execute('find_in_note', {'path': 'n.md', 'text': 'KOLLONTIA  spoke'}, 'q')
        assert one['matches'] == 1 and one['match_lines'] == [57]
        ev = one['evidence'][0]
        assert 'Kollontia spoke' in ev['text'] and ev['text'] in LONG_NOTE and ev['start_line'] == ev['end_line'] == 57
        many = s.execute('find_in_note', {'path': 'n.md', 'text': 'pamphlet'}, 'q')
        assert many['matches'] == 120 and len(many['match_lines']) == 120 and 'note' in many
        assert sum(len(e['text']) for e in many['evidence']) <= 12000
        assert s.execute('find_in_note', {'path': 'n.md', 'text': 'absent words'}, 'q')['matches'] == 0
    finally:
        s.close()


def test_an_edit_the_verifier_cannot_account_for_is_proposed_with_its_warning():
    from integra_runtime.demo import DemoJudgments
    class Doubts(DemoJudgments):
        def edit(self, *a, **k):
            return {'allowed': False, 'verifier': 'local', 'decisions': [{'reason': 'Adds something the request did not ask for: x'}]}
    host = Host(); host.text = NOTE; events = []
    s = Session('s', 'scratch', RuntimeConfig(), host, events.append, judge_factory=Doubts,
                provider_factory=lambda config, **kw: StubProvider(Response(tool_calls=[ToolCall('r','read_note',{'path':'n.md'})]),
                                                                  Response(tool_calls=[edit(('Ben will follow up.', 'Ben will follow up. x'))]),
                                                                  Response(text='Done.')))
    s.run('t', 'change it'); s.close()
    proposal = next(e for e in events if e['type'] == 'proposal')['proposal']
    assert proposal['verification']['warnings'] == ['Adds something the request did not ask for: x']
    assert host.text == NOTE                                   # proposed, not written


def test_emptying_an_existing_note_is_never_proposed_whatever_the_verifier_says():
    s, events, host = run(Response(tool_calls=[edit((NOTE.rstrip('\n'), ''))]), Response(text='Stopped.'), read_first=True)
    assert not [e for e in events if e['type'] == 'proposal']
    assert any('empty an existing note' in (e.get('error') or '') for e in tool_results(events))
    s.close()
