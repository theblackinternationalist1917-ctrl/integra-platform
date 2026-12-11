"""The optional remote worker backend: what it returns, and every way it refuses to look successful.

Keyless and offline: the endpoint is a stdlib server on loopback, so no network is reached and no
credential is used. Each refusal below is a way a dispatch can fail while an empty answer would have
read as a finished worker, which is what the registry would then record.
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from integra_runtime.remote_worker import RemoteWorker, RemoteWorkerError

ANSWER = {'choices': [{'message': {'content': 'the fixture answer'}, 'finish_reason': 'stop'}],
          'usage': {'prompt_tokens': 11, 'completion_tokens': 5}}
ASSIGNMENT = {'task': 'Report it', 'instructions': 'Read the fixture', 'prompt': 'Report it',
              'scope': [], 'output': 'report.md'}


class _Endpoint(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        self.server.seen.append({'body': self.rfile.read(length),
                                 'auth': self.headers.get('Authorization')})
        if self.server.delay:
            time.sleep(self.server.delay)
        status, payload = self.server.reply
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode('utf-8')
        try:
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except BrokenPipeError:  # a client that timed out is the case under test
            pass

    def log_message(self, *args):
        pass


@pytest.fixture
def endpoint():
    server = ThreadingHTTPServer(('127.0.0.1', 0), _Endpoint)
    server.seen, server.delay, server.reply = [], 0.0, (200, ANSWER)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()


def worker(endpoint, **options):
    return RemoteWorker('http://127.0.0.1:{0}/v1/chat/completions'.format(endpoint.server_port),
                        api_key='fixture-key', model='fixture', **options)


def test_a_run_returns_the_answer_and_the_usage_the_endpoint_stated(endpoint):
    result = worker(endpoint).run(ASSIGNMENT, lambda: False)
    assert result['output'] == 'the fixture answer'
    assert result['usage'] == {'input_tokens': 11, 'output_tokens': 5}
    sent = json.loads(endpoint.seen[0]['body'])
    assert sent['model'] == 'fixture'
    assert sent['messages'] == [{'role': 'system', 'content': 'Read the fixture'},
                                {'role': 'user', 'content': 'Report it'}]
    assert endpoint.seen[0]['auth'] == 'Bearer fixture-key'


def test_unreported_usage_stays_unknown_rather_than_zero(endpoint):
    endpoint.reply = (200, {'choices': [{'message': {'content': 'an answer'},
                                         'finish_reason': 'stop'}]})
    result = worker(endpoint).run(ASSIGNMENT, lambda: False)
    assert result['output'] == 'an answer'
    assert result['usage'] == {}
    # The registry reads an absent figure as unknown and a zero as work that cost nothing.
    assert 'input_tokens' not in result['usage'] and 'output_tokens' not in result['usage']


def test_a_tool_call_is_refused_by_name(endpoint):
    endpoint.reply = (200, {'choices': [{'message': {'content': '', 'tool_calls': [{'id': '1'}]},
                                         'finish_reason': 'tool_calls'}]})
    with pytest.raises(RemoteWorkerError, match='tool call'):
        worker(endpoint).run(ASSIGNMENT, lambda: False)


def test_a_cut_off_answer_is_refused_by_name(endpoint):
    endpoint.reply = (200, {'choices': [{'message': {'content': 'half a sen'},
                                         'finish_reason': 'length'}]})
    with pytest.raises(RemoteWorkerError, match='cut off'):
        worker(endpoint).run(ASSIGNMENT, lambda: False)


@pytest.mark.parametrize('payload', [
    {'choices': [{'message': {'content': '   '}, 'finish_reason': 'stop'}]},
    {'choices': []},
    {'error': {'message': 'no completion'}},
])
def test_an_empty_answer_is_refused_by_name(endpoint, payload):
    endpoint.reply = (200, payload)
    with pytest.raises(RemoteWorkerError, match='no answer|no completion'):
        worker(endpoint).run(ASSIGNMENT, lambda: False)


def test_a_failing_endpoint_is_refused_with_its_status(endpoint):
    endpoint.reply = (500, b'{"error":"unavailable"}')
    with pytest.raises(RemoteWorkerError, match='500'):
        worker(endpoint).run(ASSIGNMENT, lambda: False)


def test_an_endpoint_that_does_not_answer_is_refused_with_the_deadline(endpoint):
    endpoint.delay = 0.4
    with pytest.raises(RemoteWorkerError, match='within 0.15s'):
        worker(endpoint, timeout=0.15).run(ASSIGNMENT, lambda: False)


def test_a_plain_http_endpoint_that_is_not_this_machine_is_refused():
    with pytest.raises(ValueError, match='https'):
        RemoteWorker('http://example.com/v1/chat/completions', api_key='fixture-key')


def test_a_worker_cancelled_before_it_starts_sends_nothing(endpoint):
    result = worker(endpoint).run(ASSIGNMENT, lambda: True)
    # A request that was never made costs a measured zero, not an unknown figure: the local
    # backend reports this same shape, and an unknown here would stop every later budgeted
    # assignment in a batch for money that was never spent.
    assert result == {'output': '', 'usage': {'input_tokens': 0, 'output_tokens': 0, 'usd': 0}}
    assert endpoint.seen == []


def test_a_worker_stopped_mid_flight_returns_no_output_but_keeps_its_usage(endpoint):
    result = worker(endpoint).run(ASSIGNMENT, lambda: bool(endpoint.seen))
    assert endpoint.seen, 'the request must have been made for this case to mean anything'
    assert result['output'] == ''
    assert result['usage'] == {'input_tokens': 11, 'output_tokens': 5}


def test_an_assignment_that_writes_is_refused_before_any_request(endpoint):
    with pytest.raises(ValueError, match='stage output'):
        worker(endpoint).run(dict(ASSIGNMENT, writes=['report.md']), lambda: False)
    assert endpoint.seen == []


@pytest.mark.parametrize('message,finish', [({'content': 'half'}, 'length'),
    ({'content': '', 'tool_calls': [{'id': '1'}]}, 'tool_calls'), ({'content': ''}, 'stop')])
def test_refused_paid_answer_retains_reported_usage_in_registry(endpoint, message, finish):
    from integra_runtime.worker_adapter import run
    from integra_runtime.workers import Registry
    endpoint.reply = (200, {**ANSWER, 'choices': [{'message': message, 'finish_reason': finish}]})
    registry = Registry()
    result = run(registry, worker(endpoint), ASSIGNMENT, owner='audit')
    assert result['settle']['state'] == 'failed'
    assert result['settle']['usage']['input_tokens'] == 11
    assert result['settle']['usage']['output_tokens'] == 5
    assert 'output' not in result
    assert 'usd' in result['settle']['missing']


@pytest.mark.parametrize('timeout', [None, float('inf'), float('nan'), False, 0, -1])
def test_deadline_must_be_finite_and_positive(timeout):
    with pytest.raises(ValueError, match='deadline'):
        RemoteWorker('https://example.com/', api_key='fixture', timeout=timeout)


def test_response_is_closed_on_success_and_malformed_json():
    from io import BytesIO
    for body in (json.dumps(ANSWER).encode(), b'not JSON'):
        response = BytesIO(body)
        adapter = RemoteWorker('https://example.com/', api_key='fixture', opener=lambda *args: response)
        if body == b'not JSON':
            with pytest.raises(RemoteWorkerError, match='JSON'): adapter.run(ASSIGNMENT, lambda: False)
        else:
            assert adapter.run(ASSIGNMENT, lambda: False)['output']
        assert response.closed
