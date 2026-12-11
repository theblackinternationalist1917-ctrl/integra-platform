"""Linux policies are location-based; native checks exercise Bubblewrap, never a mock shell."""
import json
import os
from pathlib import Path
import shlex
import sys
import threading
import time

import pytest
from integra_runtime import sandbox_linux, local_server, platform_paths, sandbox
from integra_runtime.execution import shell, Cancelled


def test_xdg_caches_and_memory_are_native(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'linux')
    monkeypatch.setenv('XDG_DATA_HOME', str(tmp_path))
    assert platform_paths.data_root() == tmp_path / 'integra'
    probe = tmp_path / 'meminfo'
    probe.write_text('MemTotal: 8192 kB\nMemAvailable: 4096 kB\nHugePages_Total: 0\n')
    assert local_server.linux_memory(probe) == (8192 * 1024, 4096 * 1024)
    for text in ('MemTotal: 0 kB\nMemAvailable: 0 kB', 'MemTotal: 8 kB', 'MemTotal: 8 kB\nMemAvailable: 9 kB'):
        probe.write_text(text)
        with pytest.raises(local_server.LocalModelError): local_server.linux_memory(probe)


def test_linux_masks_resolved_secrets_but_keeps_broad_reads(tmp_path, monkeypatch):
    home = tmp_path / 'home'; home.mkdir()
    scratch = tmp_path / 'scratch'; scratch.mkdir()
    vault = tmp_path / 'vault'; vault.mkdir()
    config = tmp_path / 'xdg'; (config / 'gh').mkdir(parents=True)
    target = tmp_path / 'token'; target.write_text('secret')
    (config / 'gh/token').symlink_to(target)
    private = tmp_path / 'profile'; private.mkdir()
    (private / 'keys').symlink_to(target)
    (private / 'SingletonCookie').symlink_to('chromium-cookie-token')
    (private / 'SingletonSocket').symlink_to(tmp_path / 'absent/socket')
    env = vault / '.env.local'; env.write_text('secret')
    key = vault / 'custom-name.pem'; key.write_text('-----BEGIN RSA PRIVATE KEY-----\nsecret')
    pgp = scratch / 'signing.asc'; pgp.write_text('-----BEGIN PGP PRIVATE KEY BLOCK-----\nsecret')
    binary_key = vault / 'service.key'; binary_key.write_bytes(b'\x00\x01secret')
    template = vault / '.env.example'; template.write_text('sample')
    monkeypatch.setenv('INTEGRA_PRIVATE_PATHS', json.dumps([str(private)]))
    monkeypatch.setenv('XDG_CONFIG_HOME', str(config))
    args = sandbox_linux.argv(scratch, 'pwd', vault=vault, home=home, filter_fd=7)
    assert '--ro-bind' in args and args[args.index('--ro-bind') + 1:args.index('--ro-bind') + 3] == ['/', '/']
    assert str(target) in args and str(env) in args and str(private) in args and str(key) in args
    assert str(pgp) in args and str(binary_key) in args
    assert str(template) not in args and '--new-session' in args and '--unshare-all' in args
    assert {'socket', 'socketpair', 'io_uring_setup', 'setns'}.issubset(sandbox_linux.DENIED_CALLS)


def test_missing_bubblewrap_and_direct_argv_fail_closed(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'linux')
    monkeypatch.setattr(sandbox_linux, 'BWRAP', str(tmp_path / 'missing'))
    with pytest.raises(RuntimeError, match='bubblewrap'):
        shell('touch unrestricted', scratch=tmp_path, full_access=False, cancel=threading.Event())
    assert not (tmp_path / 'unrestricted').exists()
    with pytest.raises(RuntimeError, match='descriptor'): sandbox.sandbox_argv(tmp_path, 'true')


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    if sys.platform != 'linux': pytest.skip('native Linux isolation')
    assert sandbox_linux.available(), 'Linux acceptance requires Bubblewrap and libseccomp'
    home = tmp_path / 'home'; home.mkdir()
    vault = tmp_path / 'vault'; vault.mkdir()
    scratch = tmp_path / 'scratch'; scratch.mkdir()
    monkeypatch.setenv('HOME', str(home))
    monkeypatch.setenv('XDG_CONFIG_HOME', str(home / '.config'))
    monkeypatch.setenv('XDG_DATA_HOME', str(home / '.local/share'))
    def execute(command, **kwargs):
        return shell(command, scratch=scratch, vault=vault, full_access=False, cancel=kwargs.pop('cancel', threading.Event()), **kwargs)
    assert execute('true')['exit_code'] == 0, 'Bubblewrap cannot create its namespaces'
    return execute, home, vault, scratch


def test_linux_real_broad_reads_writes_and_credentials(isolated, tmp_path, monkeypatch):
    execute, home, vault, scratch = isolated
    outside = tmp_path / 'readable'; outside.write_text('BROAD READ')
    assert execute(f'cat {shlex.quote(str(outside))}')['text'] == 'BROAD READ'
    assert execute('git --version; head -1 /etc/hosts; printf ok > allowed')['exit_code'] == 0
    assert (scratch / 'allowed').read_text() == 'ok'
    (scratch / 'escape').symlink_to(vault)
    for target in (outside, vault / 'note', scratch / 'escape/note'):
        assert execute('echo bad > ' + shlex.quote(str(target)))['exit_code'] != 0
    assert outside.read_text() == 'BROAD READ'
    (home / '.ssh').mkdir(); (home / '.ssh/key').symlink_to(outside)
    (vault / '.env').write_text('CREDENTIAL'); (scratch / 'id_ed25519').write_text('CREDENTIAL')
    profile = tmp_path / 'user-data'; profile.mkdir(); (profile / 'keys').write_text('CREDENTIAL')
    monkeypatch.setenv('INTEGRA_PRIVATE_PATHS', json.dumps([str(profile)]))
    for target in (outside, vault / '.env', scratch / 'id_ed25519', profile / 'keys'):
        result = execute('cat ' + shlex.quote(str(target)))
        assert 'CREDENTIAL' not in result['text'] and 'BROAD READ' not in result['text']


def test_linux_real_sockets_network_cancellation_and_timeout(isolated):
    execute, _, _, scratch = isolated
    for family in ('AF_INET', 'AF_INET6', 'AF_UNIX'):
        result = execute(f'python3 -c "import socket; socket.socket(socket.{family},socket.SOCK_STREAM)"')
        assert result['exit_code'] != 0 and 'Operation not permitted' in result['text']
    cancel = threading.Event(); timer = threading.Timer(.25, cancel.set); timer.start()
    try:
        with pytest.raises(Cancelled): execute('(sleep 1; touch survived) & wait', cancel=cancel)
    finally: timer.cancel()
    assert execute('(sleep 1; touch timedout) & wait', timeout=.2)['error'] == 'Command timed out'
    time.sleep(1.1)
    assert not (scratch / 'survived').exists() and not (scratch / 'timedout').exists()
