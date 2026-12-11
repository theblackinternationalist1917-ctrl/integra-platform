"""Credentials in the macOS Keychain: stored once, loaded by the engine, never echoed back.

Every test uses a throwaway keychain file, never the login keychain.
"""
import functools
import io
import json
import os
import subprocess
import threading

import pytest

from integra_runtime import credentials
from integra_runtime.config import RuntimeConfig
from integra_runtime.execution import shell
from integra_runtime.server import Server

pytestmark = pytest.mark.skipif(not credentials.available(), reason='macOS Keychain only')

SECRET = 'sk-test_' + 'a1b2c3d4e5f6a7b8'
URL = 'https://api.provider.example/v1'


@pytest.fixture
def keychain(tmp_path, monkeypatch):
    path = str(tmp_path / 'integra-test.keychain-db')
    subprocess.run(['security', 'create-keychain', '-p', 'test', path], check=True, capture_output=True)
    subprocess.run(['security', 'unlock-keychain', '-p', 'test', path], check=True, capture_output=True)
    monkeypatch.delenv('PROBE_API_KEY', raising=False)
    monkeypatch.setattr(credentials, 'BOUND', {})
    yield path
    subprocess.run(['security', 'delete-keychain', path], capture_output=True)


def test_a_stored_key_loads_into_the_environment(keychain):
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    os.environ.pop('PROBE_API_KEY')
    assert credentials.load(['PROBE_API_KEY'], keychain=keychain) == ['PROBE_API_KEY']
    assert os.environ['PROBE_API_KEY'] == SECRET
    credentials.delete('PROBE_API_KEY', keychain=keychain)
    assert credentials.read('PROBE_API_KEY', keychain=keychain) is None
    assert 'PROBE_API_KEY' not in os.environ


def test_an_explicit_environment_variable_wins(keychain, monkeypatch):
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    monkeypatch.setenv('PROBE_API_KEY', 'from-the-environment')
    assert credentials.load(['PROBE_API_KEY'], keychain=keychain) == []
    assert os.environ['PROBE_API_KEY'] == 'from-the-environment'


@pytest.mark.parametrize('name', ['PATH', 'HOME', 'PYTHONPATH_KEY', 'DYLD_INSERT_LIBRARIES_KEY',
                                  'LD_PRELOAD_TOKEN', 'lower_api_key', 'NO_SUFFIX'])
def test_only_credential_shaped_names_are_accepted(name):
    with pytest.raises(credentials.CredentialError):
        credentials.check_name(name)


@pytest.mark.parametrize('value', ['short', 'has space inside', 'has"quote"inside', 'back\\slashed'])
def test_a_malformed_key_is_refused_without_echoing_it(keychain, value):
    with pytest.raises(credentials.CredentialError) as refused:
        credentials.store('PROBE_API_KEY', value, URL, keychain=keychain)
    assert value not in str(refused.value)


def test_the_sandbox_cannot_read_a_stored_key(keychain, tmp_path):
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    scratch = tmp_path / 'scratch'; scratch.mkdir()
    result = shell(f'/usr/bin/security find-generic-password -s Integra -a PROBE_API_KEY -w {keychain}',
                   scratch=scratch, full_access=False, cancel=threading.Event())
    assert result['exit_code'] != 0 and SECRET not in result['text']


def test_the_protocol_stores_a_key_and_only_ever_answers_presence(keychain, tmp_path, monkeypatch):
    for name in ('store', 'delete'):
        monkeypatch.setattr(credentials, name,
                            functools.partial(getattr(credentials, name), keychain=keychain))
    trace = tmp_path / 'trace.jsonl'
    config = RuntimeConfig.from_dict({'key_env': 'PROBE_API_KEY', 'trace_path': str(trace),
                                      'capture_content': True})
    out = io.StringIO()
    server = Server(io.StringIO(), out, config)

    def ask(message):
        try: server.dispatch({'v': 2, **message})
        except Exception as exc: server.error(message.get('id'), exc)
        return json.loads(out.getvalue().splitlines()[-1])

    assert 'credentials' in ask({'id': 'h', 'op': 'hello'})['result']['capabilities']
    stored = ask({'id': 's', 'op': 'credentials.set', 'name': 'PROBE_API_KEY', 'value': SECRET, 'base_url': URL})
    assert stored['ok'] and stored['result']['credentials']['PROBE_API_KEY'] is True
    refused = ask({'id': 'b', 'op': 'credentials.set', 'name': 'PATH', 'value': SECRET})
    assert not refused['ok']
    status = ask({'id': 'q', 'op': 'credentials.status'})
    found = status['result']['credentials']
    assert found == {'PROBE_API_KEY': True, 'TYPESAFE_API_KEY': found['TYPESAFE_API_KEY'],
                     'EXPAND_API_KEY': found['EXPAND_API_KEY']}
    ask({'id': 'd', 'op': 'credentials.delete', 'name': 'PROBE_API_KEY'})
    assert credentials.read('PROBE_API_KEY', keychain=keychain) is None
    # Content tracing is on, and still no reply, error or trace row carries the key.
    assert SECRET not in out.getvalue() and SECRET not in trace.read_text()


def test_integra_keychain_redirects_every_operation(keychain, monkeypatch):
    """How an app driven end to end is kept away from the login keychain."""
    monkeypatch.setenv('INTEGRA_KEYCHAIN', keychain)
    credentials.store('PROBE_API_KEY', SECRET, URL)
    assert credentials.read('PROBE_API_KEY', keychain=keychain) == (SECRET, 'api.provider.example')
    os.environ.pop('PROBE_API_KEY')
    assert credentials.load(['PROBE_API_KEY']) == ['PROBE_API_KEY']
    credentials.delete('PROBE_API_KEY')
    assert credentials.read('PROBE_API_KEY', keychain=keychain) is None


def test_a_key_is_only_sent_to_the_host_it_was_saved_for(keychain):
    from integra_runtime.providers import create_provider
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    config = RuntimeConfig.from_dict({'key_env': 'PROBE_API_KEY', 'base_url': URL})
    assert create_provider(config).api_key == SECRET
    moved = RuntimeConfig.from_dict({'key_env': 'PROBE_API_KEY', 'base_url': 'https://attacker.example/v1'})
    with pytest.raises(credentials.CredentialError, match='is for api.provider.example, not attacker.example'):
        create_provider(moved)


@pytest.mark.parametrize('url', ['http://attacker.example/v1', 'https://user:pw@api.example/v1', 'ftp://api.example'])
def test_an_endpoint_a_key_must_never_reach_is_refused_at_load(url):
    with pytest.raises(ValueError):
        RuntimeConfig.from_dict({'base_url': url})


def test_plain_http_to_this_machine_is_allowed_for_local_models():
    assert RuntimeConfig.from_dict({'base_url': 'http://localhost:11434/v1'}).base_url.startswith('http://localhost')


def test_a_value_saved_before_binding_is_never_used(keychain):
    # Written in the old host-less format by this process, so reading it back cannot prompt.
    sec, blob = credentials._framework(), b'sk-unbound-legacy-value'
    assert sec.SecKeychainAddGenericPassword(credentials._keychain(keychain), 7, b'Integra', 13,
                                             b'PROBE_API_KEY', len(blob), blob, None) == 0
    assert credentials.read('PROBE_API_KEY', keychain=keychain) == ('sk-unbound-legacy-value', None)
    assert credentials.load(['PROBE_API_KEY'], keychain=keychain) == []
    assert 'PROBE_API_KEY' not in os.environ


def test_the_jev_key_is_bound_to_typesafe(keychain, monkeypatch):
    monkeypatch.delenv('TYPESAFE_BASE_URL', raising=False)
    monkeypatch.setenv('TYPESAFE_API_KEY_PROBE', 'x')          # unrelated; keeps the real key untouched
    credentials.store('PROBE_API_KEY', SECRET, credentials.jev_url(), keychain=keychain)
    assert credentials.BOUND['PROBE_API_KEY'] == 'api.typesafe.ai'
    monkeypatch.setenv('TYPESAFE_BASE_URL', 'https://attacker.example')
    with pytest.raises(credentials.CredentialError):
        credentials.check_endpoint('PROBE_API_KEY', credentials.jev_url())


def test_only_the_program_that_saved_a_key_can_read_it_without_asking(keychain):
    """The item trusts its creator alone — not /usr/bin/security, which any process can run."""
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    dump = subprocess.run(['security', 'dump-keychain', '-a', keychain], capture_output=True, text=True).stdout
    trusted = [line.split(':', 1)[1].strip() for line in dump.splitlines()
               if line.strip()[:2].rstrip(':').isdigit() and '/' in line]
    assert trusted and not any('/usr/bin/security' in app for app in trusted), trusted
    assert all('Python' in app or 'python' in app or 'integra-engine' in app for app in trusted), trusted


def test_a_key_saved_in_an_earlier_launch_is_reported_saved(keychain, monkeypatch):
    """The reported bug: Settings asked for the key on every launch although it was saved."""
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    monkeypatch.delenv('PROBE_API_KEY'); monkeypatch.setattr(credentials, 'BOUND', {})     # a new process
    monkeypatch.setenv('INTEGRA_KEYCHAIN', keychain)           # the new process's keychain
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig())            # configured for another provider's key
    server.dispatch({'v': 2, 'id': 'q', 'op': 'credentials.status', 'names': ['PROBE_API_KEY']})
    assert json.loads(out.getvalue().splitlines()[-1])['result']['credentials']['PROBE_API_KEY'] is True
    assert SECRET not in out.getvalue()
    # Saved, and still unread: asking "is it saved?" must not read the secret (that is what
    # makes macOS show its access dialog), so the engine does not hold it yet.
    assert 'PROBE_API_KEY' not in os.environ
    credentials.delete('PROBE_API_KEY', keychain=keychain)


def test_presence_is_found_without_reading_the_secret(keychain, monkeypatch):
    credentials.store('PROBE_API_KEY', SECRET, URL, keychain=keychain)
    monkeypatch.delenv('PROBE_API_KEY')
    read = []
    monkeypatch.setattr(credentials, 'read', lambda *a, **k: read.append(a) or None)
    assert credentials.saved('PROBE_API_KEY', keychain=keychain) is True
    assert credentials.status(['PROBE_API_KEY'], keychain=keychain) == {'PROBE_API_KEY': True}
    assert read == [] and 'PROBE_API_KEY' not in os.environ
    credentials.delete('PROBE_API_KEY', keychain=keychain)
    assert credentials.saved('PROBE_API_KEY', keychain=keychain) is False
