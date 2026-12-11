"""Windows processes for the engine: Job Objects and the AppContainer sandbox.

**Job Objects** stand in for macOS process groups. A command (or llama-server) starts suspended,
is placed in a job created with kill-on-close, and only then runs, so every descendant it starts
is in the job too. Terminating the job ends the whole tree, as `killpg` does; and because the
engine holds the only handle, the tree also ends when the engine dies however it ended — the job
of the macOS `WATCH` shell loop, done by the kernel.

**AppContainer** is sandbox mode on Windows. A command runs under a container token with no
capabilities, which Windows enforces in the kernel:

* no network at all — no `internetClient`/`privateNetworkClientServer`, so not even loopback;
* no access to the user's profile, other users' files, or anything not explicitly granted —
  provider keys, browser data and Integra's own stores are out of reach without a deny list;
* read and execute on the system (Windows grants ALL APPLICATION PACKAGES that), read on the
  vault and full access to the session scratch, each granted to this container's SID only.

That is stricter on reads than the macOS policy (which reads anywhere but secret stores) and
never weaker on writes, network or secrets. Setup failures raise; sandbox mode fails closed.

Everything is ctypes against kernel32/advapi32/userenv/ntdll, so the frozen engine needs
nothing installed. The module imports on any platform; only its functions need Windows.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading

if sys.platform == 'win32':
    import ctypes
    import msvcrt
    from ctypes import wintypes as W

    _k32 = ctypes.WinDLL('kernel32', use_last_error=True)
    _adv = ctypes.WinDLL('advapi32', use_last_error=True)
    _env = ctypes.WinDLL('userenv', use_last_error=True)
    _ntdll = ctypes.WinDLL('ntdll')

    class _IoCounters(ctypes.Structure):
        _fields_ = [(n, ctypes.c_ulonglong) for n in ('r', 'w', 'o', 'rb', 'wb', 'ob')]

    class _BasicLimit(ctypes.Structure):
        _fields_ = [('PerProcessUserTimeLimit', ctypes.c_longlong), ('PerJobUserTimeLimit', ctypes.c_longlong),
                    ('LimitFlags', W.DWORD), ('MinimumWorkingSetSize', ctypes.c_size_t),
                    ('MaximumWorkingSetSize', ctypes.c_size_t), ('ActiveProcessLimit', W.DWORD),
                    ('Affinity', ctypes.c_size_t), ('PriorityClass', W.DWORD), ('SchedulingClass', W.DWORD)]

    class _ExtendedLimit(ctypes.Structure):
        _fields_ = [('BasicLimitInformation', _BasicLimit), ('IoInfo', _IoCounters),
                    ('ProcessMemoryLimit', ctypes.c_size_t), ('JobMemoryLimit', ctypes.c_size_t),
                    ('PeakProcessMemoryUsed', ctypes.c_size_t), ('PeakJobMemoryUsed', ctypes.c_size_t)]

    class _SecurityCapabilities(ctypes.Structure):
        _fields_ = [('AppContainerSid', ctypes.c_void_p), ('Capabilities', ctypes.c_void_p),
                    ('CapabilityCount', W.DWORD), ('Reserved', W.DWORD)]

    class _StartupInfo(ctypes.Structure):
        _fields_ = [('cb', W.DWORD), ('lpReserved', W.LPWSTR), ('lpDesktop', W.LPWSTR), ('lpTitle', W.LPWSTR),
                    ('dwX', W.DWORD), ('dwY', W.DWORD), ('dwXSize', W.DWORD), ('dwYSize', W.DWORD),
                    ('dwXCountChars', W.DWORD), ('dwYCountChars', W.DWORD), ('dwFillAttribute', W.DWORD),
                    ('dwFlags', W.DWORD), ('wShowWindow', W.WORD), ('cbReserved2', W.WORD),
                    ('lpReserved2', ctypes.c_void_p), ('hStdInput', W.HANDLE), ('hStdOutput', W.HANDLE),
                    ('hStdError', W.HANDLE)]

    class _StartupInfoEx(ctypes.Structure):
        _fields_ = [('StartupInfo', _StartupInfo), ('lpAttributeList', ctypes.c_void_p)]

    class _ProcessInformation(ctypes.Structure):
        _fields_ = [('hProcess', W.HANDLE), ('hThread', W.HANDLE), ('dwProcessId', W.DWORD), ('dwThreadId', W.DWORD)]

    class _SecurityAttributes(ctypes.Structure):
        _fields_ = [('nLength', W.DWORD), ('lpSecurityDescriptor', ctypes.c_void_p), ('bInheritHandle', W.BOOL)]

    class _MemoryStatus(ctypes.Structure):
        _fields_ = [('dwLength', W.DWORD), ('dwMemoryLoad', W.DWORD), ('ullTotalPhys', ctypes.c_ulonglong),
                    ('ullAvailPhys', ctypes.c_ulonglong), ('ullTotalPageFile', ctypes.c_ulonglong),
                    ('ullAvailPageFile', ctypes.c_ulonglong), ('ullTotalVirtual', ctypes.c_ulonglong),
                    ('ullAvailVirtual', ctypes.c_ulonglong), ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]

    def _sig(fn, res, *args):
        fn.restype, fn.argtypes = res, list(args)
        return fn

    _sig(_k32.CreateJobObjectW, W.HANDLE, ctypes.c_void_p, W.LPCWSTR)
    _sig(_k32.SetInformationJobObject, W.BOOL, W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD)
    _sig(_k32.AssignProcessToJobObject, W.BOOL, W.HANDLE, W.HANDLE)
    _sig(_k32.TerminateJobObject, W.BOOL, W.HANDLE, W.UINT)
    _sig(_k32.CloseHandle, W.BOOL, W.HANDLE)
    _sig(_k32.TerminateProcess, W.BOOL, W.HANDLE, W.UINT)
    _sig(_k32.ResumeThread, W.DWORD, W.HANDLE)
    _sig(_k32.InitializeProcThreadAttributeList, W.BOOL, ctypes.c_void_p, W.DWORD, W.DWORD, ctypes.POINTER(ctypes.c_size_t))
    _sig(_k32.UpdateProcThreadAttribute, W.BOOL, ctypes.c_void_p, W.DWORD, ctypes.c_size_t, ctypes.c_void_p,
         ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p)
    _sig(_k32.DeleteProcThreadAttributeList, None, ctypes.c_void_p)
    _sig(_k32.CreateProcessW, W.BOOL, W.LPCWSTR, W.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, W.BOOL, W.DWORD,
         ctypes.c_void_p, W.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p)
    _sig(_k32.CreatePipe, W.BOOL, ctypes.POINTER(W.HANDLE), ctypes.POINTER(W.HANDLE), ctypes.c_void_p, W.DWORD)
    _sig(_k32.SetHandleInformation, W.BOOL, W.HANDLE, W.DWORD, W.DWORD)
    _sig(_k32.CreateFileW, W.HANDLE, W.LPCWSTR, W.DWORD, W.DWORD, ctypes.c_void_p, W.DWORD, W.DWORD, W.HANDLE)
    _sig(_k32.WaitForSingleObject, W.DWORD, W.HANDLE, W.DWORD)
    _sig(_k32.GetExitCodeProcess, W.BOOL, W.HANDLE, ctypes.POINTER(W.DWORD))
    _sig(_k32.GlobalMemoryStatusEx, W.BOOL, ctypes.POINTER(_MemoryStatus))
    _sig(_env.CreateAppContainerProfile, ctypes.c_long, W.LPCWSTR, W.LPCWSTR, W.LPCWSTR, ctypes.c_void_p, W.DWORD,
         ctypes.POINTER(ctypes.c_void_p))
    _sig(_env.DeriveAppContainerSidFromAppContainerName, ctypes.c_long, W.LPCWSTR, ctypes.POINTER(ctypes.c_void_p))
    _sig(_adv.ConvertSidToStringSidW, W.BOOL, ctypes.c_void_p, ctypes.POINTER(W.LPWSTR))
    _sig(_adv.FreeSid, ctypes.c_void_p, ctypes.c_void_p)
    _sig(_k32.LocalFree, ctypes.c_void_p, ctypes.c_void_p)
    _sig(_ntdll.NtResumeProcess, ctypes.c_long, W.HANDLE)

CREATE_SUSPENDED = 0x4
CREATE_NO_WINDOW = 0x08000000
CREATE_NEW_CONSOLE = 0x10
STARTF_USESHOWWINDOW = 0x1
SW_HIDE = 0
CREATE_UNICODE_ENVIRONMENT = 0x400
EXTENDED_STARTUPINFO_PRESENT = 0x80000
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009
PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002
STARTF_USESTDHANDLES = 0x100
HANDLE_FLAG_INHERIT = 0x1
ALREADY_EXISTS = -2147024713          # HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)
#: One container for all of Integra's sandboxed commands; its SID is what the ACEs name.
CONTAINER = 'Integra.Shell'


def _check(ok, what):
    if not ok:
        raise OSError(ctypes.get_last_error(), f'{what} failed: {ctypes.FormatError(ctypes.get_last_error())}')
    return ok


class Job:
    """A kill-on-close Job Object. `kill()` ends every process in it; so does the engine exiting."""
    def __init__(self):
        self.handle = _check(_k32.CreateJobObjectW(None, None), 'CreateJobObject')
        info = _ExtendedLimit()
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        _check(_k32.SetInformationJobObject(self.handle, 9, ctypes.byref(info), ctypes.sizeof(info)),
               'SetInformationJobObject')
        self.lock = threading.Lock()

    def assign(self, process_handle):
        _check(_k32.AssignProcessToJobObject(self.handle, process_handle), 'AssignProcessToJobObject')

    def kill(self, code=1):
        with self.lock:
            if self.handle: _k32.TerminateJobObject(self.handle, code)

    def close(self):
        with self.lock:
            if self.handle: _k32.CloseHandle(self.handle); self.handle = None

    __del__ = close


def popen_in_job(argv, *, console=False, **kwargs):
    """`subprocess.Popen` whose whole tree lives in a fresh Job: started suspended, assigned, resumed,
    so nothing it starts can escape before the job holds it. Returns (proc, job).
    `console`: a hidden console of its own (PowerShell needs one to set its output encoding)."""
    job = Job()
    flags = kwargs.pop('creationflags', 0) | CREATE_SUSPENDED | (CREATE_NEW_CONSOLE if console else CREATE_NO_WINDOW)
    if console:
        info = subprocess.STARTUPINFO(); info.dwFlags |= STARTF_USESHOWWINDOW; info.wShowWindow = SW_HIDE
        kwargs['startupinfo'] = info
    proc = subprocess.Popen(argv, creationflags=flags, **kwargs)
    try:
        job.assign(int(proc._handle))
        if _ntdll.NtResumeProcess(int(proc._handle)) < 0: raise OSError('NtResumeProcess failed')
    except BaseException:
        proc.kill(); job.close(); raise
    return proc, job


def memory_status():
    """(percent of physical memory in use, bytes available, bytes total)."""
    status = _MemoryStatus(); status.dwLength = ctypes.sizeof(status)
    _check(_k32.GlobalMemoryStatusEx(ctypes.byref(status)), 'GlobalMemoryStatusEx')
    return status.dwMemoryLoad, status.ullAvailPhys, status.ullTotalPhys


# ---- AppContainer ---------------------------------------------------------------------------

_sid_text = None
_granted: dict[str, str] = {}
_grant_lock = threading.Lock()


def container_sid() -> str:
    """The container's SID as text (S-1-15-2-…), creating the profile the first time."""
    global _sid_text
    if _sid_text: return _sid_text
    sid = ctypes.c_void_p()
    hr = _env.CreateAppContainerProfile(CONTAINER, 'Integra shell', 'Sandboxed commands run by Integra’s assistant',
                                        None, 0, ctypes.byref(sid))
    if hr == ALREADY_EXISTS:
        hr = _env.DeriveAppContainerSidFromAppContainerName(CONTAINER, ctypes.byref(sid))
    if hr < 0: raise OSError(f'AppContainer profile could not be created (HRESULT {hr & 0xFFFFFFFF:#010x})')
    text = W.LPWSTR()
    try: _check(_adv.ConvertSidToStringSidW(sid, ctypes.byref(text)), 'ConvertSidToStringSid'); _sid_text = text.value
    finally:
        if text: _k32.LocalFree(text)
        _adv.FreeSid(sid)
    return _sid_text


def _icacls(*args):
    system = os.environ.get('SystemRoot', r'C:\Windows')
    done = subprocess.run([os.path.join(system, 'System32', 'icacls.exe'), *args], capture_output=True,
                          text=True, creationflags=CREATE_NO_WINDOW, timeout=120)
    if done.returncode: raise OSError(f'icacls {args[1:]} failed: {(done.stdout + done.stderr).strip()[:300]}')


def grant(path, access: str):
    """Grant the container `access` ('RX' read, 'M' modify) on `path` and what inherits from it.
    Held for the engine's lifetime and taken back at exit (`revoke_all`); idempotent per path."""
    path = os.path.realpath(path)
    with _grant_lock:
        if _granted.get(path) in (access, 'M'): return
        _icacls(path, '/grant', f'*{container_sid()}:(OI)(CI){access}', '/Q')
        _granted[path] = access


def revoke_all():
    with _grant_lock:
        for path in list(_granted):
            try: _icacls(path, '/remove:g', f'*{container_sid()}', '/Q')
            except (OSError, subprocess.SubprocessError): pass
            _granted.pop(path, None)


class ContainedProcess:
    """The part of `Popen` that execution.shell uses, for a process created by CreateProcessW."""
    def __init__(self, handle, pid, stdout):
        self._handle, self.pid, self.stdout, self.returncode = handle, pid, stdout, None

    def poll(self):
        if self.returncode is None and _k32.WaitForSingleObject(self._handle, 0) == 0:
            code = W.DWORD(); _k32.GetExitCodeProcess(self._handle, ctypes.byref(code))
            self.returncode = code.value
        return self.returncode

    def wait(self, timeout=None):
        _k32.WaitForSingleObject(self._handle, 0xFFFFFFFF if timeout is None else int(timeout * 1000))
        if self.poll() is None: raise subprocess.TimeoutExpired('sandboxed command', timeout)
        return self.returncode

    def close(self):
        if self._handle: _k32.CloseHandle(self._handle); self._handle = None

    __del__ = close


def _environment_block(env: dict) -> ctypes.Array:
    text = ''.join(f'{k}={v}\0' for k, v in sorted(env.items(), key=lambda kv: kv[0].upper())) + '\0'
    return ctypes.create_unicode_buffer(text, len(text))


def spawn_contained(argv, *, cwd, env):
    """Run argv in the AppContainer, inside a fresh Job, stdout+stderr on one pipe and stdin on NUL.
    Returns (ContainedProcess, Job)."""
    sid = ctypes.c_void_p()
    hr = _env.DeriveAppContainerSidFromAppContainerName(CONTAINER, ctypes.byref(sid))
    if hr < 0: container_sid(); hr = _env.DeriveAppContainerSidFromAppContainerName(CONTAINER, ctypes.byref(sid))
    if hr < 0: raise OSError(f'AppContainer SID unavailable (HRESULT {hr & 0xFFFFFFFF:#010x})')
    inherit = _SecurityAttributes(ctypes.sizeof(_SecurityAttributes), None, True)
    read, write = W.HANDLE(), W.HANDLE()
    _check(_k32.CreatePipe(ctypes.byref(read), ctypes.byref(write), ctypes.byref(inherit), 0), 'CreatePipe')
    _k32.SetHandleInformation(read, HANDLE_FLAG_INHERIT, 0)
    nul = _k32.CreateFileW('NUL', 0x80000000, 3, ctypes.byref(inherit), 3, 0, None)
    attrs = None
    job = None
    info = _ProcessInformation()
    try:
        if nul in (None, W.HANDLE(-1).value): _check(False, 'open NUL')
        size = ctypes.c_size_t()
        _k32.InitializeProcThreadAttributeList(None, 2, 0, ctypes.byref(size))
        attrs = ctypes.create_string_buffer(size.value)
        _check(_k32.InitializeProcThreadAttributeList(attrs, 2, 0, ctypes.byref(size)), 'InitializeProcThreadAttributeList')
        caps = _SecurityCapabilities(sid, None, 0, 0)
        _check(_k32.UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, ctypes.byref(caps),
                                              ctypes.sizeof(caps), None, None), 'UpdateProcThreadAttribute(capabilities)')
        # Only these two handles are inherited, not every inheritable handle the engine holds.
        handles = (W.HANDLE * 2)(write, nul)
        _check(_k32.UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles,
                                              ctypes.sizeof(handles), None, None), 'UpdateProcThreadAttribute(handles)')
        start = _StartupInfoEx()
        start.StartupInfo.cb = ctypes.sizeof(start)
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW
        start.StartupInfo.wShowWindow = SW_HIDE    # its own console, hidden: PowerShell needs one
        start.StartupInfo.hStdInput, start.StartupInfo.hStdOutput, start.StartupInfo.hStdError = nul, write, write
        start.lpAttributeList = ctypes.cast(attrs, ctypes.c_void_p)
        line = ctypes.create_unicode_buffer(subprocess.list2cmdline(argv))
        block = _environment_block(env)
        flags = CREATE_SUSPENDED | CREATE_NEW_CONSOLE | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT
        _check(_k32.CreateProcessW(None, line, None, None, True, flags, block, str(cwd), ctypes.byref(start),
                                   ctypes.byref(info)), 'CreateProcess (AppContainer)')
        job = Job()
        try:
            job.assign(info.hProcess)
        except BaseException:
            _k32.TerminateProcess(info.hProcess, 1)
            _k32.CloseHandle(info.hProcess); raise
        _k32.ResumeThread(info.hThread)
    except BaseException:
        if job: job.close()
        _k32.CloseHandle(read); raise
    finally:
        if info.hThread: _k32.CloseHandle(info.hThread)
        if attrs is not None: _k32.DeleteProcThreadAttributeList(attrs)
        _k32.CloseHandle(write)
        if nul not in (None, W.HANDLE(-1).value): _k32.CloseHandle(nul)
        _adv.FreeSid(sid)
    stdout = os.fdopen(msvcrt.open_osfhandle(read.value, os.O_RDONLY), 'rb', buffering=0)
    return ContainedProcess(info.hProcess, info.dwProcessId, stdout), job
