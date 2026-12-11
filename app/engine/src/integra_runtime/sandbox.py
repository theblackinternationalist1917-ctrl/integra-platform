"""macOS Seatbelt sandbox for general-agent shell commands, owned by Integra.

The policy is the one the runtime has always promised for sandbox mode: read anywhere except
known secret stores, write only inside the session scratch directory, no network. It is
enforced by the kernel through `/usr/bin/sandbox-exec`, which ships with macOS, so the engine
needs nothing else installed.

**Closed by default.** An allow-by-default profile that merely denied writes would still let a
command ask a system service to act for it — `open -a Terminal` launches an app *outside* the
sandbox. So everything is denied, and only what an ordinary process needs to start and run is
allowed back. The base allowances are adapted from OpenAI Codex's Seatbelt policy (Apache-2.0),
itself derived from Chromium's; see THIRD_PARTY_NOTICES.md.

Paths reach the profile only as `-D` parameters, never by string splicing, so a scratch path
containing quotes or parentheses cannot add rules. Seatbelt matches resolved paths, so the
scratch path is resolved first; a symlink out of scratch resolves outside it and is refused.

`sandbox-exec` is marked deprecated by Apple and still ships; Codex and Chromium depend on the
same mechanism. If a future macOS removes it, sandbox mode fails closed with a setup error.
"""
from __future__ import annotations

import os
import json
import sys
from contextlib import contextmanager
from pathlib import Path

SANDBOX_EXEC = '/usr/bin/sandbox-exec'

_SYSCTLS = '''
  (sysctl-name "hw.activecpu") (sysctl-name "hw.byteorder") (sysctl-name "hw.cachelinesize_compat")
  (sysctl-name "hw.cpufamily") (sysctl-name "hw.cputype") (sysctl-name "hw.logicalcpu")
  (sysctl-name "hw.logicalcpu_max") (sysctl-name "hw.machine") (sysctl-name "hw.memsize")
  (sysctl-name "hw.model") (sysctl-name "hw.ncpu") (sysctl-name "hw.nperflevels")
  (sysctl-name "hw.pagesize") (sysctl-name "hw.pagesize_compat") (sysctl-name "hw.physicalcpu")
  (sysctl-name "hw.physicalcpu_max") (sysctl-name "hw.vectorunit") (sysctl-name-prefix "hw.optional.")
  (sysctl-name-prefix "hw.perflevel") (sysctl-name "machdep.cpu.brand_string")
  (sysctl-name "kern.argmax") (sysctl-name "kern.hostname") (sysctl-name "kern.maxfilesperproc")
  (sysctl-name "kern.maxproc") (sysctl-name "kern.osproductversion") (sysctl-name "kern.osrelease")
  (sysctl-name "kern.ostype") (sysctl-name "kern.osvariant_status") (sysctl-name "kern.osversion")
  (sysctl-name "kern.secure_kernel") (sysctl-name "kern.sysv.semmns") (sysctl-name "kern.usrstack64")
  (sysctl-name "kern.version") (sysctl-name "sysctl.proc_cputype") (sysctl-name "vm.loadavg")
  (sysctl-name-prefix "kern.proc.pgrp.") (sysctl-name-prefix "kern.proc.pid.")'''

PROFILE = '''(version 1)
(deny default)

; A command and its children run under this same policy.
(allow process-exec process-fork)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow sysctl-read''' + _SYSCTLS + ''')
(allow iokit-open (iokit-registry-entry-class "RootDomainUserClient"))
(allow ipc-posix-sem)

; User and group lookups, logging and preferences reads; nothing that launches or scripts apps.
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.system.DirectoryService.libinfo_v1")
  (global-name "com.apple.system.logger") (global-name "com.apple.logd")
  (global-name "com.apple.diagnosticd")
  (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.cfprefsd.agent"))
(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))
(allow user-preference-read)
(allow system-mac-syscall (mac-policy-name "vnguard"))
(allow system-fsctl (fsctl-command FSIOC_CAS_BSDFLAGS))

; Reads: the whole filesystem. Credential rules are appended per call, last, so they win.
(allow file-read* file-test-existence file-map-executable)

; Writes: the session scratch directory, and the standard streams and null device only.
(allow file-write* (subpath (param "SCRATCH")))
(allow file-write-data file-ioctl
  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper")
  (regex #"^/dev/fd/[0-9]+$") (regex #"^/dev/ttys[0-9]+$"))
(allow pseudo-tty)
(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))

; Network: none. There is deliberately no network rule.
'''

#: Home-relative credential stores. Reads are denied because a command's output goes to the provider.
SECRET_PATHS = ('.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.netrc', '.pgpass', '.npmrc',
                '.pypirc', '.git-credentials', '.config/gcloud', '.config/gh', '.config/integra',
                '.config/Integra', '.config/integra-gui', '.local/share/keyrings', '.local/share/kwalletd',
                '.local/share/kwalletd5', '.local/share/kwalletd6',
                'Library/Keychains', 'Library/Cookies', 'Library/Application Support/Integra',
                'Library/Application Support/integra-gui')

#: Secret files recognised by name wherever they live: project `.env` files, whose documented
#: templates stay readable, and SSH private keys (never the `.pub` half).
SECRET_NAMES = r'''(deny file-read* (regex #"/\.env(\.[^/]*)?$") (regex #"/id_(rsa|dsa|ecdsa|ed25519)(_sk)?$"))
(allow file-read* (regex #"/\.env\.(example|sample|template|dist)$"))
'''

#: How far into a credential store to look for symlinks, and how many entries to visit.
_WALK_DEPTH, _WALK_ENTRIES = 4, 512


def secret_locations(home: Path, *, strict_private_links=True) -> list[str]:
    """Every path at which a credential store can be read.

    Seatbelt matches the path a command actually opens, so denying a store by name is not enough:
    the store itself may be a symlink (a relocated `~/.ssh`), and — the layout GNU Stow makes when
    the directory already exists — each file inside a real `~/.ssh` may be a symlink into a dotfiles
    repository. So each store is denied as named, as resolved, and at the target of every symlink
    found inside it. A directory target *inside* a store is denied only within the home directory: a
    credential store may link to an application bundle (Docker's CLI plugins do), and denying a
    shared directory would break ordinary commands without protecting a credential.
    """
    found = []
    def target(link, *, store):
        try: resolved = link.resolve()
        except (OSError, RuntimeError): return          # a loop or a vanished target
        # A store that is itself a link: its target *is* the store, wherever it lives.
        if not store and resolved.is_dir() and (resolved == home or home not in resolved.parents):
            return
        found.append(resolved)
    for rel in SECRET_PATHS:
        path = home / rel
        found.append(path)
        if path.is_symlink(): target(path, store=True)
        root = path.resolve() if path.exists() else path
        if not root.is_dir(): continue
        visited = 0
        for folder, dirs, files in os.walk(root, followlinks=False):
            if len(Path(folder).relative_to(root).parts) >= _WALK_DEPTH: dirs.clear()
            for entry in (*dirs, *files):
                if (Path(folder) / entry).is_symlink(): target(Path(folder) / entry, store=False)
            visited += len(dirs) + len(files)
            if visited >= _WALK_ENTRIES: break
    # The GUI may use a custom --user-data-dir. Never assume secrets use the default home.
    private = json.loads(os.environ.get('INTEGRA_PRIVATE_PATHS', '[]'))
    if not isinstance(private, list) or any(not isinstance(p, str) or not Path(p).is_absolute() for p in private):
        raise ValueError('Invalid private application paths')
    for location in private:
        p = Path(location)
        found.extend((p, p.resolve()))
        # Private stores can contain individually relocated files, not just a relocated
        # root. Deny their targets too. Never silently stop before an unchecked link.
        root = p.resolve()
        visited = 0
        if not root.is_dir(): continue
        for folder, dirs, files in os.walk(root, followlinks=False):
            if len(Path(folder).relative_to(root).parts) > 32:
                raise ValueError('Private application store is too deep to inspect safely')
            for entry in (*dirs, *files):
                link = Path(folder) / entry
                if link.is_symlink(): found.append(link.resolve(strict=strict_private_links))
            visited += len(dirs) + len(files)
            if visited > 10000:
                raise ValueError('Private application store is too large to inspect safely')
    return list(dict.fromkeys(str(p) for p in found))


def profile_for(locations) -> str:
    """The base policy, then the credential rules — last, so they win over every allowance."""
    denied = '\n'.join(f'  (subpath (param "SECRET_{i}"))' for i in range(len(locations)))
    return PROFILE + SECRET_NAMES + f'(deny file-read*\n{denied})\n'


def available() -> bool:
    if sys.platform == 'linux':
        from .sandbox_linux import available as linux_available
        return linux_available()
    return sys.platform == 'darwin' and os.access(SANDBOX_EXEC, os.X_OK)


def sandbox_argv(scratch, command: str, home: str | None = None, *, vault=None) -> list[str]:
    """The argv that runs `command` in `/bin/sh` under the policy, confined to `scratch`."""
    if sys.platform == 'linux':
        raise RuntimeError('Linux commands must use sandbox_launch to retain the seccomp descriptor')
    if not available():
        raise RuntimeError('Sandbox unavailable: this system has no macOS Seatbelt '
                           '(/usr/bin/sandbox-exec); select full access explicitly to run commands')
    root = Path(scratch).resolve(strict=True)
    locations = secret_locations(Path(home or os.path.expanduser('~')).resolve())
    params = ['-D', f'SCRATCH={root}']
    for i, location in enumerate(locations):
        params += ['-D', f'SECRET_{i}={location}']
    return [SANDBOX_EXEC, '-p', profile_for(locations), *params, '/bin/sh', '-c', command]


@contextmanager
def sandbox_launch(scratch, command, *, vault=None):
    """Arguments and inherited policy descriptors, kept alive until the process starts."""
    if sys.platform == 'linux':
        from .sandbox_linux import launch
        with launch(scratch, command, vault=vault) as value: yield value
    else:
        yield sandbox_argv(scratch, command), ()
