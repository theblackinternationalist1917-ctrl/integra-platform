"""Expand behind fetch_url: what is sent where, what comes back, and when the built-in reader takes over."""
import json
import threading

import pytest

from decision_plane.http_security import tls_context
from integra_runtime import webread
from integra_runtime.config import RuntimeConfig


class FakeExpand:
    def __init__(self, status=200, body=None):
        self.status, self.body, self.sent = status, body or {}, []

    def connection(self, host, timeout=None, context=None):
        assert context is tls_context()
        fake = self
        class Response:
            status = fake.status
            def read(self, n=-1): return json.dumps(fake.body).encode()
        class Connection:
            def request(self, method, path, body=None, headers=None):
                fake.sent.append({'host': host, 'method': method, 'path': path, 'body': json.loads(body), 'headers': headers})
            def getresponse(self): return Response()
            def close(self): pass
        return Connection()


@pytest.fixture
def expand(monkeypatch):
    def make(**kwargs):
        fake = FakeExpand(**kwargs)
        monkeypatch.setenv(webread.KEY, 'xpnd_test')
        monkeypatch.delenv('INTEGRA_CREDENTIAL_BINDINGS', raising=False)
        monkeypatch.setattr(webread, 'check_url', lambda url: url)
        monkeypatch.setattr(webread.http.client, 'HTTPSConnection', fake.connection)
        return fake
    return make


PAGE = {'meta': {'url': 'https://meridian.example/pricing', 'title': 'Pricing',
                 'playground': 'https://expand.land/s/019abc'},
        'markdown': '## Plans\n\n| | Free | Business |\n|---|---|---|\n| Uptime SLA | ✗ | ✓ |\n\n[Docs](/docs)',
        'json': [{'id': 3, 'kind': 'network', 'body': {'plans': [{'name': 'Business', 'price': 19}]}},
                 {'id': 4, 'kind': 'inline', 'moreTokens': 9000, 'keys': ['huge']}]}


def test_page_comes_back_with_its_table_state_and_snapshot(expand):
    fake = expand(body=PAGE)
    row = webread.fetch('https://meridian.example/pricing')
    sent = fake.sent[0]
    assert sent['host'] == 'api.expand.ai' and sent['path'] == '/v1/fetch/json'
    assert sent['headers']['x-expand-api-key'] == 'xpnd_test' and sent['body'] == {'url': 'https://meridian.example/pricing'}
    assert '| Uptime SLA | ✗ | ✓ |' in row['text'] and row['text'].startswith('# Pricing')
    assert '"price":19' in row['text'] and 'huge' not in row['text']      # held-back entries are not invented
    assert row['snapshot'] == 'https://expand.land/s/019abc' and row['reader'] == 'Expand' and row['whole']
    assert row['links'] == ['https://meridian.example/docs']


def test_looking_for_asks_for_highlights_and_returns_only_them(expand):
    fake = expand(body={'meta': {'playground': 'https://expand.land/s/1'}, 'markdown': '',
                        'data': {'highlights': {'snippets': [{'text': 'Verify the signature first.'}]}}})
    row = webread.fetch('https://docs.example/webhooks', looking_for='signature verification')
    assert fake.sent[0]['body']['highlights'] == {'query': 'signature verification', 'maxResults': 8}
    assert 'Verify the signature first.' in row['text'] and not row['whole']


def test_a_dead_page_is_an_origin_error_not_an_expand_failure(expand):
    expand(body={'_tag': 'FetchOriginError', 'kind': 'dns', 'retryable': False})
    with pytest.raises(webread.OriginError, match='dns'):
        webread.fetch('https://gone.example/')


def test_expand_refusing_is_a_plain_failure(expand):
    expand(status=401, body={'_tag': 'Unauthorized'})
    with pytest.raises(RuntimeError, match='HTTP 401'):
        webread.fetch('https://example.com/')


def test_the_key_only_goes_to_the_host_it_was_saved_for(expand, monkeypatch):
    fake = expand(body=PAGE)
    monkeypatch.setenv('INTEGRA_CREDENTIAL_BINDINGS', json.dumps({webread.KEY: 'evil.example'}))
    with pytest.raises(Exception, match='evil.example'):
        webread.fetch('https://example.com/')
    assert fake.sent == []


def test_private_addresses_are_never_sent_out(monkeypatch):
    monkeypatch.setenv(webread.KEY, 'xpnd_test')
    monkeypatch.setattr(webread.http.client, 'HTTPSConnection', lambda *a, **k: pytest.fail('sent'))
    with pytest.raises(ValueError):
        webread.fetch('http://127.0.0.1/admin')


def test_cancelled_before_sending(expand):
    fake = expand(body=PAGE)
    cancel = threading.Event(); cancel.set()
    with pytest.raises(webread.Cancelled):
        webread.fetch('https://example.com/', cancel=cancel)
    assert fake.sent == []


def test_ready_needs_the_key_and_auto(monkeypatch):
    monkeypatch.delenv(webread.KEY, raising=False)
    assert not webread.ready(RuntimeConfig())
    monkeypatch.setenv(webread.KEY, 'xpnd_test')
    assert webread.ready(RuntimeConfig())
    assert not webread.ready(RuntimeConfig.from_dict({'web_reader': 'builtin'}))
    with pytest.raises(ValueError, match='web_reader'):
        RuntimeConfig.from_dict({'web_reader': 'expand-always'})


def test_snapshot_highlights_ask_expands_copy_and_retry_once(expand):
    fake = expand(body={'highlights': {'snippets': [
        {'source': 'markdown', 'text': 'Retries for up to three days.', 'score': 1},
        {'source': 'statejson', 'text': '{"registry_city": "Warrenton"}', 'score': .62}]}})
    row = webread.fetch('https://docs.example/webhooks', looking_for='retry window', snapshot_id='01a/b')
    assert fake.sent[0]['path'] == '/v1/snapshots/01a%2Fb/highlights'
    assert 'three days' in row['text'] and 'Warrenton' not in row['text']
    fake.body = {'_tag': 'FetchOriginError', 'kind': 'connectionTimeout', 'retryable': True}
    fake.sent.clear()
    with pytest.raises(RuntimeError) as failed:             # Expand's trouble: the built-in reader may still get in
        webread.fetch('https://slow.example/')
    assert len(fake.sent) == 2 and not isinstance(failed.value, webread.OriginError)


# --- fetch_url in a session ------------------------------------------------------------------------

def session(monkeypatch, reader):
    from integra_runtime import engine
    from integra_runtime.engine import Session
    from test_runtime import Host
    built_in = []
    monkeypatch.setattr(engine, 'fetch_url', lambda url, limit, cancel=None: built_in.append(url) or
                        {'path': url, 'text': 'plain page', 'links': []})
    monkeypatch.setattr(webread, 'fetch', reader)
    monkeypatch.setenv(webread.KEY, 'xpnd_test')
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'verifier': 'rules'}), Host(), lambda e: None)
    s.permissions = 'full-access'; s.prepare('t'); s.judge = s.judge_factory(s.config, lambda *a, **k: None)
    return s, built_in


def test_fetch_url_reads_with_expand_then_asks_its_snapshot(monkeypatch):
    calls = []
    def reader(url, limit, looking_for=None, snapshot_id=None, cancel=None):
        calls.append((looking_for, snapshot_id))
        if looking_for:
            return {'path': url, 'text': 'only the answer', 'reader': 'Expand', 'snapshot_id': snapshot_id, 'whole': False}
        return {'path': url, 'text': '| a | ✓ |', 'reader': 'Expand', 'snapshot': 'https://expand.land/s/x',
                'snapshot_id': 'snap1', 'whole': True}
    s, built_in = session(monkeypatch, reader)
    whole = s.execute('fetch_url', {'url': 'https://p.example/'}, 'what plans')
    assert whole['read_by'] == 'Expand' and whole['snapshot'] == 'https://expand.land/s/x'
    asked = s.execute('fetch_url', {'url': 'https://p.example/', 'looking_for': 'SSO?'}, 'what plans')
    assert calls == [(None, None), ('SSO?', 'snap1')] and asked['snapshot'] == 'https://expand.land/s/x'
    assert s.pages['https://p.example/'] == '| a | ✓ |'        # passages never replace the whole page
    assert built_in == []


def test_fetch_url_falls_back_when_expand_fails_but_not_when_the_page_is_dead(monkeypatch):
    def broken(url, limit, **kw): raise RuntimeError('Expand answered HTTP 503')
    s, built_in = session(monkeypatch, broken)
    result = s.execute('fetch_url', {'url': 'https://p.example/'}, 'q')
    assert result['read_by'] == 'built-in reader' and 'HTTP 503' in result['note'] and built_in == ['https://p.example/']
    def dead(url, limit, **kw): raise webread.OriginError('The page could not be read (dns)')
    s, built_in = session(monkeypatch, dead)
    with pytest.raises(webread.OriginError):
        s.execute('fetch_url', {'url': 'https://gone.example/'}, 'q')
    assert built_in == []


def test_looking_for_is_offered_only_with_expand(monkeypatch):
    s, _ = session(monkeypatch, lambda *a, **k: None)
    s.general = True
    spec = lambda: next(t for t in s.tools() if t['function']['name'] == 'fetch_url')['function']['parameters']['properties']
    assert 'looking_for' in spec()
    monkeypatch.delenv(webread.KEY)
    assert 'looking_for' not in spec()
