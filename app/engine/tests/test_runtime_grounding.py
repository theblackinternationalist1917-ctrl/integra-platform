"""Source-grounded plan checking: the goals a plan's sources do not ground are reported, and
nothing here is called a verification.

The recorded failing case (W2.3b, 2026-10-16): a supplied history fixture says Russia mobilised to
support Serbia, both planning algorithms wrote a different actor, and every structural and phrase
check passed. The check below reads each goal against the sources with an entailment model and
reports what the sources do not support. A judge is injected, so these tests are deterministic and
need no downloaded model.
"""
import json

import pytest

from integra_runtime import goals, grounding, nli, planning
from integra_runtime.providers import Response, StubProvider

#: The fixture's claim, and the two forms of it the algorithms produced. Only the first is grounded.
HISTORY = 'On 30 July 1914 Russia mobilised its army to support Serbia against Austria-Hungary.'
PLAN = {'title': 'The July Crisis', 'summary': '', 'revision': 0, 'branches': [
    {'id': 'bran000001', 'title': 'Build-up', 'summary': '', 'goals': [
        {'id': 'goal000001', 'title': 'Trace the mobilisation',
         'detail': 'Austria-Hungary’s mobilization of Serbia triggered the wider war.',
         'kind': 'task', 'offset_days': 3, 'sources': ['History.md'], 'children': []}]}]}

WHOLESALE = {'title': 'A plan', 'summary': '', 'revision': 0, 'branches': [
    {'id': 'bran000001', 'title': 'One', 'summary': '', 'goals': [
        {'id': 'goal000001', 'title': 'A', 'detail': 'Russia moved its forces to help Serbia.',
         'kind': 'task', 'offset_days': 1, 'sources': [], 'children': []}]}]}


def judge(pairs):
    """A judge that answers from `pairs` (substring of the claim -> score), default 0.9 (supported)."""
    def ask(claim, _excerpt):
        for needle, score in pairs:
            if needle in claim:
                return score
        return 0.9
    return ask


def test_a_goal_the_sources_entail_is_not_flagged():
    report = grounding.check(WHOLESALE, [{'name': 'History.md', 'text': HISTORY}], judge(()))

    assert report['unsupported'] == []
    assert report['status'] == 'no_unsupported_found'
    assert report['checked'] == 1


def test_the_recorded_actor_swap_is_reported_as_unsupported():
    """W2.3b's own failure: the sources name Russia, the goal names Austria-Hungary, and the
    structural checks passed it. The check must list that goal."""
    report = grounding.check(PLAN, [{'name': 'History.md', 'text': HISTORY}],
                             judge([('Austria-Hungary', 0.05)]))

    assert report['status'] == 'unresolved'
    assert [row['id'] for row in report['unsupported']] == ['goal000001']
    assert 'Austria-Hungary' in report['unsupported'][0]['reason']


def test_a_low_score_is_reported_as_a_question_not_a_rejection():
    report = grounding.check(PLAN, [{'name': 'History.md', 'text': HISTORY}],
                             judge([('Austria-Hungary', 0.05)]))

    assert 'not a rejection' in report['note']


def test_the_check_never_claims_verification():
    """The favourable status is 'no unsupported goal found', never 'verified'/'supported'/'valid':
    a small model's agreement and a shared phrase are evidence, not proof."""
    report = grounding.check(WHOLESALE, [{'name': 'History.md', 'text': HISTORY}], judge(()))
    blob = json.dumps(report).lower()

    assert report['status'] in grounding.STATUSES
    for word in ('verified', 'valid', 'correct plan', '"supported"', 'succeeded'):
        assert word not in blob
    assert 'not a claim that the plan is correct' in report['note']


def test_a_goal_source_label_is_not_evidence():
    """A goal may carry a `sources` label the model wrote. The label is a claim about provenance,
    not evidence for it, so the same goal is flagged whether or not the label is present."""
    labelled = json.loads(json.dumps(PLAN))
    del labelled['branches'][0]['goals'][0]['sources']

    with_label = grounding.check(PLAN, [{'name': 'History.md', 'text': HISTORY}],
                                 judge([('Austria-Hungary', 0.05)]))
    without = grounding.check(labelled, [{'name': 'History.md', 'text': HISTORY}],
                              judge([('Austria-Hungary', 0.05)]))

    assert with_label['unsupported'] == without['unsupported']
    assert with_label['status'] == without['status'] == 'unresolved'


def test_a_figure_the_sources_lack_is_decided_without_the_model():
    """`verifiers.verbatim` decides a changed number before any model call; a judge that would
    raise proves the model was never consulted for it."""
    def explode(_claim, _excerpt):
        raise AssertionError('the model was called for a figure the sources decide')

    plan = {'branches': [{'id': 'bran000001', 'goals': [
        {'id': 'goal000001', 'title': 'Budget', 'detail': 'The total was 4000.'}]}]}
    report = grounding.check(plan, [{'name': 'n.md', 'text': 'The total was 40000.'}], explode)

    assert report['status'] == 'unresolved'
    assert 'do not contain' in report['unsupported'][0]['reason']


def test_a_missing_judge_is_unchecked_and_says_so(monkeypatch):
    monkeypatch.setattr(grounding, 'default_judge', lambda: None)
    report = grounding.check(PLAN, [{'name': 'History.md', 'text': HISTORY}])

    assert report['status'] == 'unchecked'
    assert report['judge'] is None
    assert 'not a pass' in report['note']


def test_no_sources_is_unchecked(monkeypatch):
    monkeypatch.setattr(grounding, 'default_judge', lambda: judge(()))
    report = grounding.check(PLAN, [])

    assert report['status'] == 'unchecked'
    assert 'No source material was given' in report['note']


def test_the_bound_is_reported_not_hidden():
    branches = [{'id': 'bran000001', 'goals': [
        {'id': f'goal{i:06d}', 'title': f'G{i}', 'detail': 'Something the sources support.'}
        for i in range(20)]}]
    report = grounding.check({'branches': branches}, [{'name': 'n.md', 'text': HISTORY}],
                             judge(()), limit=3)

    assert report['checked'] == 3
    assert 'not examined' in report['note']


def test_a_plan_with_nothing_to_read_is_unchecked_not_a_pass():
    """A goal with no detail text is skipped, not judged — so a plan where nothing was read must not
    carry the favourable status. Measured 2026-10-17 (gate `review-20261017T035854Z.md`, blocking):
    `checked: 0` came back as `no_unsupported_found` — a pass over nothing — and the note blamed the
    bound for a goal it had never tried to read."""
    plan = {'branches': [{'id': 'bran000001', 'goals': [
        {'id': 'goal000001', 'title': 'Milestone', 'detail': '   '}]}]}
    report = grounding.check(plan, [{'name': 'History.md', 'text': HISTORY}], judge(()))

    assert report['checked'] == 0
    assert report['status'] == 'unchecked'
    assert 'not a pass' in report['note']
    assert 'no text to read' in report['note']
    assert 'bound' not in report['note']


def test_a_goal_with_no_detail_is_not_reported_as_past_the_bound():
    """The two ways a check comes up short are separate facts: a goal carrying no text to read, and
    a goal the bound cut off. The note names them apart, so an unread goal is never attributed to
    the bound — the second half of the same gate finding."""
    goals = [{'id': f'goal{i:06d}', 'title': f'G{i}',
              'detail': '' if i == 2 else 'Russia moved its forces to help Serbia.'}
             for i in (1, 2, 3, 4)]
    report = grounding.check({'branches': [{'id': 'bran000001', 'goals': goals}]},
                             [{'name': 'n.md', 'text': HISTORY}], judge(()), limit=2)

    assert (report['checked'], report['unreadable'], report['past_bound']) == (2, 1, 1)
    assert report['status'] == 'no_unsupported_found'
    assert '1 goal(s) with no text to read' in report['note']
    assert '1 goal(s) past the 2-goal bound' in report['note']


def test_the_stage_returns_the_report_over_the_wire():
    msg = {'plan': PLAN, 'sources': [{'name': 'History.md', 'text': HISTORY}]}
    out = planning.source_check_stage(msg, judge=judge([('Austria-Hungary', 0.05)]))

    assert set(out) == {'revision', 'grounding'}
    assert out['grounding']['status'] == 'unresolved'


def test_the_check_runs_through_run_without_a_completion(monkeypatch):
    """`goals.source_check` calls no completion: the progress callback is never used and no
    provider is passed, as `goals.coverage` already is."""
    monkeypatch.setattr(grounding, 'default_judge', lambda: judge([('Austria-Hungary', 0.05)]))
    said = []
    out = planning.run('goals.source_check',
                       {'plan': PLAN, 'sources': [{'name': 'History.md', 'text': HISTORY}]},
                       None, said.append)

    assert said == [] and out['grounding']['status'] == 'unresolved'


def test_whole_plan_generation_attaches_the_check_only_when_asked(monkeypatch):
    """Off by default, so generation does not load the entailment model unless the caller wants it;
    when asked, the report is a sibling of `plan`, as `coverage` already is on the staged reply."""
    monkeypatch.setattr(grounding, 'default_judge', lambda: judge([('Austria-Hungary', 0.05)]))
    reply = json.dumps(PLAN)
    msg = {'request': 'Explain the July Crisis', 'horizon_days': 30,
           'sources': [{'name': 'History.md', 'text': HISTORY}]}

    plain = goals.plan(dict(msg), StubProvider(Response(text=reply)), lambda _t: None)
    assert 'grounding' not in plain

    checked = goals.plan({**msg, 'check_sources': True}, StubProvider(Response(text=reply)), lambda _t: None)
    assert checked['grounding']['status'] == 'unresolved'
    assert checked['plan']['branches'][0]['goals']


# --- source revision provenance (increment 6's "source revision provenance") -------------------

def test_each_source_is_reported_with_the_revision_it_was_read_at():
    """The report says what it read, not only what it found: a source's path and the revision the
    host gave it travel from the wire into `provenance`, so a favourable status can be tied to a
    version of a named note instead of to "the sources" in the abstract."""
    second = 'Serbia accepted most of the ultimatum.'
    msg = {'plan': WHOLESALE, 'sources': [
        {'name': 'History.md', 'path': 'Sources/History.md', 'revision': 'a1b2c3',
         'text': HISTORY},
        {'name': 'Notes.md', 'path': 'Sources/Notes.md', 'revision': 'd4e5f6', 'text': second}]}
    out = planning.source_check_stage(msg, judge=judge(()))

    provenance = out['grounding']['provenance']
    assert [(p['path'], p['revision']) for p in provenance] == [
        ('Sources/History.md', 'a1b2c3'), ('Sources/Notes.md', 'd4e5f6')]
    assert [(p['supplied'], p['read'], p['truncated']) for p in provenance] == [
        (len(HISTORY), len(HISTORY), False), (len(second), len(second), False)]
    assert out['grounding']['supplied'] == 2 and out['grounding']['sources'] == 2
    assert 'not tied to a version' not in out['grounding']['note']


def test_a_source_with_no_revision_is_said_to_be_untied_not_current():
    report = grounding.check(WHOLESALE, [{'name': 'History.md', 'text': HISTORY}], judge(()))

    assert report['provenance'][0]['revision'] == ''
    assert '1 of 1 sources carried no revision' in report['note']
    assert 'not tied to a version' in report['note']


def test_a_mixed_revision_set_names_only_the_source_that_has_none():
    """The gate's non-blocking finding: the notice fired only when *no* source carried a revision,
    so a mixed set read as though every source were tied to a version. The sentence now names the
    ones that are not."""
    report = grounding.check(WHOLESALE, [{'name': 'A.md', 'text': HISTORY, 'revision': 'r1'},
                                         {'name': 'B.md', 'text': HISTORY}], judge(()))

    assert '1 of 2 sources carried no revision' in report['note']
    assert 'B.md' in report['note'] and 'A.md' not in report['note'].split('carried no revision')[1]


def test_a_source_listed_last_still_reaches_the_excerpt_and_a_cut_is_named():
    """The failure this replaces, measured: the excerpt was every source joined whole and the model
    trims the longer side from the tail, so on four 5,000-character sources it kept 496 of 3,880
    pieces — all of the first source and nothing of the other three — while the report read as a
    pass. Every supplied source now reaches the excerpt, and a source read only in part says so."""
    prose = ('The July Crisis was a sequence of diplomatic escalations among the great powers. ')
    sources = [{'name': f'S{i}.md', 'text': (prose * 60)[:5000]} for i in range(4)]
    report = grounding.check(WHOLESALE, sources, judge(()))

    assert report['excerpt_chars'] <= grounding.MAX_EXCERPT_CHARS
    reads = [p['read'] for p in report['provenance']]
    assert reads[0] > 0 and len(set(reads)) == 1          # equal shares, and every source reads
    assert sum(reads) + len(reads) - 1 == report['excerpt_chars']  # reads + separators, nothing else
    assert all(p['truncated'] for p in report['provenance'])
    assert report['provenance'][-1]['read'] > 0  # the tail source is read, not dropped
    assert '4 of 4 sources were read in part' in report['note'] and 'S0.md' in report['note']
    assert '4 of 4 sources carried no revision' in report['note']


def test_the_source_list_keeps_provenance_and_bounds_it():
    out = goals.source_list([{'name': 'A.md', 'text': 'x', 'path': 'p/' + 'd' * 600,
                              'revision': 'r' * 200}])

    assert len(out[0]['path']) == grounding.PATH_CHARS
    assert len(out[0]['revision']) == grounding.REVISION_CHARS
    assert goals.source_list([{'name': 'A.md', 'text': 'x'}])[0] == {'name': 'A.md', 'text': 'x'}


def test_a_source_given_with_no_text_is_named_rather_than_dropped():
    """Coverage of the material, not only of the goals: a source supplied with no text used to be
    dropped by the count and by the note, so the check read as though everything given had been
    read. It is now a provenance row that says it carried nothing."""
    report = grounding.check(WHOLESALE, [{'name': 'Empty.md', 'text': ''},
                                        {'name': 'History.md', 'text': HISTORY}], judge(()))

    assert (report['supplied'], report['sources']) == (2, 1)
    assert report['provenance'][0]['read'] == 0
    assert 'Empty.md' in report['note'] and 'carried no text' in report['note']


def test_a_short_source_beside_a_long_one_keeps_its_text():
    """The gate's second blocking finding, at its own input: 10,000 characters beside one character
    gave the short source a zero-length slice, which the note then called "carried no text" — a
    source that was never read, described as one that had nothing to read. Half the budget is now
    shared equally, so a non-empty source is always read."""
    plan = {'branches': [{'goals': [{'id': 'g1', 'detail': 'The source describes history.'}]}]}
    report = grounding.check(plan, [{'name': 'Long', 'text': 'a' * 10000},
                                    {'name': 'Short', 'text': 'Z'}], lambda *_: 1.0)

    short = report['provenance'][1]
    assert (short['supplied'], short['read'], short['empty'], short['truncated']) == (1, 1, False, False)
    assert 'carried no text' not in report['note']
    assert 'read in part' in report['note'] and 'Long' in report['note']


def test_the_excerpt_is_shrunk_into_the_model_window_by_its_own_tokenizer():
    """The gate's first blocking finding: a character cap computed on prose is not a window
    guarantee. `'x ' * 450` is ~2 characters per piece, so the same 1,900 characters became 900
    pieces and the last source fell outside the model's 512. Given a piece counter, the cap is
    shrunk until the joined excerpt itself fits, and the report says how many pieces it is."""
    plan = {'branches': [{'goals': [{'id': 'g1', 'detail': 'The source describes history.'}]}]}
    sources = [{'name': n, 'text': t} for n, t in
               (('A', 'x ' * 450), ('B', 'y ' * 300), ('C', 'z ' * 150))]
    pieces = lambda text: len(text) // 2          # the pathological ratio, as a counter
    report = grounding.check(plan, sources, lambda *_: 1.0, pieces=pieces)

    assert report['excerpt_pieces'] <= report['window_pieces']
    assert all(p['read'] > 0 for p in report['provenance'])   # no source dropped out

    unmeasured = grounding.check(plan, sources, lambda *_: 1.0)
    assert unmeasured['excerpt_pieces'] is None
    assert 'was not measured' in unmeasured['note']


def test_a_long_claim_is_bounded_so_the_whole_excerpt_reaches_the_model():
    """The second gate round's blocking finding: the encoder trims the longer side, so a long claim
    silently took the tail of the excerpt with it while provenance still said the source was read.
    A claim is now read as its opening words, and the report counts them."""
    seen = {}

    def judge(claim, excerpt):
        seen['claim'] = claim
        seen['excerpt'] = excerpt
        return 1.0

    pieces = lambda text: len(text) // 2
    plan = {'branches': [{'goals': [{'id': 'g1', 'detail': 'history ' * 300}]}]}
    sources = [{'name': n, 'text': t} for n, t in
               (('A', 'x ' * 450), ('B', 'y ' * 300), ('C', 'z ' * 150))]
    report = grounding.check(plan, sources, judge, pieces=pieces)

    claim_pieces = pieces(seen['claim'])
    assert claim_pieces <= grounding.CLAIM_PIECES
    assert report['excerpt_pieces'] + claim_pieces + 3 <= 512     # the model's window
    assert report['claims_cut'] == 1 and 'read as their opening words' in report['note']


@pytest.mark.skipif(not nli.ready(), reason='needs the bundled entailment model')
def test_the_real_encoder_keeps_every_piece_of_the_excerpt():
    """The encoder boundary itself, with the model's own tokenizer and `encode`: for a long claim
    beside three sources, the excerpt is not trimmed at all — so "read in part" is a statement
    about the source, never a silent loss of text the report said it read."""
    model = nli.Entailment()
    pieces = lambda text: len(model._pieces(text))
    kept = {}

    def judge(claim, excerpt):
        ids = model.encode(excerpt, claim)
        kept['excerpt'] = len(ids[1:ids.index(nli.SEP)])
        kept['pieces'] = pieces(excerpt)
        return 1.0

    plan = {'branches': [{'goals': [{'id': 'g1', 'detail': 'history ' * 300}]}]}
    sources = [{'name': n, 'text': t, 'revision': 'r1'} for n, t in
               (('A', 'x ' * 450), ('B', 'y ' * 300), ('C', 'z ' * 150))]
    report = grounding.check(plan, sources, judge, pieces=pieces)

    assert kept['excerpt'] == kept['pieces']            # nothing popped from the excerpt
    assert report['excerpt_pieces'] == kept['pieces']


def test_a_source_whose_text_was_all_whitespace_is_not_called_empty():
    """The second gate round's non-blocking finding: a source of 2,000 spaces plus one word reaches
    the excerpt as spaces, is read as nothing, and the early return then said every source "carried
    no text" — of a source that plainly carried text."""
    plan = {'branches': [{'goals': [{'id': 'g1', 'detail': 'History is described.'}]}]}
    report = grounding.check(plan, [{'name': 'A', 'text': ' ' * 2000 + 'History'}], lambda *_: 1.0)

    assert report['provenance'][0]['empty'] is False
    assert 'Every source given carried no text' not in report['note']
    assert 'none of their text reached the excerpt' in report['note']
