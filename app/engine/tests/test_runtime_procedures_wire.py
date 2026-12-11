"""Increment 10's procedure store reachable over the v2 wire.

Every reading here goes through `Server.dispatch` and a `StringIO` pair, and the store is the real
`Procedures` under a temporary `INTEGRA_PROCEDURES_DIR` — so what is asserted is what a host would
actually get. The point of the module is durability: `Procedures` keeps its history in memory, so
without this surface every call would begin from an empty store and every adoption would be a
*first* adoption, which is the one bar in this codebase that is absolute because there is no prior
version to beat. The lifecycle test therefore adopts a first version, then a second, and rolls back —
three calls that only mean anything if the second call can see what the first one wrote.

Two properties that are easy to test the wrong way round:

* **A refusal is a decision, not a transport error.** `adopt` on evidence that did not pass answers
  `status: refused` with the reason in words, so the reply is `ok` and the reading to assert is the
  status. A *malformed* request (no `cases` list, no `provenance`) is the other layer and does raise.
* **A store that cannot be read is refused, not treated as empty.** Starting from `{}` on a corrupt
  file would drop the history silently and make the next candidate a first version; the assertion
  is that the message names the file.
"""
import io
import json
import os
import subprocess
import sys
import threading
import time

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server

SOURCE = {'source': 'skills/review.md', 'trust': 'trusted', 'refs': ['note:weekly-review']}
BODY_1 = {'steps': ['read the notes', 'write the summary']}
BODY_2 = {'steps': ['read the notes', 'write the summary', 'name what is unresolved']}
DECISION = {'by': 'owner', 'why': 'matched comparison, no regressions'}


def test_assistant_procedure_store_loads_without_posix_locking(tmp_path):
    code = '''
import sys, types
calls = []
sys.modules['fcntl'] = None
sys.modules['msvcrt'] = types.SimpleNamespace(LK_LOCK=1, LK_UNLCK=2,
    locking=lambda fd, mode, size: calls.append((mode, size)))
from integra_runtime import approved_procedures, procedures_protocol
assert approved_procedures.listing()['procedures'] == []
with procedures_protocol.transaction():
    pass
assert calls == [(1, 1), (2, 1)], calls
'''
    subprocess.run([sys.executable, '-c', code], check=True,
                   env={**os.environ, 'INTEGRA_PROCEDURES_DIR': str(tmp_path / 'procedures')})


@pytest.fixture
def wire(tmp_path, monkeypatch):
    """A live server whose procedure store writes to `tmp_path`, and an `ask` that waits."""
    root = tmp_path / 'procedures'
    monkeypatch.setenv('INTEGRA_PROCEDURES_DIR', str(root))
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig.from_dict({}))

    def ask(message):
        assert 'id' in message, 'every request needs an id to be matched to its reply'
        server.dispatch({'v': 2, **message})
        deadline = time.monotonic() + 10          # a disk write on a worker, not a model call
        while time.monotonic() < deadline:
            for line in out.getvalue().splitlines():
                row = json.loads(line)
                if row.get('id') == message['id']:
                    return row
            time.sleep(0.01)
        raise AssertionError(f'no reply arrived for {message["id"]!r} within 10 s; '
                             f'output so far: {out.getvalue()!r}')

    return root, out, ask


def propose(ask, ident, body=None, **extra):
    return ask({'id': ident, 'op': 'procedures.propose', 'procedure': 'weekly review',
                'body': BODY_1 if body is None else body, 'provenance': SOURCE, **extra})


def cases(wins=4, losses=0):
    """`wins` cases the candidate passes and the baseline does not, then `losses` the other way."""
    made = []
    for index in range(wins):
        made.append({'case': 'win-%d' % index, 'scope': 'triage', 'baseline': 'fail', 'candidate': 'pass'})
    for index in range(losses):
        made.append({'case': 'loss-%d' % index, 'scope': 'triage', 'baseline': 'pass', 'candidate': 'fail'})
    return made


def test_the_wire_advertises_the_store_and_a_proposal_is_persisted(wire):
    root, _, ask = wire
    assert 'procedures' in ask({'id': 'h', 'op': 'hello'})['result']['capabilities']

    first = propose(ask, 'p1')
    assert first['ok'], first
    assert first['result'] == {'status': 'proposed', 'candidate': 'weekly review@1',
                                         'procedure': 'weekly review', 'version': 1,
                                         'digest': first['result']['digest']}
    # The reading that matters: a *second* call, which loads the store from disk again, sees it.
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert seen['ok'], seen
    assert [v['version'] for v in seen['result']['versions']] == [1]
    assert seen['result']['adopted'] is None
    assert (root / 'procedures.json').is_file()


def test_proposing_the_same_body_again_mints_no_second_version(wire):
    _, _, ask = wire
    assert propose(ask, 'p1')['result']['status'] == 'proposed'
    again = propose(ask, 'p2')
    assert again['ok'], again
    assert again['result']['status'] == 'unchanged'
    assert again['result']['candidate'] == 'weekly review@1'
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert [v['version'] for v in seen['result']['versions']] == [1]


def test_a_second_body_is_the_next_version_and_the_first_is_kept(wire):
    _, _, ask = wire
    propose(ask, 'p1')
    second = propose(ask, 'p2', body=BODY_2)
    assert second['result']['candidate'] == 'weekly review@2'
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    versions = seen['result']['versions']
    assert [v['version'] for v in versions] == [1, 2]
    assert [v['status'] for v in versions] == ['candidate', 'candidate']


def test_a_proposal_without_provenance_is_refused_and_writes_nothing(wire):
    root, _, ask = wire
    bad = ask({'id': 'p1', 'op': 'procedures.propose', 'procedure': 'weekly review', 'body': BODY_1})
    assert bad['ok'] is False, bad
    assert 'provenance' in bad['error']['message']
    assert not root.exists(), 'a refused request must not leave a store behind'


def test_cases_as_a_bare_string_is_refused_before_the_store(wire):
    root, _, ask = wire
    propose(ask, 'p1')
    bad = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
               'cases': 'one-case'})
    assert bad['ok'] is False, bad
    # The refusal has to name the shape, not come back as a comparison of nothing: a string would
    # otherwise be read one character at a time and recorded as evidence with `cases: 0`.
    assert 'one character at a time' in bad['error']['message']
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert seen['result']['evidence'] == []


def test_isolation_survives_the_wire_in_both_directions(wire):
    """The store admits runs a caller names, and the refusal reaches a host as a decision.

    An arm record has to survive `_cases` and `_mutate` unchanged: the store reads `{"outcome", "run"}`
    from the case dicts, so a layer that flattened an arm to a string would land every comparison in
    `unisolated` and never refuse a shared run — the reading here is that both answers arrive.
    """
    root, _, ask = wire
    propose(ask, 'p1')
    shared = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                  'cases': [{'case': 'one-run', 'scope': 'triage', 
                             'baseline': {'outcome': 'fail', 'run': 'run-9'},
                             'candidate': {'outcome': 'pass', 'run': 'run-9'}}]})
    assert shared['ok'], shared                       # a decision, not a transport failure
    assert (shared['result']['status'], shared['result']['reason']) == ('refused', 'not_isolated')
    assert shared['result']['cases'] == ['one-run']

    # And an arm that names its run without an outcome is refused by name, not read as a failure.
    unmeasured = ask({'id': 'c3', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                      'cases': [{'case': 'no-outcome', 'scope': 'triage', 
                                 'baseline': {'run': 'run-1'},
                                 'candidate': {'outcome': 'pass', 'run': 'run-2'}}]})
    assert unmeasured['ok'], unmeasured
    assert (unmeasured['result']['status'], unmeasured['result']['reason']) == ('refused',
                                                                                'no_outcome')

    apart = ask({'id': 'c2', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                 'cases': [{'case': 'c%d' % index, 'scope': 'triage', 
                            'baseline': {'outcome': 'fail', 'run': 'base-%d' % index},
                            'candidate': {'outcome': 'pass', 'run': 'cand-%d' % index}}
                           for index in range(5)]})
    assert apart['ok'], apart
    evidence = apart['result']['evidence']
    assert (evidence['isolated'], evidence['unisolated']) == (5, []), evidence
    # And the evidence that reached the disk carries them, not just the reply.
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert [e['isolated'] for e in seen['result']['evidence']] == [5], seen['result']['evidence']
    assert (root / 'procedures.json').is_file()


def test_the_lifecycle_adopts_on_recorded_evidence_and_rolls_back(wire):
    _, _, ask = wire
    # A first version has no prior to beat, so the bar is absolute: it has to pass the floor itself.
    propose(ask, 'p1')
    first = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                 'cases': cases(wins=5)})
    assert first['ok'], first
    first_evidence = first['result']['evidence']
    assert first_evidence['verdict'] == 'passes', first_evidence
    adopted = ask({'id': 'a1', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                   'evidence_id': first_evidence['evidence'],
                   'decision': DECISION})
    assert adopted['ok'], adopted
    assert adopted['result']['status'] == 'adopted', adopted['result']

    # The second version is adopted against the first, on matched cases it wins.
    propose(ask, 'p2', body=BODY_2)
    second = ask({'id': 'c2', 'op': 'procedures.compare', 'candidate': 'weekly review@2',
                  'cases': cases(wins=4, losses=1), 'max_regressions': 1})
    evidence = second['result']['evidence']
    assert (evidence['cases'], evidence['wins'], evidence['losses']) == (5, 4, 1), evidence
    assert evidence['baseline'] == 'weekly review@1'
    assert evidence['verdict'] == 'passes', evidence
    took = ask({'id': 'a2', 'op': 'procedures.adopt', 'candidate': 'weekly review@2',
                'evidence_id': evidence['evidence'], 'decision': DECISION})
    assert took['result']['status'] == 'adopted', took['result']
    assert took['result']['superseded'] == 'weekly review@1'

    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert seen['result']['adopted']['candidate'] == 'weekly review@2'
    assert [v['status'] for v in seen['result']['versions']] == ['superseded', 'adopted']

    # Rollback restores the displaced version, body and all, and it survives a reload. It takes a
    # decider for the same reason adoption does: it changes what the assistant follows.
    back = ask({'id': 'r1', 'op': 'procedures.rollback', 'procedure': 'weekly review',
                'decision': DECISION})
    assert back['ok'], back
    assert back['result']['candidate'] == 'weekly review@1'
    assert back['result']['body'] == BODY_1
    assert back['result']['decision'] == DECISION
    after = ask({'id': 'i2', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert after['result']['adopted']['candidate'] == 'weekly review@1'
    assert after['result']['adopted']['body'] == BODY_1
    assert after['result']['adopted']['decision']['by'] == DECISION['by']


def test_a_rollback_over_the_wire_without_a_decision_is_refused_at_the_boundary(wire):
    """A malformed request is the transport layer's, and it must not reach the store at all."""
    _, _, ask = wire
    propose(ask, 'p1')
    compared = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                    'cases': cases(wins=6)})
    took = ask({'id': 'a1', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                'evidence_id': compared['result']['evidence']['evidence'], 'decision': DECISION})
    assert took['result']['status'] == 'adopted', took['result']

    bare = ask({'id': 'r1', 'op': 'procedures.rollback', 'procedure': 'weekly review'})
    assert not bare['ok'] and 'decision is required' in bare['error']['message'], bare

    # The refusal is at the boundary, so the store still holds the adopted version and its decider.
    after = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert after['result']['adopted']['candidate'] == 'weekly review@1'
    assert after['result']['adopted']['status'] == 'adopted'
    assert after['result']['adopted']['decision']['by'] == DECISION['by']


def test_adoption_on_a_failing_comparison_is_refused_in_words(wire):
    _, _, ask = wire
    propose(ask, 'p1')
    compared = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                    'cases': cases(wins=3, losses=2)})
    evidence = compared['result']['evidence']
    assert evidence['verdict'] == 'insufficient', evidence
    refused = ask({'id': 'a1', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                   'evidence_id': evidence['evidence'], 'decision': DECISION})
    assert refused['ok'], refused                     # a decision, not a transport error
    assert refused['result']['status'] == 'refused'
    assert refused['result']['reason'] == 'insufficient_evidence'
    # Two regressions against the store's default of none: the verdict names the regression
    # before it names the margin, and this case has both.
    assert refused['result']['why'] == 'regression'


def test_a_rejected_candidate_is_kept_as_a_lesson(wire):
    _, _, ask = wire
    propose(ask, 'p1')
    refused = ask({'id': 'r1', 'op': 'procedures.reject', 'candidate': 'weekly review@1',
                   'reason': 'the second step is not reviewable'})
    assert refused['ok'], refused
    assert refused['result']['status'] == 'rejected'
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert [lesson['candidate'] for lesson in seen['result']['lessons']] == ['weekly review@1']
    assert seen['result']['lessons'][0]['reason'] == 'the second step is not reviewable'
    # A rejected version is not silently adoptable afterwards.
    compared = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                    'cases': cases(wins=5)})
    assert compared['result'] == {'status': 'refused', 'reason': 'not_comparable',
                                  'state': 'rejected'}


def test_a_store_that_cannot_be_read_is_refused_rather_than_starting_empty(wire):
    root, _, ask = wire
    propose(ask, 'p1')
    path = root / 'procedures.json'
    path.write_text('{not json at all', 'utf-8')
    bad = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert bad['ok'] is False, bad
    assert path.name in bad['error']['message']
    # And a proposal is refused too, rather than starting a fresh history beside the broken one.
    bad_propose = propose(ask, 'p2')
    assert bad_propose['ok'] is False, bad_propose
    assert path.read_text('utf-8') == '{not json at all'
    # Readable JSON is not yet a store: `Procedures.from_dict` defaults a null or missing
    # collection to empty, so `{"procedures": null}` would answer with a clean empty history for a
    # file that has lost every version it held — the same silent reset as unreadable JSON, one layer
    # in. The gate's round-2 finding (`ops/reviews/review-20261022T085231Z.md`), as a regression:
    # each damaged shape is refused by name, a mutation writes nothing, and the bytes are left
    # exactly as they were found.
    for index, damaged in enumerate(('{"procedures": null, "evidence": []}',
                                     '{"evidence": []}',
                                     '{"procedures": {"weekly review": [1]}, "evidence": []}')):
        path.write_text(damaged, 'utf-8')
        # Unique ids per shape: `ask()` answers from the accumulated output by matching the id, so a
        # reused id hands back the *first* reply that carried it and the later shapes would be
        # asserted against an earlier read — the gate's round finding on this very test
        # (`ops/reviews/review-20261022T091042Z.md`), where the test passed with the read boundary
        # accepting all three damaged stores.
        read = ask({'id': 'bad-read-%d' % index, 'op': 'procedures.inspect',
                    'procedure': 'weekly review'})
        assert read['ok'] is False, (damaged, read)
        assert path.name in read['error']['message'], (damaged, read)
        refused = propose(ask, 'bad-write-%d' % index)
        assert refused['ok'] is False, (damaged, refused)
        assert path.read_text('utf-8') == damaged, (
            'a damaged store must be left as it was found, not rewritten: %s' % damaged)


def test_an_unknown_op_is_refused_by_name(wire):
    _, _, ask = wire
    bad = ask({'id': 'x1', 'op': 'procedures.promote'})
    assert bad['ok'] is False, bad
    assert 'Unknown procedures operation' in bad['error']['message']


def test_inspecting_an_empty_machine_writes_nothing(wire):
    root, _, ask = wire
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert seen['ok'], seen
    assert seen['result'] == {'procedure': 'weekly review', 'adopted': None, 'versions': [],
                              'lessons': [], 'evidence': []}
    assert not root.exists(), 'a read must not create the store'


def test_the_store_root_is_configuration_and_an_absolute_one_is_honoured(wire, tmp_path,
                                                                        monkeypatch):
    _, _, ask = wire
    elsewhere = tmp_path / 'elsewhere'
    monkeypatch.setenv('INTEGRA_PROCEDURES_DIR', str(elsewhere))
    assert propose(ask, 'p1')['ok']
    assert (elsewhere / 'procedures.json').is_file()
    # A relative root is not honoured: it would let a message write a history into the process's cwd.
    monkeypatch.setenv('INTEGRA_PROCEDURES_DIR', 'relative/procedures')
    from integra_runtime import procedures_protocol
    assert procedures_protocol.store_root().is_absolute()
    assert 'relative' not in str(procedures_protocol.store_root())
    assert os.environ['INTEGRA_PROCEDURES_DIR'] == 'relative/procedures'


def test_two_proposals_racing_are_both_kept(wire, monkeypatch):
    """The reviewer's blocking finding, as a regression: two workers, one acknowledged proposal lost.

    `dispatch` starts a worker per request, so two proposals can be in flight at once. With the
    read, the mutation and the write serialised nothing, both threads read the same empty history,
    both answered `proposed`, and the second save overwrote the first — the gate's reproduction read
    `persisted: {'alpha': 1, 'beta': 0}` from two successful replies. The slow read below opens the
    same window without a barrier, which a lock would deadlock on.
    """
    from integra_runtime import procedures_protocol

    slow = procedures_protocol.load

    def reading_slowly():
        store = slow()
        time.sleep(0.05)          # the window: read one history, rewrite it moments later
        return store

    replies = []

    def propose_one(name):
        body = {'procedure': name, 'body': {'steps': [name]}, 'provenance': {'source': 'test', 'trust': 'trusted'}}
        replies.append(procedures_protocol.run('procedures.propose', body)['status'])

    # A nested context, so undoing the slow read does not also undo the fixture's temp store root
    # and leave this test reading whatever the machine's own `data_root()` holds.
    with monkeypatch.context() as slow_reads:
        slow_reads.setattr(procedures_protocol, 'load', reading_slowly)
        threads = [threading.Thread(target=propose_one, args=(name,))
                   for name in ('alpha', 'beta')]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(10)
        assert not any(thread.is_alive() for thread in threads), 'a transaction blocked for 10 s'

    assert sorted(replies) == ['proposed', 'proposed'], replies
    store = procedures_protocol.load()
    assert [len(store.versions(name)) for name in ('alpha', 'beta')] == [1, 1], \
        'a proposal was acknowledged and then overwritten by the other thread\'s save'


def test_an_out_of_scope_case_is_refused_over_the_wire_and_the_scope_rides_the_evidence(wire):
    root, _, ask = wire
    claimed = propose(ask, 'p1', applicability={'scope': 'triage', 'when': 'notes present'})
    assert claimed['result']['status'] == 'proposed', claimed

    # The first version has to be adopted for the second to have a baseline to be measured against.
    first = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                 'cases': cases(wins=5)})
    assert first['result']['status'] == 'compared', first
    assert ask({'id': 'a1', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                'evidence_id': first['result']['evidence']['evidence'],
                'decision': DECISION})['result']['status'] == 'adopted'

    second = propose(ask, 'p2', body=BODY_2, applicability={'scope': 'triage'})
    mixed = cases(wins=3) + [{'case': 'inbox-0', 'scope': 'inbox', 'baseline': 'fail',
                              'candidate': 'pass'}]
    refused = ask({'id': 'c2', 'op': 'procedures.compare', 'candidate': second['result']['candidate'],
                   'cases': mixed})
    assert refused['ok'], 'a refusal is a decision, not a transport error'
    assert refused['result']['status'] == 'refused'
    assert refused['result']['reason'] == 'not_applicable'
    assert refused['result']['cases'] == ['inbox-0']
    assert refused['result']['scope'] == 'triage'

    compared = ask({'id': 'c3', 'op': 'procedures.compare', 'candidate': second['result']['candidate'],
                    'cases': cases(wins=4)})
    assert compared['result']['status'] == 'compared', compared
    evidence = compared['result']['evidence']
    assert evidence['scope'] == 'triage'
    assert evidence['enforced'] == ['scope']
    assert evidence['applicability'] == {'scope': 'triage'}
    # And the refused comparison left nothing behind: the candidate's own record still carries no
    # evidence until a comparison inside its scope is recorded.
    inspected = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert inspected['ok'], inspected
    assert 'inbox-0' not in json.dumps(inspected['result']), inspected['result']


def test_the_wire_lists_the_store_to_a_caller_that_has_not_been_told_what_is_in_it(wire):
    """`inspect` keys on a procedure, so a surface that shows what exists needs the store to list."""
    _, _, ask = wire
    assert ask({'id': 'e', 'op': 'procedures.inspect'})['result'] == {'procedures': [], 'count': 0}

    propose(ask, 'p1')
    listed = ask({'id': 'l', 'op': 'procedures.inspect'})
    assert listed['ok'], listed
    assert listed['result']['count'] == 1
    row = listed['result']['procedures'][0]
    assert row['procedure'] == 'weekly review'
    assert row['versions'] == 1 and row['adopted'] is None and row['candidates'] == 1
    assert row['evidence'] == 0


def test_a_named_null_procedure_is_refused_rather_than_read_as_list_everything(wire):
    """Absent and null are different requests: a caller's empty variable is not "show me all"."""
    _, _, ask = wire
    propose(ask, 'p1')
    bad = ask({'id': 'n', 'op': 'procedures.inspect', 'procedure': None})
    assert bad['ok'] is False, bad
    assert 'procedure' in bad['error']['message']
    # The same request with the name absent does answer the list, so the refusal is the null alone.
    assert ask({'id': 'a', 'op': 'procedures.inspect'})['result']['count'] == 1


def test_an_adoption_the_wire_cannot_attribute_never_reaches_the_store(wire):
    _, _, ask = wire
    propose(ask, 'p1')
    compared = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                    'cases': cases(wins=5)})
    evidence = compared['result']['evidence']['evidence']
    refused = ask({'id': 'a1', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                   'evidence_id': evidence})
    assert refused['ok'] is False, refused
    assert 'decision is required' in refused['error']['message'], refused
    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert seen['result']['adopted'] is None

    took = ask({'id': 'a2', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                'evidence_id': evidence, 'decision': DECISION})
    assert took['ok'] and took['result']['status'] == 'adopted', took
    assert took['result']['decision'] == {'by': 'owner', 'why': 'matched comparison, no regressions'}
    after = ask({'id': 'i2', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert after['result']['adopted']['decision']['by'] == 'owner'


def test_the_preserved_prior_cannot_be_rejected_over_the_wire(wire):
    """The app's own Reject is offered on every version, so the refusal has to survive the wire.

    Before this rule the call answered `rejected` on `weekly review@1`; a rollback then restored it
    and the reply carried the version the assistant was following with a `rejected_because` on it.
    """
    _, _, ask = wire
    propose(ask, 'p1')
    first = ask({'id': 'c1', 'op': 'procedures.compare', 'candidate': 'weekly review@1',
                 'cases': cases(wins=5)})
    assert ask({'id': 'a1', 'op': 'procedures.adopt', 'candidate': 'weekly review@1',
                'evidence_id': first['result']['evidence']['evidence'],
                'decision': DECISION})['result']['status'] == 'adopted'
    propose(ask, 'p2', body=BODY_2)
    second = ask({'id': 'c2', 'op': 'procedures.compare', 'candidate': 'weekly review@2',
                  'cases': cases(wins=4, losses=1), 'max_regressions': 1})
    assert ask({'id': 'a2', 'op': 'procedures.adopt', 'candidate': 'weekly review@2',
                'evidence_id': second['result']['evidence']['evidence'],
                'decision': DECISION})['result']['status'] == 'adopted'

    refused = ask({'id': 'x1', 'op': 'procedures.reject', 'candidate': 'weekly review@1',
                   'reason': 'the one-step wording is too coarse'})
    assert refused['ok'], refused                       # a refusal is a decision, not a transport error
    assert refused['result'] == {'status': 'refused', 'reason': 'preserved',
                                 'candidate': 'weekly review@1', 'adopted': 'weekly review@2'}

    seen = ask({'id': 'i1', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert [v['status'] for v in seen['result']['versions']] == ['superseded', 'adopted']
    assert seen['result']['lessons'] == []

    back = ask({'id': 'r1', 'op': 'procedures.rollback', 'procedure': 'weekly review',
                'decision': DECISION})
    assert back['result']['status'] == 'rolled_back'
    restored = ask({'id': 'i2', 'op': 'procedures.inspect', 'procedure': 'weekly review'})
    assert restored['result']['adopted']['candidate'] == 'weekly review@1'
    assert 'rejected_because' not in restored['result']['adopted']
