"""Provider credentials in the macOS Keychain, shared by every Integra product.

A person who opens Integra from Finder has no shell environment to export a key into, so the
engine stores keys itself. Everything that needs a key still reads the process environment;
`load()` fills in any credential the environment does not already provide, so an explicit
environment variable always wins (development, CI).

Items live under the service `Integra`, one per variable name, so a key saved from the GUI is
the key the TUI uses. The engine writes and reads them itself, through Security.framework:

* **Only the engine can read them without asking.** A Keychain item trusts the program that
  created it. Written through `/usr/bin/security`, that program was `security` — which any process
  running as the user can invoke — so every such process could read the keys silently. Created by
  the engine, the item trusts the engine alone: anything else asking for it gets the system's
  "wants to use your confidential information" prompt. An unsigned build is a new program to the
  Keychain after each rebuild, so it asks once per update; a Developer ID signed engine keeps one
  identity across updates. (A value never passes through an argument vector either.)
* **Only credential-shaped names** are accepted. The names arrive over the UI protocol and land
  in this process's environment, so `PATH`, `PYTHONPATH` or `DYLD_*` must be unreachable.
* **The sandbox cannot reach them.** Sandboxed shell has no route to the security daemon and
  cannot read the Keychains folder; see `sandbox.py`. Full access is, as always, unprotected.
* **A key is bound to the host it was saved for.** It is sent only there, and only over HTTPS
  (plain HTTP to this machine excepted). Otherwise whatever could change the endpoint setting
  could have the engine hand the key to a server of its choosing. Re-pointing a key is an
  explicit act: save it again for the new endpoint.
"""
from __future__ import annotations

import ctypes
import json
import os
import re
import sys
from urllib.parse import urlsplit

SERVICE = b'Integra'
_SECURITY_FRAMEWORK = '/System/Library/Frameworks/Security.framework/Security'
_NOT_FOUND, _DUPLICATE = -25300, -25299        # errSecItemNotFound, errSecDuplicateItem
_NAME = re.compile(r'^[A-Z][A-Z0-9_]{0,62}(?:_API_KEY|_KEY|_TOKEN)$')
_FORBIDDEN_PREFIXES = ('DYLD_', 'LD_', 'PYTHON')
# Printable ASCII without quotes, backslashes or spaces covers every provider key format and
# makes the value safe to place, quoted, in a `security -i` command line.
_VALUE = re.compile(r'^[\x21\x23-\x26\x28-\x5b\x5d-\x7e]{8,4096}$')


class CredentialError(ValueError):
    pass


_PREFIX = 'integra:v1|'
_LOCAL = ('localhost', '127.0.0.1', '::1')
JEV_DEFAULT_URL = 'https://api.typesafe.ai'
#: name -> the host its Keychain value is bound to. Only keys that came from the Keychain are here;
#: a key set in the environment is the operator's own and carries no binding.
BOUND: dict[str, str] = {}


def endpoint_host(url: str) -> str:
    """The host a key may be sent to, after refusing any endpoint a key must never reach."""
    if not isinstance(url, str) or any(ord(c) < 33 for c in url) or '\\' in url:
        raise CredentialError('Invalid credential endpoint')
    parts = urlsplit(url)
    host = (parts.hostname or '').lower()
    if ':' not in host:
        try: host = host.encode('idna').decode('ascii')
        except UnicodeError as exc: raise CredentialError('Invalid endpoint hostname') from exc
    if not host or parts.username or parts.password:
        raise CredentialError('The endpoint must be an https:// URL with a host and no credentials')
    if parts.scheme != 'https' and not (parts.scheme == 'http' and host in _LOCAL):
        raise CredentialError(f'{host} is not https://; an API key is only sent over HTTPS '
                              '(plain http is allowed to this machine only)')
    # Match the GUI's WHATWG URL normalization for IPv6 and default ports.
    if ':' in host: host = '[' + host + ']'
    try: port = parts.port
    except ValueError as exc: raise CredentialError('Invalid endpoint port') from exc
    return f'{host}:{port}' if port and port != (443 if parts.scheme == 'https' else 80) else host


def gui_bindings() -> dict[str, str] | None:
    manifest = os.environ.get('INTEGRA_CREDENTIAL_BINDINGS')
    if manifest is None: return None
    try:
        if len(manifest) > 16384: raise ValueError('Manifest too large')
        def pairs(items):
            out = {}
            for key, value in items:
                if key in out: raise ValueError('Duplicate credential')
                out[key] = value
            return out
        bindings = json.loads(manifest, object_pairs_hook=pairs)
        if not isinstance(bindings, dict) or len(bindings) > 64: raise ValueError('Invalid manifest')
        for name, host in bindings.items():
            check_name(name)
            if not isinstance(host, str) or not host: raise ValueError('Invalid binding host')
            normalized = endpoint_host('https://' + host)
            if host != normalized and host != endpoint_host('http://' + host):
                raise ValueError('Invalid binding host')
        return bindings
    except (ValueError, TypeError) as exc:
        raise CredentialError('Invalid GUI credential bindings') from exc


def check_endpoint(name: str, url: str) -> None:
    """Refuse to send `name`'s key to `url` unless it is the host the key was saved for."""
    host = endpoint_host(url)
    # GUI credentials arrive via the environment together with their host bindings.
    # Missing/malformed entries in a supplied manifest fail closed, never downgrade to
    # the intentionally unbound environment credentials used by standalone CLI callers.
    bindings = gui_bindings()
    bound = BOUND.get(name)
    if bindings is not None:
        if name not in bindings: raise CredentialError('Missing GUI credential binding')
        bound = bindings[name]
    if bound and bound != host:
        raise CredentialError(f'The saved {name} is for {bound}, not {host}. Save the key again '
                              'in Settings to use it with the new endpoint.')


def jev_url() -> str:
    return os.environ.get('TYPESAFE_BASE_URL') or JEV_DEFAULT_URL


def check_name(name: str) -> str:
    if not isinstance(name, str) or not _NAME.fullmatch(name) or name.startswith(_FORBIDDEN_PREFIXES):
        raise CredentialError('Credential names must look like NAME_API_KEY, NAME_KEY or NAME_TOKEN')
    return name


def available() -> bool:
    # Loaded, not stat'ed: system frameworks live in the dyld shared cache, not as files on disk.
    if sys.platform != 'darwin':
        return False
    try:
        _framework()
    except OSError:
        return False
    return True


_sec = None


def _framework():
    """Security.framework's generic-password calls, bound once."""
    global _sec
    if _sec is None:
        sec = ctypes.cdll.LoadLibrary(_SECURITY_FRAMEWORK)
        vp, u32, i32, cp = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int32, ctypes.c_char_p
        for fn, args in (('SecKeychainOpen', [cp, ctypes.POINTER(vp)]),
                         ('SecKeychainAddGenericPassword', [vp, u32, cp, u32, cp, u32, cp, ctypes.POINTER(vp)]),
                         ('SecKeychainFindGenericPassword', [vp, u32, cp, u32, cp, ctypes.POINTER(u32),
                                                             ctypes.POINTER(vp), ctypes.POINTER(vp)]),
                         ('SecKeychainItemModifyAttributesAndData', [vp, vp, u32, cp]),
                         ('SecKeychainItemDelete', [vp])):
            getattr(sec, fn).argtypes, getattr(sec, fn).restype = args, i32
        sec.SecKeychainItemFreeContent.argtypes = [vp, vp]
        ctypes.cdll.LoadLibrary('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation'
                                ).CFRelease.argtypes = [vp]
        _sec = sec
    return _sec


def _keychain(keychain):
    """An explicit keychain file, else `INTEGRA_KEYCHAIN`, else None (the login keychain). Tests
    set the variable so that nothing — including an app they drive end to end — touches a real one."""
    path = keychain or os.environ.get('INTEGRA_KEYCHAIN')
    if not path:
        return None
    ref = ctypes.c_void_p()
    if _framework().SecKeychainOpen(os.fsencode(path), ctypes.byref(ref)) != 0:
        raise CredentialError('The keychain file could not be opened')
    return ref


def _find(name, keychain, secret=True):
    """(status, value, item) for one Integra item; the caller releases `item`. Finding an item is
    silent; only reading its secret makes macOS ask when the program is not yet trusted, so
    `secret=False` looks the item up without reading it (value None)."""
    sec, account = _framework(), name.encode()
    size, data, item = ctypes.c_uint32(), ctypes.c_void_p(), ctypes.c_void_p()
    status = sec.SecKeychainFindGenericPassword(_keychain(keychain), len(SERVICE), SERVICE, len(account), account,
                                                ctypes.byref(size) if secret else None,
                                                ctypes.byref(data) if secret else None, ctypes.byref(item))
    value = None
    if status == 0 and secret:
        value = ctypes.string_at(data, size.value).decode()
        sec.SecKeychainItemFreeContent(None, data)
    return status, value, item


def _release(item):
    if item:
        ctypes.cdll.LoadLibrary('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation').CFRelease(item)


def read(name: str, *, keychain: str | None = None) -> tuple[str, str | None] | None:
    """The stored `(key, host)`, or None. A value saved before binding existed has host None."""
    check_name(name)
    if not available():
        return None
    status, value, item = _find(name, keychain)
    _release(item)
    if status != 0 or not value:
        return None
    if value.startswith(_PREFIX):
        host, _, key = value[len(_PREFIX):].partition('|')
        return key, host
    return value, None


def store(name: str, value: str, url: str, *, keychain: str | None = None) -> None:
    """Save `value` as `name`, bound to the host of `url`."""
    check_name(name)
    if gui_bindings() is not None: raise CredentialError('GUI credentials are managed by the host')
    host = endpoint_host(url)
    if not isinstance(value, str) or not _VALUE.fullmatch(value):
        # Deliberately says nothing about the value itself: this text is sent back to the UI.
        raise CredentialError('That does not look like an API key (8+ printable characters, '
                              'no spaces or quotes)')
    if not available():
        raise CredentialError('The macOS Keychain is not available on this system')
    sec, account, blob = _framework(), name.encode(), f'{_PREFIX}{host}|{value}'.encode()
    status = sec.SecKeychainAddGenericPassword(_keychain(keychain), len(SERVICE), SERVICE, len(account),
                                               account, len(blob), blob, None)
    if status == _DUPLICATE:                 # replace the value in place; the item keeps its ACL
        found, _, item = _find(name, keychain, secret=False)
        status = sec.SecKeychainItemModifyAttributesAndData(item, None, len(blob), blob) if found == 0 else found
        _release(item)
    if status != 0 or read(name, keychain=keychain) != (value, host):
        raise CredentialError('The Keychain refused to store the credential')
    os.environ[name] = value; BOUND[name] = host


def delete(name: str, *, keychain: str | None = None) -> None:
    check_name(name)
    if gui_bindings() is not None: raise CredentialError('GUI credentials are managed by the host')
    if available():
        status, _, item = _find(name, keychain, secret=False)
        if status == 0:
            _framework().SecKeychainItemDelete(item)
        _release(item)
    os.environ.pop(name, None); BOUND.pop(name, None)


def load(names, *, keychain: str | None = None) -> list[str]:
    """Fill missing credentials from the Keychain. Returns the names it set, never the values."""
    loaded = []
    if gui_bindings() is not None: return loaded
    for name in dict.fromkeys(names):
        try:
            check_name(name)
        except CredentialError:
            continue
        if os.environ.get(name):
            continue
        stored = read(name, keychain=keychain)
        if stored and stored[1]:            # an unbound value from before binding is not used
            os.environ[name], BOUND[name] = stored
            loaded.append(name)
    return loaded


def saved(name: str, *, keychain: str | None = None) -> bool:
    """Whether a value is saved for `name`. Only its presence is looked up, never its secret, so
    this never makes macOS ask for access: opening the app or Settings is silent."""
    check_name(name)
    if not available():
        return False
    status, _, item = _find(name, keychain, secret=False)
    _release(item)
    return status == 0


def status(names, *, keychain: str | None = None) -> dict[str, bool]:
    """Whether each credential is set — in this engine's environment, or saved in the Keychain.
    Presence only: no value is read, so no access prompt. The secret is read (`load`) only when a
    session opens to answer a question."""
    bindings = gui_bindings()
    return {name: bool(os.environ.get(name)) and (bindings is None or name in bindings)
            or (bindings is None and saved(name, keychain=keychain)) for name in dict.fromkeys(names)}
