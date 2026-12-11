"""Sandbox mode on Windows: an AppContainer with no capabilities (winproc.py has the mechanism).

The container sees the system read-only, the vault read-only, the session scratch read-write, and
nothing else of the user's — so credential stores, browser data and Integra's own settings need no
deny list. Inside the vault, the files macOS and Linux mask by name (`.env` files other than the
documented templates, SSH private keys) get an explicit deny for the container. No network.

Commands run in Windows PowerShell 5.1, which ships with Windows 10 and 11, from a script file in
scratch (`-File`), so no quoting rule can split the command. Not -EncodedCommand: that mode writes
errors and progress as CLIXML for a calling PowerShell, not as text. Output is UTF-8 and the exit
code is the command's own (a failing native program's code, else 1 when the last statement failed).
"""
from __future__ import annotations

import atexit
import os
import re
import sys
from pathlib import Path

from . import winproc

_isolation: bool | None = None
SECRET_FILE = re.compile(r'^(\.env(\..*)?|id_(rsa|dsa|ecdsa|ed25519)(_sk)?)$', re.I)
TEMPLATE = re.compile(r'^\.env\.(example|sample|template|dist)$', re.I)
_WALK_ENTRIES = 20000
_denied: dict[str, str] = {}      # secret file -> its saved ACL
_saved_dir = None


def powershell() -> str:
    system = os.environ.get('SystemRoot', r'C:\Windows')
    return os.path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')


def available() -> bool:
    return sys.platform == 'win32' and os.path.isfile(powershell())


def wrap(command: str, scratch=None) -> str:
    """The script actually run: UTF-8 output, no progress records, the command's exit status kept,
    starting in scratch (inside the container PowerShell would otherwise start at C:\\)."""
    # Set-Location re-cases the path by listing every parent folder, which the container may not;
    # a drive rooted at scratch needs only scratch itself. .NET's own directory is set either way.
    quoted = "'" + str(scratch).replace("'", "''") + "'" if scratch else ''
    here = (f'[Environment]::CurrentDirectory = {quoted}\n'
            f'try {{ Set-Location -LiteralPath {quoted} -ErrorAction Stop }} catch {{ '
            f'$null = New-PSDrive -Name Scratch -PSProvider FileSystem -Root {quoted} -ErrorAction SilentlyContinue; '
            f'Set-Location Scratch:\\ -ErrorAction SilentlyContinue }}\n') if scratch else ''
    return ('$ProgressPreference="SilentlyContinue";try{[Console]::OutputEncoding=[Text.Encoding]::UTF8}catch{};'
            '$OutputEncoding=[Text.Encoding]::UTF8\n'
            # The built-in modules by path: inside the container, autoloading them from PSModulePath fails.
            'foreach($__m in "Microsoft.PowerShell.Management","Microsoft.PowerShell.Utility"){'
            'Import-Module ("$PSHOME\\Modules\\" + $__m)}\n'
            + here +                     # Set-Location is one of those modules' cmdlets
            f'{command}\n'
            '$__ok=$?;$__code=$LASTEXITCODE;if(-not $__ok){if($__code){exit $__code}else{exit 1}};exit 0\n')


def argv(command: str, scratch) -> list[str]:
    """PowerShell running `command` from a fresh script in scratch (UTF-8 with BOM, which 5.1 needs)."""
    folder = Path(scratch) / '.tmp'
    folder.mkdir(exist_ok=True)
    script = folder / f'command-{os.urandom(6).hex()}.ps1'
    script.write_text(wrap(command, Path(scratch).resolve()), encoding='utf-8-sig')
    return [powershell(), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', str(script)]


def secret_files(root: Path) -> list[str]:
    found, visited = [], 0
    for folder, dirs, files in os.walk(root, followlinks=False):
        for name in files:
            if SECRET_FILE.match(name) and not TEMPLATE.match(name): found.append(os.path.join(folder, name))
        visited += len(dirs) + len(files)
        if visited > _WALK_ENTRIES:
            raise ValueError('The vault is too large to inspect for secret files; select full access to run commands')
    return found


def network_isolated(scratch) -> bool:
    """Whether the container really has no network here. Windows enforces AppContainer network
    isolation through Windows Firewall's filters, so with the firewall off (or replaced) a container
    can still connect. Probed once per engine: a contained PowerShell tries the engine's own loopback
    listener, and only a refused connection counts as isolated."""
    global _isolation
    if _isolation is not None: return _isolation
    import socket, threading
    listener = socket.socket(); listener.bind(('127.0.0.1', 0)); listener.listen(1); listener.settimeout(20)
    port, reached = listener.getsockname()[1], threading.Event()
    def accept():
        try: listener.accept()[0].close(); reached.set()
        except OSError: pass
    threading.Thread(target=accept, daemon=True).start()
    try:
        # Only a socket error counts as refused: any other failure (no cmdlets, no .NET) is not evidence.
        probe = argv(f"try {{ [Net.Sockets.TcpClient]::new().Connect('127.0.0.1', {port}); 'reached' }} "
                     "catch [Net.Sockets.SocketException] { 'refused' } catch { 'probe failed: ' + $_ }", scratch)
        temp = str(Path(scratch).resolve() / '.tmp')
        env = {k: v for k, v in os.environ.items() if k.upper() in ('SYSTEMROOT', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC')}
        env.update(TEMP=temp, TMP=temp, APPDATA=temp, LOCALAPPDATA=temp)
        proc, job = winproc.spawn_contained(probe, cwd=str(scratch), env=env)
        out = []
        reader = threading.Thread(target=lambda: out.append(proc.stdout.read()), daemon=True)
        reader.start(); reader.join(60)          # a probe that never answers counts as not isolated
        job.kill(); job.close(); proc.stdout.close(); Path(probe[-1]).unlink(missing_ok=True)
        _isolation = bool(out) and b'refused' in out[0] and not reached.wait(1)
    finally:
        listener.close()
    return _isolation


def prepare(scratch, vault=None):
    """Grant the container what sandbox mode allows. Raises (fail closed) if any step fails."""
    if not available():
        raise RuntimeError('Sandbox unavailable: Windows PowerShell was not found; select full access explicitly to run commands')
    try:
        if not _denied and not winproc._granted: atexit.register(release)
        winproc.container_sid()
        winproc.grant(scratch, 'M')
        if vault:
            winproc.grant(vault, 'RX')
            for path in secret_files(Path(vault).resolve()):
                if path not in _denied: hide(path)
        if not network_isolated(scratch):
            raise OSError('Windows is not enforcing network isolation for sandboxed commands (is Windows Firewall off?)')
    except (OSError, ValueError) as error:
        raise RuntimeError(f'Sandbox unavailable: {error}; select full access explicitly to run commands') from error


def hide(path: str):
    """Keep the container out of one secret file inside the granted vault. A deny entry is not
    enough — the container read through one in testing — so the file's own ACL is saved, its
    inherited entries are copied in place (inheritance off) and the container's are removed;
    `release` puts the saved ACL back exactly."""
    saved = Path(_acl_dir()) / f'{len(_denied):05d}.acl'
    winproc._icacls(path, '/save', str(saved), '/Q')
    _denied[path] = str(saved)
    winproc._icacls(path, '/inheritance:d', '/Q')
    winproc._icacls(path, '/remove:g', f'*{winproc.container_sid()}', '/Q')


def _acl_dir() -> str:
    import tempfile
    global _saved_dir
    if not _saved_dir: _saved_dir = tempfile.mkdtemp(prefix='integra-acl-')
    return _saved_dir


def release():
    """Restore every secret file's saved ACL and remove every grant this engine added (at exit)."""
    for path, saved in list(_denied.items()):
        try: winproc._icacls(os.path.dirname(path), '/restore', saved, '/Q')
        except Exception: pass
        _denied.pop(path, None)
    winproc.revoke_all()
