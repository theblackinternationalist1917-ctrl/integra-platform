"""One contract, both worker backends: what an adapter must and must not do, measured on each.

Increment 9 of `docs/REMAINING_WORKFLOWS_2026-10-16.md` names a *local adapter contract and
conformance* **before any optional remote backend**. Each backend has its own file of tests
(`test_runtime_provider_worker.py`, `test_runtime_remote_worker.py`); this file runs the same
contract against **both**, keyless and offline, so a backend that drifts from the shape the
registry integrates cannot pass by being tested only against itself.

The contract (`src/integra_runtime/worker_adapter.py`): an adapter implements `run(assignment,
stop)`, returns the answer text with the usage it can justify, observes `stop()`, and raises
rather than returning an empty answer. The two assertions that matter most here are the ones a
single-backend suite cannot see: the pair must agree on what a cancelled-before-start run reports,
and neither may report a figure it did not observe.

Nothing here decides admission, ownership or integration — `tests/test_runtime_worker_run.py`
holds those. Run keyless: `pytest -q tests/test_worker_backend_conformance.py`.
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from integra_runtime.provider_worker import ProviderWorker
from integra_runtime.remote_worker import RemoteWorker

ASSIGNMENT = {'task': 'Report it', 'instructions': 'Read the fixture', 'prompt': 'Report it',
              'scope': [], 'output': 'report.md'}
MEASURED_ZERO = {'input_tokens': 0, 'output_tokens': 0, 'usd': 0}


# ---------------------------------------------------------------- the local backend, keyless

class _Response:
    def __init__(self, **fields):
        self.text = fields.get('text', 'the fixture answer')
        self.tool_calls = fields.get('tool_calls', [])
        self.finish_reason = fields.get('finish_reason', 'stop')
        self.tokens_complete = fields.get('tokens_complete', False)
        self.input_tokens = fields.get('input_tokens', 0)
        self.cached_input_tokens = fields.get('cached_input_tokens', 0)
        self.output_tokens = fields.get('output_tokens', 0)
        self.model = fields.get('model', 'fixture')


class _Provider:
    """A provider whose single answer is whatever the case sets, and which records its calls."""

    def __init__(self, response):
        self.response, self.calls = response, []

    def complete(self, messages, tools=None):
        self.calls.append({'messages': messages, 'tools': tools})
        return self.response


class _Config:
    model = 'fixture'


def local(response=None):
    provider = _Provider(response or _Response())
    worker = ProviderWorker(_Config(), provider_factory=lambda config: provider)
    return worker, provider


# ---------------------------------------------------------------- the remote backend, loopback

class _Endpoint(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        self.server.seen.append(self.rfile.read(length))
        if self.server.delay:
            time.sleep(self.server.delay)
        data = json.dumps(self.server.payload).encode('utf-8')
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except BrokenPipeError:  # a client that gave up is the case under test
            pass

    def log_message(self, *args):
        pass


ANSWER = {'choices': [{'message': {'content': 'the fixture answer'}, 'finish_reason': 'stop'}],
          'usage': {'prompt_tokens': 11, 'completion_tokens': 5}}


@pytest.fixture
def endpoint():
    server = ThreadingHTTPServer(('127.0.0.1', 0), _Endpoint)
    server.seen, server.delay = [], 0.0
    server.payload = ANSWER
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()


def remote(endpoint):
    return RemoteWorker('http://127.0.0.1:{0}/v1/chat/completions'.format(endpoint.server_port),
                        api_key='fixture-key', model='fixture')


# ---------------------------------------------------------------- the contract, on both

@pytest.mark.parametrize('worker', ['local', 'remote'])
def test_a_cancelled_worker_makes_no_call_and_reports_a_measured_zero(endpoint, worker):
    """Both backends must agree: no request, no spend, and a zero that was measured rather than
    left absent — an unknown figure here blocks every later budgeted assignment for nothing."""
    if worker == 'local':
        adapter, provider = local()
        count = lambda: len(provider.calls)
    else:
        adapter, count = remote(endpoint), (lambda: len(endpoint.seen))
    result = adapter.run(ASSIGNMENT, lambda: True)
    assert result['output'] == ''
    assert result['usage'] == MEASURED_ZERO, 'a run that made no request costs a measured zero'
    assert count() == 0, 'the case means nothing unless the backend really was not called'


@pytest.mark.parametrize('worker', ['local', 'remote'])
def test_an_answer_is_text_plus_a_usage_mapping(endpoint, worker):
    adapter = local()[0] if worker == 'local' else remote(endpoint)
    result = adapter.run(ASSIGNMENT, lambda: False)
    assert isinstance(result, dict)
    assert isinstance(result['output'], str) and result['output'].strip()
    usage = result.get('usage')
    if usage is not None:
        assert isinstance(usage, dict)
        for key, value in usage.items():
            assert key in ('input_tokens', 'output_tokens', 'usd'), key
            assert isinstance(value, (int, float)) and not isinstance(value, bool)


@pytest.mark.parametrize('worker', ['local', 'remote'])
def test_a_direct_write_assignment_is_refused_by_name(endpoint, worker):
    adapter = local()[0] if worker == 'local' else remote(endpoint)
    with pytest.raises(ValueError, match='direct writes'):
        adapter.run(dict(ASSIGNMENT, writes=['Notes/A.md']), lambda: False)


@pytest.mark.parametrize('worker', ['local', 'remote'])
def test_an_assignment_without_instructions_is_refused(endpoint, worker):
    adapter = local()[0] if worker == 'local' else remote(endpoint)
    with pytest.raises(ValueError, match='instructions'):
        adapter.run(dict(ASSIGNMENT, instructions='   '), lambda: False)


@pytest.mark.parametrize('worker', ['local', 'remote'])
def test_an_empty_answer_raises_instead_of_returning_an_empty_output(endpoint, worker):
    """A worker that answers nothing is not a finished worker; the registry would record it."""
    if worker == 'local':
        adapter = local(_Response(text='   '))[0]
    else:
        endpoint.payload = {'choices': [{'message': {'content': '   '}, 'finish_reason': 'stop'}]}
        adapter = remote(endpoint)
    with pytest.raises(ValueError):
        adapter.run(ASSIGNMENT, lambda: False)


@pytest.mark.parametrize('worker', ['local', 'remote'])
def test_a_figure_the_backend_did_not_observe_is_absent_not_zero(endpoint, worker):
    """The registry names a missing figure unknown; a zero it invented would read as free work."""
    if worker == 'local':
        adapter = local(_Response(tokens_complete=False))[0]
    else:
        endpoint.payload = {'choices': [{'message': {'content': 'the fixture answer'},
                                         'finish_reason': 'stop'}]}
        adapter = remote(endpoint)
    usage = adapter.run(ASSIGNMENT, lambda: False)['usage']
    for key in ('input_tokens', 'output_tokens', 'usd'):
        assert key not in usage, '{0} was never observed and must not be reported as {1}'.format(
            key, usage.get(key))
