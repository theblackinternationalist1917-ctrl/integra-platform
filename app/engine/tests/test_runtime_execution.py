"""Execution boundary tests; sandbox checks exercise the real macOS Seatbelt sandbox."""
import os
import json
from pathlib import Path
import shlex
import socket
import threading
import time

import pytest

from integra_runtime.execution import Cancelled, _connect_public, check_url, fetch_url, shell


def run(command, tmp_path, **kwargs):
    return shell(command, scratch=tmp_path, full_access=True, cancel=threading.Event(), **kwargs)


def test_shell_limits_and_credentials(tmp_path, monkeypatch):
    monkeypatch.setenv('UNUSUAL_PROVIDER_SECRET', 'must-not-leak')
    assert run('printf "$UNUSUAL_PROVIDER_SECRET"', tmp_path)['text'] == ''
    assert run('printf 1234', tmp_path, limit=4)['truncated'] is False
    result = run('printf 12345', tmp_path, limit=4)
    assert result['text'] == '1234' and result['truncated']
    result = run('sleep 10', tmp_path, timeout=.1)
    assert result['error'] == 'Command timed out'


def test_cancel_terminates_descendants(tmp_path):
    cancel = threading.Event()
    timer = threading.Timer(.15, cancel.set)
    timer.start()
    try:
        with pytest.raises(Cancelled):
            shell('(sleep .5; touch survived) & wait', scratch=tmp_path, full_access=True, cancel=cancel)
    finally:
        timer.cancel()
    time.sleep(.6)
    assert not (tmp_path / 'survived').exists()


def test_cancelled_command_never_starts(tmp_path):
    cancel = threading.Event(); cancel.set()
    with pytest.raises(Cancelled):
        shell('touch started', scratch=tmp_path, full_access=True, cancel=cancel)
    assert not (tmp_path / 'started').exists()


@pytest.mark.parametrize('url', ['file:///etc/passwd', 'http://user:pass@example.com', 'http://127.0.0.1', 'http://[::1]', 'http://[::ffff:127.0.0.1]'])
def test_local_urls_rejected(url):
    with pytest.raises(ValueError):
        check_url(url)


def test_mixed_public_private_dns_rejected(monkeypatch):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *a, **k: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 80)),
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('127.0.0.1', 80))])
    with pytest.raises(ValueError):
        check_url('http://example.com')


def test_numeric_address_connection_does_not_reresolve(monkeypatch):
    import urllib.parse
    calls = []
    class Sock:
        def settimeout(self, value): pass
        def connect(self, value): calls.append(value)
    monkeypatch.setattr(socket, 'socket', lambda *a: Sock())
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *a, **k: pytest.fail('unexpected DNS lookup'))
    _connect_public(urllib.parse.urlsplit('http://example.com'),
                    (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 80)), 1)
    assert calls == [('8.8.8.8', 80)]


@pytest.fixture
def sandboxed(tmp_path, monkeypatch):
    """A real Seatbelt shell over a scratch dir, a vault beside it, and a home with secrets."""
    if os.uname().sysname != 'Darwin':
        pytest.skip('The sandbox is macOS Seatbelt')
    home = tmp_path / 'home'; (home / '.ssh').mkdir(parents=True)
    (home / '.ssh' / 'id_ed25519').write_text('PRIVATE KEY')
    monkeypatch.setenv('HOME', str(home))
    scratch = tmp_path / 'scratch'; scratch.mkdir()
    vault = tmp_path / 'vault'; vault.mkdir()
    (vault / 'note').write_text('original')
    (scratch / 'escape').symlink_to(vault, target_is_directory=True)
    def sandbox(command):
        return shell(command, scratch=scratch, full_access=False, cancel=threading.Event())
    return sandbox, scratch, vault, home


def test_sandbox_runs_ordinary_work_inside_scratch(sandboxed):
    sandbox, scratch, _, _ = sandboxed
    assert sandbox('printf ok > allowed')['exit_code'] == 0
    assert (scratch / 'allowed').read_text() == 'ok'
    assert sandbox('python3 -c "import tempfile; tempfile.mkstemp()"')['exit_code'] == 0
    result = sandbox('head -1 /etc/hosts && git --version && echo x | sed s/x/y/')
    assert result['exit_code'] == 0 and result['text'].strip().endswith('y')


def test_sandbox_refuses_writes_outside_scratch(sandboxed, tmp_path):
    sandbox, _, vault, home = sandboxed
    assert sandbox(f'printf bad > {shlex.quote(str(vault / "note"))}')['exit_code'] != 0
    assert sandbox('printf bad > escape/note')['exit_code'] != 0          # symlink out of scratch
    assert (vault / 'note').read_text() == 'original'
    probe = Path('/private/tmp') / f'integra-sandbox-{os.getpid()}'
    assert sandbox(f'touch {probe}')['exit_code'] != 0 and not probe.exists()
    assert sandbox(f'touch {shlex.quote(str(home / "x"))}')['exit_code'] != 0 and not (home / 'x').exists()


def test_sandbox_refuses_credential_stores(sandboxed):
    sandbox, _, _, _ = sandboxed
    result = sandbox('cat ~/.ssh/id_ed25519')
    assert result['exit_code'] != 0 and 'PRIVATE KEY' not in result['text']


@pytest.mark.parametrize('relative', ['.ssh', '.netrc'])
def test_sandbox_refuses_relocated_credentials(sandboxed, tmp_path, relative):
    sandbox, _, _, home = sandboxed
    target = tmp_path / 'relocated-secret'
    if relative == '.ssh':
        (home / '.ssh' / 'id_ed25519').unlink()
        (home / '.ssh').rmdir()
        target.mkdir()
        secret = target / 'key'
    else:
        secret = target
    secret.write_text('SYNTHETIC RELOCATED SECRET')
    (home / relative).symlink_to(target, target_is_directory=target.is_dir())
    for path in (secret, home / relative / 'key' if target.is_dir() else home / relative):
        result = sandbox('cat ' + shlex.quote(str(path)))
        assert result['exit_code'] != 0
        assert 'SYNTHETIC RELOCATED SECRET' not in result['text']


def test_sandbox_refuses_a_stow_managed_key_by_its_real_path(sandboxed):
    """GNU Stow's layout: a real ~/.ssh whose files are symlinks into a dotfiles repository."""
    sandbox, _, _, home = sandboxed
    dotfiles = home / 'dotfiles' / 'ssh'; dotfiles.mkdir(parents=True)
    (dotfiles / 'id_stowed').write_text('STOWED PRIVATE KEY')
    (home / '.ssh' / 'id_stowed').symlink_to(dotfiles / 'id_stowed')
    for path in (home / '.ssh' / 'id_stowed', dotfiles / 'id_stowed'):
        result = sandbox('cat ' + shlex.quote(str(path)))
        assert result['exit_code'] != 0 and 'STOWED' not in result['text']


def test_sandbox_refuses_env_files_anywhere_but_not_their_templates(sandboxed, tmp_path):
    sandbox, _, _, _ = sandboxed
    project = tmp_path / 'project'; project.mkdir()
    for name in ('.env', '.env.local', '.env.production'):
        (project / name).write_text('API_KEY=PROJECT SECRET')
    (project / '.env.example').write_text('API_KEY=your-key-here')
    for name in ('.env', '.env.local', '.env.production'):
        result = sandbox('cat ' + shlex.quote(str(project / name)))
        assert result['exit_code'] != 0 and 'PROJECT SECRET' not in result['text']
    assert sandbox('cat ' + shlex.quote(str(project / '.env.example')))['text'].strip() == 'API_KEY=your-key-here'


def test_a_store_linking_to_a_shared_directory_does_not_blind_the_sandbox(sandboxed, tmp_path):
    """Docker links ~/.docker/cli-plugins/* into its app bundle; that bundle must stay readable."""
    sandbox, _, _, home = sandboxed
    shared = tmp_path / 'Applications' / 'Tool.app'; shared.mkdir(parents=True)
    (shared / 'readme').write_text('ordinary file')
    (home / '.docker').mkdir(); (home / '.docker' / 'plugin').symlink_to(shared, target_is_directory=True)
    assert sandbox('cat ' + shlex.quote(str(shared / 'readme')))['text'].strip() == 'ordinary file'


def test_sandbox_refuses_network(sandboxed):
    sandbox, _, _, _ = sandboxed
    # A reachable local listener makes denial independent of internet availability.
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0)); listener.listen(4)
        port = listener.getsockname()[1]
        with socket.create_connection(('127.0.0.1', port), timeout=1):
            pass
        assert sandbox(f'/usr/bin/nc -z -w 1 127.0.0.1 {port}')['exit_code'] != 0


def test_sandbox_refuses_the_service_escapes(sandboxed):
    """Closed by default: no route to a process that runs outside the sandbox."""
    sandbox, _, _, _ = sandboxed
    # LaunchServices: `open` cannot even resolve an app. Finder is always running and `-g` keeps it
    # in the background, so a regression here is caught without anything appearing on screen.
    assert sandbox('/usr/bin/open -g -a Finder')['exit_code'] != 0
    # Apple Events: a query that needs another process's answer (the app's own name can be
    # resolved locally, so it proves nothing).
    events = sandbox('osascript -e ' + shlex.quote('tell application "System Events" to get name of every process'))
    assert events['exit_code'] != 0 and '-10827' in events['text']
    probe = Path('/private/tmp') / f'integra-nested-{os.getpid()}'
    assert sandbox(f"sandbox-exec -p '(version 1)(allow default)' touch {probe}")['exit_code'] != 0
    assert not probe.exists()


def test_fetch_redirect_checks_destination(monkeypatch):
    from integra_runtime import execution
    import urllib.parse
    checked = []
    def resolve(url):
        checked.append(url)
        if len(checked) > 1:
            raise ValueError('Private destination')
        return urllib.parse.urlsplit(url), None
    class Response:
        status = 302
        def getheader(self, name): return 'http://127.0.0.1/admin'
    class Connection:
        sock = None
        def __init__(self, *a, **k): pass
        def request(self, *a, **k): pass
        def getresponse(self): return Response()
        def close(self): pass
    monkeypatch.setattr(execution, '_public_address', resolve)
    monkeypatch.setattr(execution, '_connect_public', lambda *a: None)
    monkeypatch.setattr(execution.http.client, 'HTTPConnection', Connection)
    with pytest.raises(ValueError, match='Private destination'):
        fetch_url('http://example.com')
    assert checked == ['http://example.com', 'http://127.0.0.1/admin']


def test_fetch_cancelled_before_network(monkeypatch):
    from integra_runtime import execution
    cancel = threading.Event(); cancel.set()
    monkeypatch.setattr(execution, '_public_address', lambda *a: pytest.fail('network lookup'))
    with pytest.raises(Cancelled):
        fetch_url('http://example.com', cancel=cancel)


def test_sandboxed_commands_find_the_vault_and_can_read_it_but_not_change_it(tmp_path):
    """Commands start in scratch (so `rm *` there costs nothing) and reach the notes by $INTEGRA_VAULT."""
    vault, scratch = tmp_path / 'My Vault', tmp_path / 'scratch'
    (vault / 'Sub folder').mkdir(parents=True); scratch.mkdir()
    (vault / 'Sub folder' / 'a note.md').write_text('one two three\n')
    result = shell('wc -w "$INTEGRA_VAULT/Sub folder/a note.md"; touch "$INTEGRA_VAULT/new.md"; pwd',
                   scratch=scratch, full_access=False, cancel=threading.Event(), vault=vault)
    assert '3 ' in result['text'] and str(scratch.resolve()) in result['text']
    assert not (vault / 'new.md').exists()

@pytest.mark.parametrize('layout', ['default', 'custom', 'relocated-root', 'relocated-file'])
def test_real_sandbox_denies_gui_private_secrets_without_breaking_scratch(sandboxed, tmp_path, monkeypatch, layout):
    sandbox, scratch, _, home = sandboxed
    private = home / 'Library/Application Support/Integra' if layout == 'default' else tmp_path / 'custom-app'
    private.mkdir(parents=True)
    marker = 'FAKE_GUI_PRIVATE_SECRET_ONLY'
    real = private
    if layout == 'relocated-root':
        private.rmdir(); real = tmp_path / 'relocated-app'; real.mkdir()
        private.symlink_to(real, target_is_directory=True)
    secret = real / 'credentials.json'
    if layout == 'relocated-file':
        secret = tmp_path / 'private-key-target.json'
        (private / 'credentials.json').symlink_to(secret)
    secret.write_text(marker)
    # A .env template filename must never undo exclusion of the entire private store.
    template = real / '.env.example'; template.write_text(marker)
    monkeypatch.setenv('INTEGRA_PRIVATE_PATHS', json.dumps([str(private)]))
    for location in {secret, private / 'credentials.json', template}:
        result = sandbox('cat ' + shlex.quote(str(location)))
        assert result['exit_code'] != 0 and marker not in result['text']
    result = sandbox('printf ordinary > normal.txt; cat normal.txt')
    assert result['exit_code'] == 0 and result['text'] == 'ordinary'


@pytest.mark.parametrize('manifest', ['null', '{}', '["relative"]', '[7]', '{'])
def test_invalid_gui_private_path_manifest_cannot_start_a_command(sandboxed, monkeypatch, manifest):
    sandbox, scratch, _, _ = sandboxed
    monkeypatch.setenv('INTEGRA_PRIVATE_PATHS', manifest)
    with pytest.raises(ValueError): sandbox('touch escaped-check')
    assert not (scratch / 'escaped-check').exists()
