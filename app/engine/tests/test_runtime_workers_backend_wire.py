"""Increment 9's optional remote backend, reachable from the wire by name.

`remote_worker.RemoteWorker` held the adapter contract perfectly and no host could select it: the
only backend `workers.run` built was `ProviderWorker` over this engine's own configuration, so
increment 9's *optional remote backend* was library code with no caller. `workers.run` now reads
`settings.backend` (`local` by default, `remote` naming `endpoint`/`api_key`/`model`/`timeout`) and
refuses a name it does not know **before any worker is spawned**, so a request cannot run an
assignment somewhere the caller did not name.

Keyless and offline: the endpoint is a stdlib server on loopback, and the local path is proved by
what `ProviderWorker` refuses before it would ever build a client. What a live provider key would
settle and these cannot: whether a *model* would produce a usable answer through either backend.
"""
import io
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server

PAPER = {'task': 'summarise the reading', 'instructions': 'Read the paper and summarise it.',
         'prompt': 'summarise the reading', 'scope': ['Notes/a.md'], 'output': 'Drafts/a.md'}
ANSWER = {'choices': [{'message': {'content': 'the fixture answer'}, 'finish_reason': 'stop'}],
          'usage': {'prompt_tokens': 11, 'completion_tokens': 5}}
KEY = 'fixture-key-not-a-real-credential'


class _Endpoint(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        self.server.seen.append({'body': self.rfile.read(length),
                                 'auth': self.headers.get('Authorization')})
        status, payload = self.server.reply
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture
def endpoint():
    server = ThreadingHTTPServer(('127.0.0.1', 0), _Endpoint)
    server.seen, server.reply = [], (200, ANSWER)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()


class Wire:
    """A live server on a temporary record path, and a way to send a request and read its reply."""

    def __init__(self, server, record, out):
        self.server, self.record, self.out = server, record, out

    def ask(self, message, seconds=20):
        self.server.dispatch({'v': 2, **message})
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            for line in self.out.getvalue().splitlines():
                row = json.loads(line)
                if row.get('id') == message['id']:
                    return row
            time.sleep(0.01)
        raise AssertionError('no reply arrived for {0!r} within {1} s; output so far: {2!r}'
                             .format(message['id'], seconds, self.out.getvalue()))


@pytest.fixture
def wire(tmp_path, monkeypatch):
    monkeypatch.setenv('INTEGRA_WORKERS_DIR', str(tmp_path / 'workers'))
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig.from_dict({}))
    return Wire(server, tmp_path / 'workers' / 'registry.json', out)


def remote_settings(endpoint, **extra):
    return {'backend': 'remote', 'model': 'fixture', 'api_key': KEY,
            'endpoint': 'http://127.0.0.1:{0}/v1/chat/completions'.format(endpoint.server_port),
            **extra}


def batch(wire, ident, assignments, **extra):
    return wire.ask({'id': ident, 'op': 'workers.run', 'assignments': assignments,
                     'owner': 'coordinator', **extra})


def test_a_batch_can_name_the_remote_backend_and_records_what_it_stated(wire, endpoint):
    reply = batch(wire, 'r1', [dict(PAPER)], settings=remote_settings(endpoint))
    assert reply['ok'] is True, reply
    result = reply['result']

    assert [row['state'] for row in result['ran']] == ['done'], result
    # The endpoint was reached, with this assignment's own instructions and prompt.
    assert len(endpoint.seen) == 1
    sent = json.loads(endpoint.seen[0]['body'])
    assert sent['messages'] == [{'role': 'system', 'content': PAPER['instructions']},
                               {'role': 'user', 'content': PAPER['prompt']}]
    # Tokens it stated are the batch's usage; a figure it did not state (usd) stays unknown rather
    # than being read as free work.
    assert result['usage'] == {'input_tokens': 11, 'output_tokens': 5, 'usd': 0}
    assert result['usage_complete'] is False
    assert 'usd' in result['missing_usage']

    record = json.loads(wire.record.read_text('utf-8'))
    assert [worker['status'] for worker in record['workers']] == ['done']


def test_the_remote_credential_is_in_no_reply_and_in_no_record(wire, endpoint):
    reply = batch(wire, 'r1', [dict(PAPER)], settings=remote_settings(endpoint))
    assert reply['ok'] is True, reply
    assert endpoint.seen[0]['auth'] == 'Bearer ' + KEY    # it reached the endpoint, and only it
    assert KEY not in json.dumps(reply)
    assert KEY not in wire.record.read_text('utf-8')


def test_the_local_backend_is_the_default_and_is_still_this_engines_own_model(wire):
    """No `backend` means the engine's configured model, proved by `ProviderWorker`'s own refusal."""
    reply = batch(wire, 'r1', [{'task': 'no instructions at all', 'scope': [], 'output': 'x.md'}])
    assert reply['ok'] is True, reply
    row = reply['result']['ran'][0]
    assert row['state'] == 'failed'
    assert row['reason'] == 'adapter_failed'
    # The refusal is the local backend's, reached without a provider client being built.
    assert 'worker instructions must be text' in row['reason_text']

    named = batch(wire, 'r2', [{'task': 'still none', 'scope': [], 'output': 'y.md'}],
                  settings={'backend': 'local'})
    assert named['result']['ran'][0]['reason_text'] == row['reason_text']


def test_an_unknown_backend_is_refused_by_name_before_a_worker_is_spawned(wire):
    reply = batch(wire, 'r1', [dict(PAPER)], settings={'backend': 'cloud'})
    assert reply['ok'] is False, reply
    message = reply['error']['message']
    assert 'backend must be one of local, remote' in message and "'cloud'" in message
    assert not wire.record.exists(), 'a refused backend must not have admitted a worker'


@pytest.mark.parametrize('settings, named', [
    ({'backend': 'remote', 'api_key': KEY}, 'endpoint'),
    ({'backend': 'remote', 'api_key': '   ', 'endpoint': 'http://127.0.0.1:9/v1'},
     'api_key'),
])
def test_a_remote_backend_missing_its_endpoint_or_key_is_refused(wire, settings, named):
    reply = batch(wire, 'r1', [dict(PAPER)], settings=settings)
    assert reply['ok'] is False, reply
    assert named in reply['error']['message']
    assert not wire.record.exists()


def test_an_endpoint_off_this_machine_must_be_https(wire):
    reply = batch(wire, 'r1', [dict(PAPER)],
                  settings={'backend': 'remote', 'api_key': KEY,
                            'endpoint': 'http://example.com/v1/chat/completions'})
    assert reply['ok'] is False, reply
    assert 'must be https' in reply['error']['message']
    assert not wire.record.exists()
