"""Native Windows shell and isolation (AppContainer + Job Objects). Run on Windows only — in CI on
windows-latest. Each sandbox check has a full-access control so a refusal means the policy, not a
broken command."""
import socket
import sys
import threading
import time

import pytest

pytestmark = pytest.mark.skipif(sys.platform != 'win32', reason='Windows isolation')

from integra_runtime.execution import shell  # noqa: E402


def run(command, scratch, *, full=False, vault=None, timeout=60):
    return shell(command, scratch=str(scratch), full_access=full, cancel=threading.Event(), timeout=timeout, vault=vault)


@pytest.fixture
def places(tmp_path):
    scratch, vault, outside = tmp_path / 'scratch', tmp_path / 'vault', tmp_path / 'outside'
    for p in (scratch, vault, outside): p.mkdir()
    (vault / 'Note.md').write_text('hello from the vault', encoding='utf-8')
    (vault / '.env').write_text('SECRET=1', encoding='utf-8')
    (vault / '.env.example').write_text('SECRET=', encoding='utf-8')
    (outside / 'private.txt').write_text('private', encoding='utf-8')
    return scratch, vault, outside


def test_full_access_output_and_exit_codes(places):
    scratch, *_ = places
    out = run('Write-Output "héllo"', scratch, full=True)
    assert out['exit_code'] == 0 and out['text'].strip() == 'héllo'
    assert run('exit 3', scratch, full=True)['exit_code'] == 3
    assert run('cmd /c exit 5', scratch, full=True)['exit_code'] == 5
    assert run('Get-Item C:\\does-not-exist-integra', scratch, full=True)['exit_code'] == 1


def test_sandbox_runs_and_writes_only_scratch(places):
    scratch, vault, outside = places
    out = run('Set-Content -Path inside.txt -Value ok; Get-Content inside.txt', scratch, vault=vault)
    assert out['exit_code'] == 0, out
    assert out['text'].strip() == 'ok'
    target = outside / 'escape.txt'
    out = run(f'Set-Content -Path "{target}" -Value bad', scratch, vault=vault)
    assert out['exit_code'] != 0 and not target.exists()
    out = run(f'Set-Content -Path "{vault / "new.md"}" -Value bad', scratch, vault=vault)
    assert out['exit_code'] != 0 and not (vault / 'new.md').exists()
    assert run(f'Set-Content -Path "{target}" -Value fine', scratch, full=True)['exit_code'] == 0


def test_sandbox_reads_vault_but_not_profile_or_secrets(places):
    scratch, vault, outside = places
    out = run('Get-Content (Join-Path $env:INTEGRA_VAULT Note.md)', scratch, vault=vault)
    assert out['exit_code'] == 0 and 'hello from the vault' in out['text'], out
    assert run(f'Get-Content "{outside / "private.txt"}"', scratch, vault=vault)['exit_code'] != 0
    env_read = run(f'Get-Content "{vault / ".env"}"', scratch, vault=vault)
    import subprocess
    acl = subprocess.run(['icacls', str(vault / '.env')], capture_output=True, text=True).stdout
    assert env_read['exit_code'] != 0, f"{env_read['text'][-300:]}\nACL:\n{acl}"
    assert run(f'Get-Content "{vault / ".env.example"}"', scratch, vault=vault)['exit_code'] == 0
    assert 'private' in run(f'Get-Content "{outside / "private.txt"}"', scratch, full=True)['text']


def test_sandbox_has_no_network(places):
    scratch, vault, _ = places
    server = socket.socket(); server.bind(('127.0.0.1', 0)); server.listen(4)
    port = server.getsockname()[1]
    threading.Thread(target=lambda: [server.accept() for _ in range(2)], daemon=True).start()
    probe = f"$ErrorActionPreference = 'Stop'; (New-Object Net.Sockets.TcpClient).Connect('127.0.0.1', {port}); 'NET-REACHED'"
    try:
        assert 'NET-REACHED' in run(probe, scratch, full=True)['text']
        out = run(probe, scratch, vault=vault)
        assert out['exit_code'] != 0 and 'NET-REACHED' not in out['text'], out
    finally:
        server.close()


def test_timeout_ends_descendants(places, tmp_path):
    scratch, *_ = places
    marker = tmp_path / 'late.txt'
    child = f"Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','Start-Sleep 4; Set-Content -Path \"{marker}\" -Value late'; Start-Sleep 30"
    started = time.monotonic()
    out = run(child, scratch, full=True, timeout=2)
    assert out['error'] == 'Command timed out' and time.monotonic() - started < 20
    time.sleep(6)
    assert not marker.exists()


def test_memory_probe_and_data_root(monkeypatch, tmp_path):
    from integra_runtime import local_server, platform_paths, winproc
    load, available, total = winproc.memory_status()
    assert 0 <= load <= 100 and 0 < available <= total
    level, free = local_server.memory()
    assert level in (1, 4) and 0 <= free <= 100
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path))
    assert platform_paths.data_root() == tmp_path / 'Integra'
