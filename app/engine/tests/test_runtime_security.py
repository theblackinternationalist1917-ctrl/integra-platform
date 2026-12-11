"""GUI handoff tests: fake values only, no login Keychain or external requests."""
import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from integra_runtime import credentials
from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server


@pytest.mark.parametrize('manifest', ['[]', 'null', '{', '{"PROBE_KEY":7}',
    '{"PATH":"api.example"}', '{"PROBE_KEY":"api.example/path"}',
    '{"PROBE_KEY":"api.example","PROBE_KEY":"other.example"}',
    '{"PROBE_KEY":"user@api.example"}'])
def test_invalid_gui_binding_manifest_fails_closed(monkeypatch, manifest):
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', manifest)
    with pytest.raises(credentials.CredentialError): credentials.load(['PROBE_KEY'])
    with pytest.raises(credentials.CredentialError): credentials.check_endpoint('PROBE_KEY', 'https://api.example')


def test_gui_never_reloads_keys_from_keychain_or_dotenv(tmp_path, monkeypatch):
    from decision_plane.env import load_dotenv
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', '{}')
    monkeypatch.delenv('PROBE_KEY', raising=False)
    monkeypatch.setattr(credentials, 'read', lambda *a, **k: pytest.fail('Keychain secret read'))
    monkeypatch.setattr(credentials, 'saved', lambda *a, **k: pytest.fail('Keychain presence read'))
    dotenv = tmp_path / '.env'; dotenv.write_text('PROBE_KEY=fake-key\nTYPESAFE_BASE_URL=https://other.example')
    assert load_dotenv(dotenv) == []
    assert credentials.load(['PROBE_KEY']) == []
    assert credentials.status(['PROBE_KEY']) == {'PROBE_KEY': False}
    with pytest.raises(credentials.CredentialError): credentials.store('PROBE_KEY', 'fake-key-only', 'https://api.example')
    with pytest.raises(credentials.CredentialError): credentials.delete('PROBE_KEY')


@pytest.mark.parametrize('url,host', [('https://api.example:443/v1', 'api.example'),
    ('http://localhost:80/v1', 'localhost'), ('http://[::1]:1234/v1', '[::1]:1234'),
    ('https://bücher.example/v1', 'xn--bcher-kva.example')])
def test_gui_and_runtime_endpoint_normalization_agree(monkeypatch, url, host):
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', json.dumps({'PROBE_KEY': host}))
    credentials.check_endpoint('PROBE_KEY', url)
    with pytest.raises(credentials.CredentialError): credentials.check_endpoint('PROBE_KEY', 'https://other.example')


def test_missing_binding_cannot_use_environment_key_for_provider_or_verifier(monkeypatch):
    from integra_runtime.providers import create_provider
    from integra_runtime.verifiers import make_judge
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', '{}')
    monkeypatch.setenv('PROBE_KEY', 'fake-key-only')
    with pytest.raises(credentials.CredentialError):
        create_provider(RuntimeConfig(key_env='PROBE_KEY'))
    with pytest.raises(credentials.CredentialError):
        make_judge(RuntimeConfig(verifier='model', verifier_key_env='PROBE_KEY',
                   verifier_model='fixture', verifier_base_url='https://other.example'), lambda *a, **k: None)


def test_capabilities_include_enforced_credential_and_skill_contracts():
    out = io.StringIO(); server = Server(io.StringIO(), out, RuntimeConfig())
    server.dispatch({'v': 2, 'op': 'hello', 'id': 'fixture'})
    caps = json.loads(out.getvalue())['result']['capabilities']
    assert {'credential_bindings', 'gui_security_v1', 'skill_revision_trust'} <= set(caps)
    assert 'skill_approval' not in caps


@pytest.mark.parametrize('caller', ['provider', 'stream', 'verifier'])
def test_authenticated_model_redirect_never_reaches_second_server(monkeypatch, caller):
    from integra_runtime.providers import _default_http_post, _default_http_stream
    from decision_plane.backends.openai_compat import _default_http_post as verifier_post
    hits = []
    class Destination(BaseHTTPRequestHandler):
        def do_GET(self): hits.append(self.headers.get('Authorization')); self.send_response(200); self.end_headers()
        do_POST = do_GET
        def log_message(self, *a): pass
    destination = ThreadingHTTPServer(('127.0.0.1', 0), Destination)
    class Origin(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers.get('Content-Length', '0')))
            self.send_response(302)
            self.send_header('Location', f'http://127.0.0.1:{destination.server_port}/stolen')
            self.send_header('Content-Length', '0')
            self.end_headers()
        def log_message(self, *a): pass
    origin = ThreadingHTTPServer(('127.0.0.1', 0), Origin)
    threads = [threading.Thread(target=s.serve_forever, daemon=True) for s in (destination, origin)]
    for t in threads: t.start()
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', '{}')
    try:
        url = f'http://127.0.0.1:{origin.server_port}/chat/completions'
        args = (url, {'Authorization': 'Bearer fake-only'}, {'private': 'fake-prompt'}, 2)
        if caller == 'stream':
            with pytest.raises(Exception, match='302'): list(_default_http_stream(*args))
        else:
            status, _ = (_default_http_post if caller == 'provider' else verifier_post)(*args)
            assert status == 302
        assert hits == []
    finally:
        for s in (origin, destination): s.shutdown(); s.server_close()
        for t in threads: t.join()


def test_provider_and_verifier_body_read_is_bounded():
    from decision_plane.http_security import read_model_body, RESPONSE_LIMIT
    class Huge:
        def read(self, n):
            assert n == RESPONSE_LIMIT + 1
            return b'x' * n
    with pytest.raises(ValueError, match='safety limit'): read_model_body(Huge())


def test_streamed_model_line_is_bounded_before_json_parsing(monkeypatch):
    from decision_plane import http_security
    from integra_runtime.providers import _default_http_stream, ProviderError
    response = io.BytesIO(b'x' * (1024 * 1024 + 1))
    monkeypatch.setattr(http_security, 'open_model_request', lambda *a: response)
    with pytest.raises(ProviderError, match='safety limit'):
        list(_default_http_stream('https://api.example', {}, {}, 1))


def test_jev_uses_explicit_endpoint_and_closed_http_client(monkeypatch):
    from integra_runtime.judgments import Judgments
    import typesafe_sdk
    seen = {}
    class Client:
        def __init__(self, **options): seen.update(options)
    monkeypatch.setattr(typesafe_sdk, 'TypeSafeClient', Client)
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', '{"TYPESAFE_API_KEY":"api.typesafe.ai"}')
    monkeypatch.setenv('TYPESAFE_API_KEY', 'fake-jev-only')
    monkeypatch.setenv('TYPESAFE_BASE_URL', 'https://api.typesafe.ai')
    judge = Judgments(RuntimeConfig(), lambda *a, **k: None)
    try:
        assert seen['base_url'] == 'https://api.typesafe.ai'
        assert seen['api_key'] == 'fake-jev-only'
        assert seen['http_client'].follow_redirects is False
        assert seen['http_client']._trust_env is False
        # Each request rechecks authorization, not just the constructor.
        monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', '{}')
        with pytest.raises(credentials.CredentialError): judge.transport.send({}, {}, 'fixture')
    finally: seen['http_client'].close()


def test_sdk_response_limit_applies_before_buffering_and_parsing():
    import httpx2
    from decision_plane.http_security import bounded_sdk_transport, RESPONSE_LIMIT
    class Bytes(httpx2.SyncByteStream):
        def __iter__(self):
            for _ in range(9): yield b'x' * (1024 * 1024)
    inner = httpx2.MockTransport(lambda request: httpx2.Response(200, stream=Bytes()))
    with httpx2.Client(transport=bounded_sdk_transport(inner)) as client:
        with pytest.raises(ValueError, match='safety limit'): client.get('https://fixture.example')


def test_sdk_cannot_expand_an_unexpected_compressed_response():
    import httpx2
    from decision_plane.http_security import bounded_sdk_transport
    class Bomb(httpx2.SyncByteStream):
        def __iter__(self): pytest.fail('encoded body was consumed')
    inner = httpx2.MockTransport(lambda r: httpx2.Response(200, headers={'Content-Encoding': 'gzip'}, stream=Bomb()))
    with httpx2.Client(transport=bounded_sdk_transport(inner)) as client:
        with pytest.raises(ValueError, match='Encoded model response refused'): client.get('https://fixture.example')
