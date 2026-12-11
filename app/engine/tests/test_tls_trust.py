"""Engine HTTPS trusts the operating system's certificate store, not a bundled CA file.

The live tests use we-have-a-problem.com, whose hosts serve chains through the eMudhra
intermediates compromised in October 2026 (and one good chain as a control). A failure
there on Linux means the machine's ca-certificates package predates the fix. They reach the
network, so they run only with INTEGRA_LIVE_TLS=1; the default suite opens no connection."""
import os
import re
import socket
import ssl
from pathlib import Path

import pytest

from decision_plane.http_security import tls_context

SRC = Path(__file__).resolve().parents[1] / 'src'
GOOD = 'https://emudhra.we-have-a-problem.com/'
COMPROMISED = ['https://dv-g3b-emudhra.we-have-a-problem.com/',       # via emSign Root TLS CA - G3
               'https://dv-g3b-aaa-emudhra.we-have-a-problem.com/']   # via Sectigo's AAA cross-sign


QUESTION = {'probe': {'type': 'noul', 'instructions': 'Is this a probe?',
                       'criteria': {'true': 'It is.', 'false': 'It is not.'}}}


live = pytest.mark.skipif(os.environ.get('INTEGRA_LIVE_TLS') != '1',
                          reason='live TLS checks reach the network; set INTEGRA_LIVE_TLS=1')


@pytest.fixture
def online():
    # Probed only once a live test has been opted into and selected, never at collection.
    try: socket.create_connection(('emudhra.we-have-a-problem.com', 443), timeout=5).close()
    except OSError: pytest.skip('we-have-a-problem.com is unreachable')


def _refused_by_certificate(call):
    with pytest.raises(BaseException) as caught:
        call()
    error = caught.value
    while error is not None and not isinstance(error, ssl.SSLCertVerificationError):
        error = error.__cause__ or error.__context__
    assert error is not None, f'failed, but not on the certificate: {caught.value!r}'


def test_context_is_the_os_trust_store():
    import truststore
    context = tls_context()
    assert isinstance(context, truststore.SSLContext)
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname


# Plain HTTP to the engine's own llama-server on 127.0.0.1; no certificate involved.
LOCAL_HTTP = {'integra_runtime/local_server.py', 'integra_runtime/small_local.py'}


def _calls(text, name):
    """The full argument text of each call to `name`, nested parentheses included."""
    for match in re.finditer(re.escape(name) + r'\(', text):
        depth, start = 1, match.end()
        for end in range(start, len(text)):
            depth += {'(': 1, ')': -1}.get(text[end], 0)
            if depth == 0:
                yield text[start:end]; break


def test_no_engine_https_bypasses_the_shared_context():
    # Each way the engine opens HTTPS must be handed tls_context(); a bare default would fall
    # back to whichever CA file the interpreter was built with.
    offences = []
    for path in [*SRC.joinpath('integra_runtime').rglob('*.py'), *SRC.joinpath('decision_plane').rglob('*.py')]:
        text, where = path.read_text(), path.relative_to(SRC).as_posix()   # '\' on Windows
        offences += [f'{where}: {m.group(0)}' for m in
                     re.finditer(r'create_default_context|_create_unverified_context|verify\s*=\s*False', text)]
        for name, needs in [('HTTPSConnection', 'context='), ('urlopen', 'context='),
                            ('httpx2.Client', 'verify='), ('httpx2.HTTPTransport', 'verify=')]:
            offences += [f'{where}: {name}({args})' for args in _calls(text, name)
                         if needs not in args and where not in LOCAL_HTTP]
    assert offences == []


FIXTURES = Path(__file__).resolve().parent / 'fixtures' / 'tls'


def _served(name):
    """The chain a test host served (captured 2026-10-23 with openssl s_client -showcerts)."""
    text = (FIXTURES / f'{name}-chain.pem').read_text()
    return [ssl.PEM_cert_to_DER_cert(block.strip() + '\n-----END CERTIFICATE-----\n')
            for block in text.split('-----END CERTIFICATE-----')[:-1]]


def test_blocklist_refuses_a_chain_through_a_compromised_ca_offline():
    # Runs on every platform without the network: the OS store let windows-latest connect
    # through these chains, so the blocklist is what refuses them there.
    from decision_plane.tls_blocklist import refuse_compromised
    for name in ('emsign', 'aaa'):
        chain = _served(name)
        with pytest.raises(ssl.SSLCertVerificationError, match='compromised CA'):
            refuse_compromised(chain)
        with pytest.raises(ssl.SSLCertVerificationError, match='compromised CA'):
            refuse_compromised(chain[:1])     # leaf only: the OS could fetch the intermediate itself
    refuse_compromised(_served('good'))


@live
def test_good_chain_still_connects(online):
    from integra_runtime.execution import fetch_url
    assert fetch_url(GOOD, 200)['status'] == 200


@live
def test_blocklist_runs_after_the_os_accepts(online, monkeypatch):
    # macOS refuses the compromised hosts itself, so the hook is shown on a chain the OS accepts:
    # list the good host's issuer and its connection must be refused.
    from decision_plane import tls_blocklist
    from integra_runtime.execution import fetch_url
    leaf = ssl.PEM_cert_to_DER_cert(ssl.get_server_certificate((GOOD.split('/')[2], 443), timeout=10))
    issuer, _ = tls_blocklist._issuer_and_key(leaf)
    monkeypatch.setattr(tls_blocklist, '_NAMES', tls_blocklist._NAMES | {issuer})
    _refused_by_certificate(lambda: fetch_url(GOOD, 200, timeout=10))


@live
@pytest.mark.parametrize('url', COMPROMISED)
def test_compromised_chain_refused_on_every_path(url, online):
    import http.client, urllib.parse, urllib.request
    import httpx2
    from decision_plane.http_security import bounded_sdk_transport, open_model_request
    from decision_plane.transport import LiveTransport
    from integra_runtime.execution import fetch_url

    host = urllib.parse.urlsplit(url).hostname
    _refused_by_certificate(lambda: fetch_url(url, 200, timeout=10))                       # web_fetch tool
    _refused_by_certificate(lambda: open_model_request(urllib.request.Request(url), 10))   # model providers
    _refused_by_certificate(lambda: urllib.request.urlopen(url, timeout=10, context=tls_context()))  # model downloads
    def expand():                                                                          # webread (Expand)
        connection = http.client.HTTPSConnection(host, timeout=10, context=tls_context())
        try: connection.request('GET', '/'); connection.getresponse()
        finally: connection.close()
    _refused_by_certificate(expand)
    with httpx2.Client(timeout=10, transport=bounded_sdk_transport()) as client:            # Jev, supervised
        _refused_by_certificate(lambda: client.get(url))
    with httpx2.Client(timeout=10, verify=tls_context()) as client:                        # Jev, standalone
        _refused_by_certificate(lambda: client.get(url))
    live_transport = LiveTransport(api_key='test-key', timeout=10, base_url=url.rstrip('/'))  # Jev, default client
    _refused_by_certificate(lambda: live_transport.send({'probe': 1}, QUESTION, 'jev'))
