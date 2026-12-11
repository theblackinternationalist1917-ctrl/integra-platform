"""One contract, both worker backends — increment 9's local-adapter conformance.

`docs/REMAINING_WORKFLOWS_2026-10-16.md` names a *local adapter contract and conformance*
**before any optional remote backend**. The registry cannot tell the two apart: an adapter
implements ``run(assignment, stop)`` and returns the output text with the usage the work cost
(`worker_adapter.py` states that contract). Two suites that each assert their own backend's
behaviour are not a conformance check — nothing refuses the day the two drift apart — so this
file runs **the same cases against both backends** and requires the same answers from each.

The local backend is the subject: before this file `ProviderWorker.run` published the answer of a
worker that had been stopped while its call was in flight, where the remote one returns no
output and keeps the usage the request incurred.
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from integra_runtime.provider_worker import ProviderWorker
from integra_runtime.remote_worker import RemoteWorker

ASSIGNMENT = {'task': 'Report it', 'instructions': 'Read the fixture', 'prompt': 'Report it',
              'scope': [], 'output': 'report.md'}
ANSWER = {'choices': [{'message': {'content': 'the fixture answer'}, 'finish_reason': 'stop'}],
          'usage': {'prompt_tokens': 11, 'completion_tokens': 5}}
CANCELLED = {'output': '', 'usage': {'input_tokens': 0, 'output_tokens': 0, 'usd': 0}}


class _Response:
    """Only the fields `ProviderWorker` reads, so a case can state one at a time."""

    def __init__(self, text='the fixture answer', *, tool_calls=None, finish_reason='stop',
                 input_tokens=11, output_tokens=5, tokens_complete=True):
        self.text, self.tool_calls, self.finish_reason = text, tool_calls or [], finish_reason
        self.input_tokens, self.output_tokens = input_tokens, output_tokens
        self.cached_input_tokens, self.tokens_complete = 0, tokens_complete
        self.model = 'fixture-unpriced'


class _Provider:
    def __init__(self, response, calls, on_call=None):
        self.response, self.calls, self.on_call = response, calls, on_call
        self.metered = False

    def complete(self, messages, tools=None):
        self.calls.append({'messages': messages, 'tools': tools})
        if self.on_call:
            self.on_call()
        return self.response


class _Endpoint(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        self.server.seen.append(self.rfile.read(length))
        if self.server.on_request:
            self.server.on_request()
        data = json.dumps(ANSWER).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture
def endpoint():
    server = ThreadingHTTPServer(('127.0.0.1', 0), _Endpoint)
    server.seen, server.on_request = [], None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()


def local(response=None, calls=None, on_call=None):
    calls = [] if calls is None else calls
    provider = _Provider(response or _Response(), calls, on_call)
    worker = ProviderWorker(SimpleNamespace(model='fixture-unpriced', prices=None),
                            provider_factory=lambda config: provider)
    return worker, calls


def remote(endpoint, on_request=None):
    endpoint.on_request = on_request
    worker = RemoteWorker('http://127.0.0.1:{0}/v1/chat/completions'.format(endpoint.server_port),
                          api_key='fixture-key', model='fixture', timeout=5)
    return worker


def both(endpoint, *, response=None, stop_after=True):
    """One case, two backends, each with its own stop flag and its own evidence of the call."""
    local_seen, remote_seen = {'yes': False}, {'yes': False}
    local_worker, local_calls = local(response, on_call=lambda: local_seen.update(yes=True))
    remote_worker = remote(endpoint, on_request=lambda: remote_seen.update(yes=True))
    local_stop = (lambda: local_seen['yes']) if stop_after else (lambda: False)
    remote_stop = (lambda: remote_seen['yes']) if stop_after else (lambda: False)
    return [('local', lambda: local_worker.run(dict(ASSIGNMENT), local_stop),
             lambda: len(local_calls)),
            ('remote', lambda: remote_worker.run(dict(ASSIGNMENT), remote_stop),
             lambda: len(endpoint.seen))]


def test_cancelled_before_start_makes_no_request_and_reports_a_measured_zero(endpoint):
    local_worker, calls = local()
    assert local_worker.run(dict(ASSIGNMENT), lambda: True) == CANCELLED
    assert calls == [], 'the local backend made a request for a worker that was already stopped'
    worker = remote(endpoint)
    assert worker.run(dict(ASSIGNMENT), lambda: True) == CANCELLED
    assert endpoint.seen == [], 'the remote backend sent a request for a stopped worker'


def test_cancelled_while_the_call_was_in_flight_publishes_no_output_and_keeps_the_usage(endpoint):
    for backend, run, made in both(endpoint):
        result = run()
        assert made() == 1, backend + ': the case must reach the backend for this to be a reading'
        assert result['output'] == '', backend + ' published the answer of a stopped worker'
        assert result['usage']['input_tokens'] == 11, backend + ' dropped the usage it incurred'


def test_an_unusable_answer_is_refused_by_name_and_still_carries_its_usage(endpoint):
    local_worker, _ = local(_Response('   '))
    with pytest.raises(ValueError) as refused:
        local_worker.run(dict(ASSIGNMENT), lambda: False)
    assert 'no answer' in str(refused.value)
    assert refused.value.usage['input_tokens'] == 11


def test_a_direct_write_is_refused_by_both_backends(endpoint):
    local_worker, calls = local()
    with pytest.raises(ValueError, match='direct writes are not supported'):
        local_worker.run(dict(ASSIGNMENT, writes=['notes/a.md']), lambda: False)
    assert calls == []
    worker = remote(endpoint)
    with pytest.raises(ValueError, match='direct writes are not supported'):
        worker.run(dict(ASSIGNMENT, writes=['notes/a.md']), lambda: False)
    assert endpoint.seen == []


def test_an_answer_is_returned_with_the_usage_when_the_worker_is_not_stopped(endpoint):
    local_worker, _ = local()
    assert local_worker.run(dict(ASSIGNMENT), lambda: False) == {
        'output': 'the fixture answer', 'usage': {'input_tokens': 11, 'output_tokens': 5}}
    worker = remote(endpoint)
    assert worker.run(dict(ASSIGNMENT), lambda: False) == {
        'output': 'the fixture answer', 'usage': {'input_tokens': 11, 'output_tokens': 5}}
