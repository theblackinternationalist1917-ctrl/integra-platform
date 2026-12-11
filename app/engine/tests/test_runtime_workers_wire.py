"""Increment 9's host wiring: the worker registry reachable over the v2 wire.

Every reading here goes through `Server.dispatch` and a `StringIO` pair, with the real `Registry`
writing its record under a temporary `INTEGRA_WORKERS_DIR` — so what is asserted is what a host
would actually get. The registry decided these rules already (`tests/test_runtime_workers.py`); what
is at stake here is whether a *host* can reach them, so each test drives the wire rather than the
class.

Three properties these tests are written against:

* **A refusal is a decision, not a transport error.** `begin` answers `status: refused` with the
  reason in words, so the reply is `ok` and the reading is the status — a host that treated every
  refusal as a failed call could not tell "the ceiling is full" from "the engine is broken".
* **A deduplicated assignment must come back with the live worker's id and owner**, because the
  point of dedupe is that the second caller joins that result instead of starting a second writer.
* **The record on disk is the previous process's.** Loading it restores every worker that was live
  as `abandoned`, which is the accounting the increment asks for — and the reason the load is cached
  per server rather than repeated per request.
"""
import io
import json
import time

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server

TASK = {'task': 'summarise the reading list', 'scope': ['Notes/a.md', 'Notes/b.md'],
        'output': 'Drafts/list.md'}


@pytest.fixture
def wire(tmp_path, monkeypatch):
    """A live server whose registry writes to `tmp_path`, and an `ask` that waits for its reply."""
    monkeypatch.setenv('INTEGRA_WORKERS_DIR', str(tmp_path / 'workers'))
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

    return server, tmp_path / 'workers' / 'registry.json', ask


def begin(ask, ident, owner='coordinator', **extra):
    return ask({'id': ident, 'op': 'workers.begin', 'assignment': TASK, 'owner': owner, **extra})


def test_hello_advertises_the_registry(wire):
    _server, _record, ask = wire
    reply = ask({'id': 'h1', 'op': 'hello'})
    assert reply['ok'] is True
    assert 'workers' in reply['result']['capabilities']
    assert 'procedure_evaluation' in reply['result']['capabilities']
    assert 'research_web' in reply['result']['capabilities']


def test_an_equivalent_assignment_is_one_worker(wire):
    _server, _record, ask = wire
    first = begin(ask, 'b1')
    assert first['ok'] is True
    assert first['result']['status'] == 'spawned'
    worker = first['result']['worker']

    # The same scope in another order is the same assignment: the second caller is told to join
    # the live worker rather than allowed to write the same output twice.
    second = ask({'id': 'b2', 'op': 'workers.begin', 'owner': 'coordinator',
                  'assignment': dict(TASK, scope=['Notes/b.md', 'Notes/a.md'])})
    assert second['result']['status'] == 'deduplicated'
    assert second['result']['worker'] == worker
    assert second['result']['owner'] == 'coordinator'


def test_the_ceiling_refuses_and_records_nothing(wire):
    _server, record, ask = wire
    ids = []
    for index in range(4):
        reply = begin(ask, f'c{index}', assignment=dict(TASK, output=f'Drafts/{index}.md'))
        assert reply['result']['status'] == 'spawned', reply['result']
        ids.append(reply['result']['worker'])

    refused = begin(ask, 'c9', assignment=dict(TASK, output='Drafts/over.md'))
    assert refused['ok'] is True
    assert refused['result']['status'] == 'refused'
    assert refused['result']['reason'] == 'limit'
    assert (refused['result']['live'], refused['result']['limit']) == (4, 4)

    inspected = ask({'id': 'i1', 'op': 'workers.inspect'})['result']
    assert inspected['counts']['live'] == 4
    assert len(inspected['unaccounted']) == 4
    # Nothing was written for the refusal: the record on disk holds the four that started.
    on_disk = json.loads(record.read_text('utf-8'))
    assert len(on_disk['workers']) == 4
    assert sorted(worker['id'] for worker in on_disk['workers']) == sorted(ids)


def test_usage_is_summed_and_a_silent_settle_is_unknown(wire):
    _server, _record, ask = wire
    first = begin(ask, 'u1')['result']['worker']
    second = begin(ask, 'u2', assignment=dict(TASK, output='Drafts/other.md'))['result']['worker']

    settled = ask({'id': 's1', 'op': 'workers.settle', 'worker': first, 'owner': 'coordinator',
                   'usage': {'input_tokens': 120, 'output_tokens': 30, 'usd': 0.0005}})
    assert settled['result']['status'] == 'settled'
    assert settled['result']['usage']['input_tokens'] == 120
    assert settled['result']['usage_unknown'] is False

    # A worker that settles without reporting anything is unknown, never a measured zero.
    quiet = ask({'id': 's2', 'op': 'workers.settle', 'worker': second, 'owner': 'coordinator'})
    assert quiet['result']['usage_unknown'] is True
    assert sorted(quiet['result']['missing']) == ['input_tokens', 'output_tokens', 'usd']

    inspected = ask({'id': 'i2', 'op': 'workers.inspect'})['result']
    assert inspected['usage']['input_tokens'] == 120
    assert inspected['usage']['usd'] == pytest.approx(0.0005)
    assert inspected['usage_complete'] is False
    assert [entry['worker'] for entry in inspected['usage_unknown']] == [second]
    assert inspected['unaccounted'] == []


def test_a_caller_cannot_settle_another_callers_worker(wire):
    _server, _record, ask = wire
    worker = begin(ask, 'o1', owner='coordinator')['result']['worker']
    stolen = ask({'id': 'o2', 'op': 'workers.settle', 'worker': worker, 'owner': 'intruder',
                  'usage': {'input_tokens': 1, 'output_tokens': 1, 'usd': 0.0}})
    assert stolen['result']['status'] == 'not_owner'
    assert stolen['result']['owner'] == 'coordinator'
    # The refused settle changed nothing: the worker is still live and still the coordinator's.
    assert ask({'id': 'i3', 'op': 'workers.inspect'})['result']['live'] == [worker]


def test_cancelling_a_parent_stops_its_child(wire):
    _server, _record, ask = wire
    parent = begin(ask, 'p1')['result']['worker']
    child = begin(ask, 'p2', parent=parent,
                  assignment={'task': 'check the citations', 'output': 'Drafts/check.md'})
    assert child['result']['status'] == 'spawned', child['result']
    child_id = child['result']['worker']

    cancelled = ask({'id': 'x1', 'op': 'workers.cancel', 'worker': parent,
                     'owner': 'coordinator', 'reason': 'the plan changed'})
    assert cancelled['result']['status'] == 'cancelled'
    assert sorted(cancelled['result']['workers']) == sorted([parent, child_id])

    after = ask({'id': 'x2', 'op': 'workers.settle', 'worker': child_id,
                 'owner': 'coordinator'})
    assert after['result']['status'] == 'not_live'
    assert after['result']['state'] == 'cancelled'


def test_a_restarted_engine_accounts_for_what_was_live_as_abandoned(wire, monkeypatch):
    _server, record, ask = wire
    worker = begin(ask, 'a1')['result']['worker']
    assert json.loads(record.read_text('utf-8'))['workers'][0]['status'] == 'live'

    # A second server over the same store is what the next process sees: the worker it never
    # finished is abandoned and unaccounted, not resurrected as live and not silently dropped.
    out = io.StringIO()
    _server.shutdown()  # recovery follows the previous engine releasing ownership
    restarted = Server(io.StringIO(), out, RuntimeConfig.from_dict({}))
    restarted.dispatch({'v': 2, 'id': 'r1', 'op': 'workers.inspect'})
    deadline = time.monotonic() + 10
    reply = None
    while time.monotonic() < deadline and reply is None:
        for line in out.getvalue().splitlines():
            row = json.loads(line)
            if row.get('id') == 'r1':
                reply = row
        time.sleep(0.01)
    assert reply is not None, f'no inspect reply; output so far: {out.getvalue()!r}'
    summary = reply['result']
    assert summary['live'] == []
    assert summary['counts']['abandoned'] == 1
    assert summary['unaccounted'] == [worker]


def test_a_request_without_an_owner_is_refused_in_words(wire):
    _server, _record, ask = wire
    no_owner = ask({'id': 'v1', 'op': 'workers.begin', 'assignment': TASK})
    assert no_owner['ok'] is False
    assert 'owner' in no_owner['error']['message']

    no_task = ask({'id': 'v2', 'op': 'workers.begin', 'owner': 'coordinator',
                   'assignment': {'scope': ['Notes/a.md']}})
    assert no_task['ok'] is False
    assert 'task' in no_task['error']['message']

    # An unknown op is refused the way every other op is: raised on the reader loop, which answers
    # it `ok: false` (`serve()` catches per message), so the refusal is asserted where it happens.
    from integra_runtime.workers_protocol import WorkersError
    with pytest.raises(WorkersError, match='Unknown workers operation'):
        ask({'id': 'v3', 'op': 'workers.retry', 'owner': 'coordinator'})


def _ask_on(server, out, message):
    """The same wait as the fixture's `ask`, for a second server over the same store."""
    server.dispatch({'v': 2, **message})
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        for line in out.getvalue().splitlines():
            row = json.loads(line)
            if row.get('id') == message['id']:
                return row
        time.sleep(0.01)
    raise AssertionError(f'no reply arrived for {message["id"]!r} within 10 s; '
                         f'output so far: {out.getvalue()!r}')


def test_inspect_hands_back_what_an_abandoned_worker_was_asked_to_produce(wire):
    """An id alone is not re-dispatchable: the record says what the interrupted worker owed."""
    _server, _record, ask = wire
    worker = begin(ask, 'n1')['result']['worker']

    out = io.StringIO()
    _server.shutdown()  # recovery follows the previous engine releasing ownership
    restarted = Server(io.StringIO(), out, RuntimeConfig.from_dict({}))
    summary = _ask_on(restarted, out, {'id': 'n2', 'op': 'workers.inspect'})['result']

    abandoned = summary['abandoned']
    assert [entry['id'] for entry in abandoned] == [worker]
    assert abandoned[0]['status'] == 'abandoned'
    # The three fields a re-dispatch is built from, read off the wire rather than inferred.
    assert abandoned[0]['task'] == 'summarise the reading list'
    assert abandoned[0]['output'] == 'Drafts/list.md'
    assert abandoned[0]['depth'] == 0


def test_inspect_lists_a_settled_worker_in_neither_list(wire):
    """A worker that reported its outcome is accounted for; offering it again would re-run it."""
    _server, _record, ask = wire
    finished = begin(ask, 'm1')['result']['worker']
    still_running = begin(ask, 'm2', assignment=dict(TASK, output='Drafts/second.md'))['result']['worker']
    settled = ask({'id': 'm3', 'op': 'workers.settle', 'worker': finished, 'owner': 'coordinator',
                   'usage': {'input_tokens': 10, 'output_tokens': 5, 'usd': 0.0001}})
    assert settled['result']['status'] == 'settled'

    summary = ask({'id': 'm4', 'op': 'workers.inspect'})['result']
    assert summary['live'] == [still_running]
    # `unaccounted` means "no result has arrived", so the live worker is in it and the settled one
    # is not; `abandoned` means "the writer is gone", so neither is in it.
    assert summary['unaccounted'] == [still_running]
    assert summary['abandoned'] == []
    assert [entry['id'] for entry in summary['workers']] == [still_running]
    assert summary['counts']['done'] == 1


# --- overlapping writes over the wire ------------------------------------------------------------
# The registry decided these rules (`tests/test_runtime_workers.py`); what is at stake here is that a
# host can reach them, so each request goes through `Server.dispatch` and the answer is read off the
# reply rather than off the class.

WRITER = {'task': 'rewrite the introduction', 'scope': ['Notes/a.md'], 'output': 'Drafts/intro.md',
          'writes': ['Notes/a.md'], 'base_revision': 'mtime:1'}


def test_a_host_can_report_a_revision_and_a_base_behind_it_is_refused_over_the_wire(wire):
    _server, record, ask = wire
    observed = ask({'id': 'p1', 'op': 'workers.observe', 'path': 'Notes/a.md',
                    'revision': 'mtime:2'})
    assert observed['ok'] is True
    assert observed['result']['revision'] == 'mtime:2'

    # Read at the point this test claims it: the observe is the only write so far, so a recorded
    # revision here is the observe's save and nothing else's. (The final read below is the
    # settle's.) An assertion taken only at the end cannot tell the two apart - measured: dropping
    # `_save` from the observe branch left this test green until this line existed.
    assert json.loads(record.read_text('utf-8'))['revisions']['Notes/a.md'] == 'mtime:2'

    stale = ask({'id': 'p2', 'op': 'workers.begin', 'assignment': WRITER, 'owner': 'coordinator'})
    assert stale['ok'] is True                      # a refusal is a decision, not a transport error
    assert stale['result']['status'] == 'refused'
    assert stale['result']['reason'] == 'stale_base'
    assert stale['result']['current'] == 'mtime:2'
    assert stale['result']['base'] == 'mtime:1'

    fresh = ask({'id': 'p3', 'op': 'workers.begin', 'owner': 'coordinator',
                 'assignment': dict(WRITER, base_revision='mtime:2')})
    assert fresh['result']['status'] == 'spawned'

    # A settle that reports the revision it produced advances it over the wire too - the one
    # assertion that fails if `revision` stops reaching the registry.
    clean = ask({'id': 'p4', 'op': 'workers.settle', 'worker': fresh['result']['worker'],
                 'owner': 'coordinator', 'revision': 'mtime:3'})['result']
    assert clean['integrated'] is True
    assert clean['revisions'] == {'Notes/a.md': 'mtime:3'}

    # The revision is durable: a restarted engine reads it back from the record rather than
    # treating the path as unknown and handing a stale base a clean start.
    saved = json.loads(record.read_text('utf-8'))
    assert saved['revisions']['Notes/a.md'] == 'mtime:3'


def test_a_settle_from_a_moved_base_reads_failed_over_the_wire(wire):
    _server, record, ask = wire
    ask({'id': 'q1', 'op': 'workers.observe', 'path': 'Notes/a.md', 'revision': 'mtime:1'})
    started = ask({'id': 'q2', 'op': 'workers.begin', 'owner': 'coordinator',
                   'assignment': WRITER})['result']
    assert started['status'] == 'spawned'

    # Somebody else wrote the note while the worker held it.
    ask({'id': 'q3', 'op': 'workers.observe', 'path': 'Notes/a.md', 'revision': 'mtime:9'})
    settled = ask({'id': 'q4', 'op': 'workers.settle', 'worker': started['worker'],
                   'owner': 'coordinator', 'status': 'done',
                   'usage': {'input_tokens': 4, 'output_tokens': 2, 'usd': 0.0005},
                   'revision': 'mtime:10'})['result']

    assert settled['status'] == 'settled'
    assert settled['state'] == 'failed'
    assert settled['requested'] == 'done'
    assert settled['reason'] == 'stale_revision'
    assert settled['stale'] == [{'path': 'Notes/a.md', 'base': 'mtime:1', 'current': 'mtime:9'}]

    inspected = ask({'id': 'q5', 'op': 'workers.inspect'})['result']
    assert inspected['revisions']['Notes/a.md'] == 'mtime:9'      # the other writer's revision
    assert inspected['conflicts'] == [{'worker': started['worker'], 'stale': settled['stale']}]
    assert inspected['usage']['input_tokens'] == 4                # the collision is not free
    assert json.loads(record.read_text('utf-8'))['revisions']['Notes/a.md'] == 'mtime:9'


def test_a_write_claim_is_refused_over_the_wire_naming_the_holder(wire):
    _server, _record, ask = wire
    first = ask({'id': 'c1', 'op': 'workers.begin', 'owner': 'coordinator',
                 'assignment': dict(WRITER, base_revision=None)})['result']
    assert first['status'] == 'spawned'

    second = ask({'id': 'c2', 'op': 'workers.begin', 'owner': 'other-caller',
                  'assignment': dict(WRITER, task='add a citation', base_revision=None)})
    assert second['ok'] is True
    assert second['result']['status'] == 'refused'
    assert second['result']['reason'] == 'write_taken'
    assert second['result']['path'] == 'Notes/a.md'
    assert second['result']['worker'] == first['worker']
    assert second['result']['owner'] == 'coordinator'
    assert ask({'id': 'c3', 'op': 'workers.inspect'})['result']['live'] == [first['worker']]


def test_observing_without_a_path_is_refused_in_words(wire):
    _server, _record, ask = wire
    reply = ask({'id': 'd1', 'op': 'workers.observe', 'revision': 'mtime:1'})
    assert reply['ok'] is False
    assert 'path must name' in json.dumps(reply)
