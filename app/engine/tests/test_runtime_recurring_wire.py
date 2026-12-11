"""Increment 7's host wiring: the run ledger reachable over the v2 wire.

Every reading here goes through `Server.dispatch` and a `StringIO` pair, and the store is the real
`RunLedger` under a temporary `INTEGRA_RECURRING_DIR` — so what is asserted is what a host would
actually get, not what a stubbed adapter would hand back. The slots are built from calendar tuples
rather than from the module's own arithmetic, so a wrong window floor cannot agree with itself.

Two properties of the contract these tests are written against, because both are easy to test the
wrong way round:

* **The logical run id is the slot**, so a catch-up is a second `begin` for the *same* slot. Changed
  input selection therefore compares against that slot's own earlier run, which is what makes a
  retry within a window answer `refresh`/`partial` instead of a fresh `new`.
* **A refusal is a decision, not a transport error.** `begin` answers `status: refused|deferred` with
  the reason in words, so the reply is `ok` and the reading to assert is the status.
"""
import calendar
import io
import json
import time

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server

MORNING = calendar.timegm((2026, 10, 21, 8, 40, 0))      # 2026-10-21T08:40Z, the 08:00 window
LATER = calendar.timegm((2026, 10, 21, 8, 59, 59))       # still the 08:00 window
SLOT = '2026-10-21T08:00Z'
INPUTS = {'Notes/a.md': 'mtime:1', 'Notes/b.md': 'mtime:2'}


@pytest.fixture
def wire(tmp_path, monkeypatch):
    """A live server whose ledger writes to `tmp_path`, and an `ask` that waits for its reply."""
    monkeypatch.setenv('INTEGRA_RECURRING_DIR', str(tmp_path / 'recurring'))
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

    return server, out, ask


def begin(ask, ident, definition='weekly review', at=MORNING, inputs=None, **extra):
    return ask({'id': ident, 'op': 'recurring.begin', 'definition': definition, 'at': at,
                'every': 'hour', 'inputs': INPUTS if inputs is None else inputs, **extra})


def finish(ask, ident, definition='weekly review', run_id=SLOT, **extra):
    return ask({'id': ident, 'op': 'recurring.finish', 'definition': definition,
                'run_id': run_id, **extra})


def test_the_wire_advertises_the_ledger_and_a_settled_slot_answers_unchanged(wire):
    _, _, ask = wire
    assert 'recurring' in ask({'id': 'h', 'op': 'hello'})['result']['capabilities']

    first = begin(ask, 'b1')
    assert first['ok'], first
    assert first['result']['run']['status'] == 'new'
    assert first['result']['run']['slot'] == SLOT
    assert first['result']['in_flight'] == [{'definition': 'weekly review', 'run_id': SLOT,
                                             'priority': 0}]
    # One slot, one run: a second ask while it is genuinely running must not admit a second copy.
    running = begin(ask, 'b2', at=LATER)
    assert running['result']['run']['status'] == 'refused'
    assert 'already running' in running['result']['run']['reason']

    finish(ask, 'f1')
    settled = begin(ask, 'b3', at=LATER)
    assert settled['result']['run']['status'] == 'unchanged'
    assert settled['result']['run']['scope'] == 'none'
    assert settled['result']['in_flight'] == []


def test_a_moved_revision_asks_for_a_partial_refresh_and_a_dropped_one_for_a_full(wire):
    _, _, ask = wire
    begin(ask, 'b1')
    finish(ask, 'f1')

    moved = begin(ask, 'b2', inputs={**INPUTS, 'Notes/b.md': 'mtime:3'})
    run = moved['result']['run']
    assert run['status'] == 'refresh'
    assert run['scope'] == 'partial'
    assert run['changed'] == ['Notes/b.md']
    assert run['attempts'] == 2
    assert finish(ask, 'f2', attempt=run['attempts'])['ok']

    # A dropped source is a set change, not a revision that moved: it is `full` scope and `removed`
    # is what names it, because `changed` alone cannot tell a dropped path from a moved one.
    dropped = begin(ask, 'b3', inputs={'Notes/a.md': 'mtime:1'})
    assert dropped['result']['run']['removed'] == ['Notes/b.md']
    assert dropped['result']['run']['status'] == 'refresh'
    assert dropped['result']['run']['scope'] == 'full'


def test_a_missing_or_unknown_window_is_refused_rather_than_defaulted(wire):
    _, _, ask = wire
    no_window = ask({'id': 'x1', 'op': 'recurring.begin', 'definition': 'weekly review',
                     'at': MORNING, 'inputs': INPUTS})
    assert not no_window['ok']
    assert 'every' in no_window['error']['message']

    unknown = begin(ask, 'x2', every='fortnight')
    assert not unknown['ok']
    assert 'fortnight' in unknown['error']['message']

    unnamed = ask({'id': 'x3', 'op': 'recurring.begin', 'at': MORNING, 'every': 'hour',
                   'inputs': INPUTS})
    assert not unnamed['ok']
    assert 'definition' in unnamed['error']['message']


def test_the_ceiling_defers_a_neighbour_and_writes_nothing(wire, tmp_path):
    _, _, ask = wire
    begin(ask, 'a1', definition='weekly review')
    # A second workflow, one ceiling slot, and one run already in flight across the whole store.
    deferred = begin(ask, 'b1', definition='inbox sweep', caps={'running': 1})
    assert deferred['ok'], deferred
    assert deferred['result']['run']['status'] == 'deferred'
    # `deferred` means the slot is still owed, so nothing about it may have been recorded.
    written = [path.name for path in (tmp_path / 'recurring').glob('*.json')]
    assert len(written) == 1, f'a deferred slot wrote a record: {written}'

    # Finishing the run that held the slot releases it, and the deferred slot is then owed a run.
    finish(ask, 'f1')
    resumed = begin(ask, 'b2', definition='inbox sweep', caps={'running': 1})
    assert resumed['result']['run']['status'] == 'new'


def test_reconcile_needs_the_hosts_window_and_a_silent_slot_answers_retry(wire):
    _, _, ask = wire
    begin(ask, 'b1')                                   # begun and never finished: a dead writer

    no_window = ask({'id': 'r0', 'op': 'recurring.reconcile', 'at': MORNING + 600})
    assert not no_window['ok']
    assert 'stale_after' in no_window['error']['message']

    swept = ask({'id': 'r1', 'op': 'recurring.reconcile', 'at': MORNING + 600, 'stale_after': 300})
    assert swept['ok'], swept
    reconciled = swept['result']['reconciled']
    assert [row['definition'] for row in reconciled] == ['weekly review']
    assert reconciled[0]['silent'] == 600
    assert swept['result']['in_flight'] == [], 'a reconciled run still holds its ceiling slot'

    # The same slot is owed again — `retry`, and a second attempt — not `new` and not `unchanged`.
    retried = begin(ask, 'b2', at=MORNING + 900)
    assert retried['result']['run']['status'] == 'retry'
    assert retried['result']['run']['attempts'] == 2


def test_an_output_of_the_workflow_is_never_its_own_input(wire):
    _, _, ask = wire
    begin(ask, 'b1')
    finish(ask, 'f1', outputs=['Drafts/review.md'])

    loop = begin(ask, 'b2', inputs={**INPUTS, 'Drafts/review.md': 'mtime:9'})
    run = loop['result']['run']
    assert run['status'] == 'refused', 'a workflow was allowed to trigger itself on its own output'
    assert 'Drafts/review.md' in run['reason']


def test_a_heartbeat_keeps_a_long_run_alive_across_a_sweep(wire):
    _, _, ask = wire
    begin(ask, 'b1')
    beat = ask({'id': 'hb', 'op': 'recurring.heartbeat', 'definition': 'weekly review',
                'run_id': SLOT, 'at': MORNING + 540})
    assert beat['ok'], beat

    # The sweep's window is measured from the run's *last sign of life*, not from its start, so a
    # run that heartbeated 60 s ago survives a 300 s window that its start would not have.
    swept = ask({'id': 'r1', 'op': 'recurring.reconcile', 'at': MORNING + 600, 'stale_after': 300})
    assert swept['result']['reconciled'] == []
    assert [row['run_id'] for row in swept['result']['in_flight']] == [SLOT]


def test_a_malformed_outputs_list_is_refused_without_settling_the_run(wire):
    """A bare string is iterable, so `finish` would record its characters as paths.

    The loop guard reads that record, so accepting it would both corrupt provenance and let the
    workflow be triggered by its own output — and the run must not be settled by a request the
    wire rejected, or the slot reads finished to everything that comes after.
    """
    _, _, ask = wire
    begin(ask, 'b1')

    as_string = finish(ask, 'f1', outputs='Drafts/review.md')
    assert not as_string['ok'], 'a bare string was accepted as an output list'
    assert 'outputs' in as_string['error']['message']

    not_paths = finish(ask, 'f2', outputs=['Drafts/review.md', 7])
    assert not not_paths['ok'], 'a non-path entry was accepted'
    assert 'outputs' in not_paths['error']['message']

    # Neither refusal settled it: the run is still running, and its own output cannot trigger it.
    state = ask({'id': 'i1', 'op': 'recurring.inspect', 'definition': 'weekly review'})['result']
    assert [row['state'] for row in state['runs']] == ['running']
    still_running = begin(ask, 'b2', at=LATER)
    assert still_running['result']['run']['status'] == 'refused'
    assert 'already running' in still_running['result']['run']['reason']

    # And a well-formed list is still recorded as paths, so the guard is not refusing everything.
    settled = finish(ask, 'f3', outputs=['Drafts/review.md'])
    assert settled['result']['run']['state'] == 'completed'
    assert settled['result']['run']['outputs'] == ['Drafts/review.md']


def test_inspect_reads_without_writing(wire, tmp_path):
    _, _, ask = wire
    begin(ask, 'b1')
    finish(ask, 'f1', outputs=['Drafts/review.md'])
    store = tmp_path / 'recurring'
    before = {path.name: (path.read_bytes(), path.stat().st_mtime_ns)
              for path in store.glob('*.json')}
    assert before, 'the fixture recorded nothing, so this test could not see a write'

    listed = ask({'id': 'i1', 'op': 'recurring.inspect', 'definition': 'weekly review'})
    assert listed['ok'], listed
    assert [row['state'] for row in listed['result']['runs']] == ['completed']
    assert listed['result']['written'] == ['Drafts/review.md']
    assert listed['result']['in_flight'] == []

    after = {path.name: (path.read_bytes(), path.stat().st_mtime_ns)
             for path in store.glob('*.json')}
    assert after == before, 'recurring.inspect wrote to the store it is only supposed to read'


def test_a_cost_budget_crosses_the_wire_and_a_deferral_names_the_spend(wire, tmp_path):
    """Increment 7's cost ceiling, read the way a host reads it: the ceiling is asked for in the
    request, the spend is what the finished run's own `usage` said, and a refused slot wrote no
    record. `spent` is the window's total, not the ceiling clamped to it."""
    _, _, ask = wire
    assert begin(ask, 'b1')['result']['run']['status'] == 'new'
    done = finish(ask, 'f1', usage={'tokens': 900})
    assert done['ok'], done
    assert done['result']['run']['usage'] == {'tokens': 900}
    held = begin(ask, 'b2', at=MORNING + 3600, budget={'tokens': 500, 'window': 'day'})
    assert held['ok'], held
    run = held['result']['run']
    assert run['status'] == 'deferred'
    assert run['spent'] == {'tokens': 900}
    assert run['cap'] == {'tokens': 500}
    assert run['budget_window'] == '2026-10-21T00:00Z'
    written = [path.name for path in (tmp_path / 'recurring').glob('*.json')]
    assert len(written) == 1, f'a deferred slot wrote a record: {written}'


def test_a_budget_that_names_no_window_is_refused_over_the_wire(wire):
    _, _, ask = wire
    bad = begin(ask, 'x1', budget={'tokens': 100})
    assert not bad['ok'], bad
    assert 'window' in bad['error']['message']
    unknown = begin(ask, 'x2', budget={'tokens': 100, 'window': 'day', 'calls': 3})
    assert not unknown['ok'], unknown
    assert 'calls' in unknown['error']['message']


def checkpoint(ask, ident, definition='weekly review', run_id=SLOT, **extra):
    return ask({'id': ident, 'op': 'recurring.checkpoint', 'definition': definition,
                'run_id': run_id, **extra})


def test_a_host_checkpoints_a_run_and_an_independent_reader_finds_it(wire, tmp_path):
    """The persistence reading: the mark is read back by a `RunLedger` that never saw this server,
    so what is asserted is the file rather than anything the answering process kept in memory."""
    _, _, ask = wire
    assert begin(ask, 'b1')['result']['run']['status'] == 'new'
    marked = checkpoint(ask, 'c1', stage='gathering', at=MORNING + 60,
                        note='4 of 9 notes read', done=['Drafts/week-notes.md'])
    assert marked['ok'], marked
    run = marked['result']['run']
    assert run['state'] == 'running' and run['dropped'] == 0
    assert [(m['stage'], m['done']) for m in run['checkpoints']] == [
        ('gathering', ['Drafts/week-notes.md'])]

    from integra_runtime.recurring import RunLedger
    independent = RunLedger(tmp_path / 'recurring').runs('weekly review')[0]
    assert [(m['stage'], m['note'], m['at']) for m in independent['checkpoints']] == [
        ('gathering', '4 of 9 notes read', MORNING + 60)]
    # The run remains unsettled; written checkpoint paths still enter loop provenance.
    assert independent['outputs'] == []


def test_a_failed_run_carries_its_checkpoint_into_the_retrys_resume(wire):
    _, _, ask = wire
    begin(ask, 'b1')
    checkpoint(ask, 'c1', stage='gathering', at=MORNING + 60, done=['Drafts/a.md'])
    settled = ask({'id': 'f1', 'op': 'recurring.finish', 'definition': 'weekly review',
                   'run_id': SLOT, 'failed': True})
    assert settled['ok'], settled
    retried = begin(ask, 'b2', at=LATER)
    assert retried['ok'], retried
    run = retried['result']['run']
    assert run['status'] == 'retry' and run['attempts'] == 2
    assert run['resume']['run_id'] == SLOT
    assert run['resume']['interrupted_attempt'] == 1
    assert run['resume']['stage'] == 'gathering'
    assert [m['attempt'] for m in run['resume']['checkpoints']] == [1]


def test_a_bare_string_of_done_paths_is_refused_over_the_wire_and_leaves_the_run_running(wire):
    """The same class as W7.4's `outputs` finding, one field over: a string is iterable, so a
    resume would read one character per path it thought was finished."""
    _, _, ask = wire
    begin(ask, 'b1')
    refused = checkpoint(ask, 'c1', stage='gathering', done='Drafts/week.md')
    assert not refused['ok'], 'a bare string was accepted as a list of done paths'
    assert 'done' in refused['error']['message']
    still = ask({'id': 'i1', 'op': 'recurring.inspect', 'definition': 'weekly review'})
    run = still['result']['runs'][0]
    assert run['state'] == 'running'
    assert not run.get('checkpoints'), 'the refused call recorded something'
    unnamed = checkpoint(ask, 'c2', stage='   ')
    assert not unnamed['ok'], unnamed
    assert 'stage' in unnamed['error']['message']


def test_occurrence_identity_and_attempt_fencing_cross_the_wire(wire):
    _, _, ask = wire
    first = begin(ask, 'o1', occurrence='schedule:08:15')['result']['run']
    args = {'run_id': first['run_id'], 'attempt': first['attempts']}
    assert checkpoint(ask, 'c1', **args, done=['Drafts/partial.md'])['ok']
    assert finish(ask, 'f1', **args, failed=True)['ok']
    retry = begin(ask, 'o2', at=MORNING+3600, occurrence='schedule:08:15')['result']['run']
    assert retry['status'] == 'retry' and retry['run_id'] == first['run_id']
    for index, op in enumerate(('recurring.finish', 'recurring.heartbeat', 'recurring.checkpoint')):
        rejected = ask({'id': f'stale{index}', 'op': op, 'definition': 'weekly review', **args})
        assert not rejected['ok'], rejected
        assert 'attempt' in rejected['error']['message']
    assert finish(ask, 'f2', run_id=retry['run_id'], attempt=retry['attempts'])['ok']
    assert begin(ask, 'o3', occurrence='schedule:08:30')['result']['run']['status'] == 'new'
