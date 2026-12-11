"""Increment 9's execution half over the v2 wire: a host can run admitted workers.

`worker_run.py` decides *how* a batch runs — one worker per assignment through an adapter, settled
exactly once, usage summed with an unstated figure left unknown. Nothing outside a test could reach
it: no wire op ran a worker, so the increment's two backends were library code a host had no path to.
`workers.run` is that path, and these tests drive it over `Server.dispatch` with a temporary
`INTEGRA_WORKERS_DIR`, the real `Registry` and the real batch runner, so what is asserted is what a
host would get rather than what a class returns.

The property that shapes the implementation, and the one test 5 falsifies: **a batch must not hold the
protocol's mutex for its whole run.** The registry has no lock of its own, so the mutex is what makes
a load-modify-save atomic — but held across a batch it would also block the `workers.cancel` that is
the only way to stop that batch, and the adapter's `stop()` would never see the cancellation. With
the mutex taken per call, `inspect` and `cancel` answer *while* the batch runs; held for the whole
batch, both would wait until there was nothing left to cancel.

Two probes are deliberately keyless: the adapter is injected (`server.worker_adapter_factory`) so no
provider is called, and the default adapter is proved to be the real `ProviderWorker` by what it
refuses before it would ever build a client.
"""
import io
import json
import time

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server

PAPER_A = {'task': 'summarise the first reading', 'scope': ['Notes/a.md'],
           'output': 'Drafts/a.md'}
PAPER_B = {'task': 'summarise the second reading', 'scope': ['Notes/b.md'],
           'output': 'Drafts/b.md'}
USAGE = {'input_tokens': 10, 'output_tokens': 5, 'usd': 0.001}


class Wire:
    """A live server, its record path, and a way to send a request and read its own reply."""

    def __init__(self, server, record, out):
        self.server, self.record, self.out = server, record, out

    def send(self, message):
        assert 'id' in message, 'every request needs an id to be matched to its reply'
        self.server.dispatch({'v': 2, **message})

    def wait(self, ident, seconds=10):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            for line in self.out.getvalue().splitlines():
                row = json.loads(line)
                if row.get('id') == ident:
                    return row
            time.sleep(0.01)
        raise AssertionError('no reply arrived for {0!r} within {1} s; output so far: {2!r}'
                             .format(ident, seconds, self.out.getvalue()))

    def ask(self, message, seconds=10):
        self.send(message)
        return self.wait(message['id'], seconds)


@pytest.fixture
def wire(tmp_path, monkeypatch):
    monkeypatch.setenv('INTEGRA_WORKERS_DIR', str(tmp_path / 'workers'))
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig.from_dict({}))
    return Wire(server, tmp_path / 'workers' / 'registry.json', out)


def batch(wire, ident, assignments, owner='coordinator', **extra):
    return wire.ask({'id': ident, 'op': 'workers.run', 'assignments': assignments,
                     'owner': owner, **extra})


def answering(calls, usage=None):
    """An adapter that answers each assignment, recording what it was asked."""
    def adapter(assignment, stop):
        calls.append(assignment)
        return {'output': 'answer to ' + assignment['task'],
                'usage': dict(USAGE if usage is None else usage)}
    return adapter


def test_a_batch_runs_each_assignment_and_settles_it_once(wire):
    calls = []
    wire.server.worker_adapter_factory = lambda: answering(calls)

    reply = batch(wire, 'r1', [PAPER_A, PAPER_B])
    assert reply['ok'] is True, reply
    result = reply['result']

    assert [row['state'] for row in result['ran']] == ['done', 'done']
    assert [call['task'] for call in calls] == [PAPER_A['task'], PAPER_B['task']]
    assert result['usage'] == {'input_tokens': 20, 'output_tokens': 10, 'usd': 0.002}
    assert result['usage_complete'] is True
    assert result['stopped'] is None

    # The record on disk is the accounting the increment asks for: each worker settled, not live.
    record = json.loads(wire.record.read_text('utf-8'))
    assert [worker['status'] for worker in record['workers']] == ['done', 'done']
    assert wire.ask({'id': 'i1', 'op': 'workers.inspect'})['result']['live'] == []


def test_an_unstated_figure_stays_unknown(wire):
    calls = []
    wire.server.worker_adapter_factory = lambda: answering(
        calls, usage={'input_tokens': 10, 'output_tokens': 5})   # no usd: the backend would not know

    result = batch(wire, 'r1', [PAPER_A])['result']
    assert result['ran'][0]['state'] == 'done'
    assert result['usage_complete'] is False
    assert 'usd' in result['missing_usage']
    assert result['usage']['usd'] == 0, 'an unreported figure is unknown, never silently a cost'


def test_an_adapter_that_raises_fails_that_worker_only(wire):
    def adapter(assignment, stop):
        if assignment['task'] == PAPER_A['task']:
            raise ValueError('the endpoint refused this assignment')
        return {'output': 'answer', 'usage': dict(USAGE)}
    wire.server.worker_adapter_factory = lambda: adapter

    result = batch(wire, 'r1', [PAPER_A, PAPER_B])['result']
    assert [row['state'] for row in result['ran']] == ['failed', 'done']
    assert result['ran'][0]['reason'] == 'adapter_failed'
    assert 'the endpoint refused this assignment' in result['ran'][0]['reason_text']
    assert result['usage_complete'] is False, 'a failed worker reported no figures'


def test_a_batch_joins_a_worker_another_caller_already_has_live(wire):
    """Dedupe is about a *live* worker: a batch must join it, not start a second writer.

    A batch is sequential, so its own duplicate assignment is settled by the time the second copy is
    asked and there is nothing live to join — this is the case that matters, one host's batch against
    a worker another caller started.
    """
    began = wire.ask({'id': 'b1', 'op': 'workers.begin', 'assignment': PAPER_A,
                      'owner': 'someone-else'})
    assert began['result']['status'] == 'spawned', began
    calls = []
    wire.server.worker_adapter_factory = lambda: answering(calls)

    result = batch(wire, 'r1', [PAPER_A])['result']
    assert calls == [], 'the live worker already holds this assignment'
    assert result['ran'] == []
    assert result['shared'][0]['worker'] == began['result']['worker']
    assert result['shared'][0]['owner'] == 'someone-else'


def test_a_host_can_cancel_a_running_batch(wire):
    """The reading that the batch does not hold the mutex: inspect and cancel answer mid-run.

    The adapter holds its worker until the *test* cancels it, and signals when it is inside, so
    neither side depends on a delay being long enough: the earlier draft gave the adapter a 5 s
    watchdog and the test a 15 s poll, and under the full suite a starved test thread let the
    watchdog fire first — the batch ended by itself and every later poll correctly found nothing
    live. One event, and no ceiling inside another ceiling.
    """
    import threading
    inside, seen = threading.Event(), {'stop': False}

    def adapter(assignment, stop):
        inside.set()
        deadline = time.monotonic() + 60            # only the test's own cancel can end this
        while time.monotonic() < deadline:
            if stop():
                seen['stop'] = True
                return {'output': '', 'usage': dict(USAGE)}
            time.sleep(0.02)
        raise AssertionError('the batch was never cancelled, so this test proves nothing')
    wire.server.worker_adapter_factory = lambda: adapter

    wire.send({'id': 'run', 'op': 'workers.run', 'assignments': [PAPER_A], 'owner': 'coordinator'})
    assert inside.wait(60), 'the batch never reached its adapter'

    live = []
    polls = 0
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and not live:
        polls += 1
        # A fresh id per poll: reusing one reads the *first* reply to it out of the accumulated
        # output, so a poll that ran before the batch spawned would freeze on its own stale answer.
        live = wire.ask({'id': 'i{0}'.format(polls), 'op': 'workers.inspect'})['result']['live']
        if not live:
            time.sleep(0.02)
    assert live, ('the batch never appeared in the registry; its reply was {0!r}'
                  .format(wire.wait('run', 30)))

    cancelled = wire.ask({'id': 'c1', 'op': 'workers.cancel', 'worker': live[0],
                          'owner': 'coordinator', 'reason': 'the person stopped it'})
    assert cancelled['ok'] is True, cancelled
    assert cancelled['result']['status'] == 'cancelled'

    reply = wire.wait('run')
    assert reply['ok'] is True, reply
    assert seen['stop'] is True, 'the adapter never saw the cancellation: stop() could not reach it'
    assert [row['state'] for row in reply['result']['ran']] == ['cancelled']
    assert wire.ask({'id': 'i9', 'op': 'workers.inspect'})['result']['live'] == []


def test_a_timeout_must_be_a_positive_number_of_seconds(wire):
    wire.server.worker_adapter_factory = lambda: answering([])
    for bad in (0, -1, '5', True, float('inf')):
        reply = batch(wire, 'bad-{0}'.format(bad), [PAPER_A], timeout=bad)
        assert reply['ok'] is False, reply
        assert 'timeout' in reply['error']['message']
    assert not wire.record.exists(), 'a refused request must not have run or written anything'


def test_a_deadline_stops_the_batch_and_holds_no_slot(wire):
    calls = []

    def adapter(assignment, stop):
        calls.append(assignment)
        time.sleep(0.15)
        return {'output': 'answer', 'usage': dict(USAGE)}
    wire.server.worker_adapter_factory = lambda: adapter

    result = batch(wire, 'r1', [PAPER_A, PAPER_B], timeout=0.05)['result']
    assert len(calls) == 1, 'the second assignment started after the deadline had passed'
    assert result['stopped'] == 'deadline'
    assert [row['worker'] for row in result['skipped']]
    # The request that outran the deadline is still in flight, so its slot stays held until it
    # returns (its late usage is charged then); once it has, nothing is left live.
    for _ in range(50):
        if wire.ask({'id': 'i1', 'op': 'workers.inspect'})['result']['live'] == []: break
        time.sleep(0.02)
    assert wire.ask({'id': 'i2', 'op': 'workers.inspect'})['result']['live'] == []


def test_assignments_must_be_a_list_of_objects(wire):
    wire.server.worker_adapter_factory = lambda: answering([])
    for index, bad in enumerate(([], None, 'summarise', [PAPER_A, 'second'])):
        reply = batch(wire, 'bad-{0}'.format(index), [bad] if not isinstance(bad, list) else bad)
        assert reply['ok'] is False, reply
        assert 'assignment' in reply['error']['message']


def test_the_default_adapter_is_the_provider_worker(wire):
    """No factory: the real backend is constructed and called, and it refuses before any request."""
    reply = batch(wire, 'r1', [{'task': 'summarise', 'output': 'Drafts/a.md'}])
    assert reply['ok'] is True, reply
    row = reply['result']['ran'][0]
    assert row['state'] == 'failed'
    assert row['reason'] == 'adapter_failed'
    assert 'worker instructions must be text' in row['reason_text']
