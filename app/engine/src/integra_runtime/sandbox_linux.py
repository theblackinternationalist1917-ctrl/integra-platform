"""Bubblewrap policy: broad reads, scratch writes, private stores hidden, no host IPC.

Linux masks are location-based. Unlike Seatbelt they do not filter filenames globally.
The seccomp policy also refuses Unix sockets, preventing services outside /run from acting
on the command's behalf. A policy or setup error never falls back to an unrestricted shell.
"""
from __future__ import annotations
import ctypes
import errno
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from contextlib import contextmanager

BWRAP = '/usr/bin/bwrap'
SECRET_NAME = re.compile(r'^(?:\.env(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?)$')
TEMPLATES = {'.env.example', '.env.sample', '.env.template', '.env.dist'}
PRIVATE_KEY = re.compile(rb'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d+:')
DENIED_CALLS = ('socket', 'socketpair', 'mount', 'umount2', 'pivot_root', 'unshare', 'setns',
                'ptrace', 'process_vm_readv', 'process_vm_writev', 'pidfd_getfd', 'bpf',
                'keyctl', 'add_key', 'request_key', 'io_uring_setup', 'open_by_handle_at')


def seccomp_library():
    # The frozen engine carries this library; source runs use the distribution's copy.
    bundled = Path(getattr(sys, '_MEIPASS', '')) / 'libseccomp.so.2'
    lib = ctypes.CDLL(str(bundled) if bundled.is_file() else 'libseccomp.so.2')
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_export_bpf.argtypes = [ctypes.c_void_p, ctypes.c_int]
    return lib


def available():
    if not os.access(BWRAP, os.X_OK): return False
    try: seccomp_library()
    except OSError: return False
    return True


def export_filter(fd):
    lib = seccomp_library()
    ctx = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW; libseccomp rejects foreign syscall ABIs.
    if not ctx: raise RuntimeError('Cannot allocate the Linux shell policy')
    try:
        for name in DENIED_CALLS:
            number = lib.seccomp_syscall_resolve_name(name.encode())
            if number < 0: raise RuntimeError('Unknown Linux policy syscall: ' + name)
            if lib.seccomp_rule_add(ctx, 0x00050000 | errno.EPERM, number, 0) != 0:
                raise RuntimeError('Cannot install the Linux shell policy')
        if lib.seccomp_export_bpf(ctx, fd) != 0: raise RuntimeError('Cannot export the Linux shell policy')
        os.lseek(fd, 0, os.SEEK_SET)
    finally: lib.seccomp_release(ctx)


def named_secrets(root):
    """Inspect only the active vault and scratch. Do not follow links into other trees."""
    seen = 0
    for folder, dirs, files in os.walk(root, followlinks=False, onerror=lambda error: (_ for _ in ()).throw(error)):
        if len(Path(folder).relative_to(root).parts) > 64:
            raise ValueError('Workspace is too deep to inspect the shell policy safely')
        seen += len(dirs) + len(files)
        if seen > 100000: raise ValueError('Workspace is too large to inspect the shell policy safely')
        for name in (*dirs, *files):
            file = Path(folder) / name
            private = bool(SECRET_NAME.fullmatch(name) and name not in TEMPLATES)
            if name in files and not private and stat.S_ISREG(file.stat().st_mode):
                with file.open('rb') as source: private = bool(PRIVATE_KEY.search(source.read(512)))
                private |= file.suffix.lower() in {'.key', '.p12', '.pfx', '.jks', '.keystore'}
            if private:
                yield file
                yield file.resolve()


def locations(home, scratch, vault):
    from .sandbox import secret_locations
    result = [Path(p) for p in secret_locations(home, strict_private_links=False)]
    stores = list(result)
    for variable, default, names in (
        ('XDG_CONFIG_HOME', home / '.config', ('Integra', 'integra-gui', 'integra', 'gcloud', 'gh', 'credentials')),
        ('XDG_DATA_HOME', home / '.local/share', ('keyrings', 'kwalletd', 'kwalletd5', 'kwalletd6')),
    ):
        named = os.environ.get(variable, '')
        base = Path(named) if named and Path(named).is_absolute() else default
        stores.extend(base / name for name in names)
    for store in stores:
        result.extend((store, store.resolve()))
        if not store.is_dir(): continue
        root = store.resolve(); seen = 0
        for folder, dirs, files in os.walk(root, followlinks=False, onerror=lambda error: (_ for _ in ()).throw(error)):
            if len(Path(folder).relative_to(root).parts) > 32:
                raise ValueError('Credential store is too deep to inspect safely')
            seen += len(dirs) + len(files)
            if seen > 10000: raise ValueError('Credential store is too large to inspect safely')
            for child in (*dirs, *files):
                link = Path(folder) / child
                # Chromium's profile includes deliberately dangling SingletonCookie/Socket
                # links. Resolve their paths without requiring a nonexistent target; existing
                # credential targets are still masked, and cycles or permission errors refuse.
                if link.is_symlink(): result.append(link.resolve())
    for root in (scratch, Path(vault).resolve(strict=True) if vault else None):
        if root: result.extend(named_secrets(root))
    return sorted(set(result), key=lambda p: (len(p.parts), str(p)))


def argv(scratch, command, *, vault=None, home=None, filter_fd):
    root = Path(scratch).resolve(strict=True)
    private = locations(Path(home or Path.home()).resolve(), root, vault)
    args = [BWRAP, '--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
            '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev',
            '--tmpfs', '/run', '--remount-ro', '/run', '--tmpfs', '/sys', '--remount-ro', '/sys',
            '--bind', str(root), str(root)]
    hidden = []
    for file in private:
        if file == root or file in root.parents:
            raise ValueError('Shell scratch overlaps a protected application or credential store')
        if not file.exists() or any(parent == file or parent in file.parents for parent in hidden): continue
        if file.is_dir(): args.extend(('--tmpfs', str(file), '--remount-ro', str(file)))
        else: args.extend(('--ro-bind', '/dev/null', str(file)))
        hidden.append(file)
    return [*args, '--chdir', str(root), '--seccomp', str(filter_fd), '--', '/bin/sh', '-c', command]


@contextmanager
def launch(scratch, command, *, vault=None):
    if not available():
        raise RuntimeError('Linux shell isolation is unavailable. Install bubblewrap and libseccomp2; '
                           'sandboxed commands also require working user namespaces.')
    with tempfile.TemporaryFile() as policy:
        export_filter(policy.fileno())
        yield argv(scratch, command, vault=vault, filter_fd=policy.fileno()), (policy.fileno(),)
