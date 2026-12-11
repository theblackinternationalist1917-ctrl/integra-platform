"""A downloaded model on this Mac, served by llama.cpp's server, for the provider `local`.

The GUI downloads models (Settings → AI → Local models) and names the chosen file in the setting
`local_model_path`. This module runs `llama-server` for it on demand: started by the first request
that needs it, kept while the same model is in use, stopped after ten idle minutes (so a model is
not left holding gigabytes of memory) and when the engine exits. One model at a time.

It also watches memory. A model that pushes the Mac toward running out is unloaded at once (macOS
reports critical pressure, or free memory stays under FLOOR for two checks in a row), and one is not
started without room for it; the reason is given in words to whatever request it affects.

The server binary is llama.cpp's official release (ops/fetch_llama.py), beside the packaged engine in
`llama/<arm64|x86_64>/`, or in this checkout's build/llama/. `INTEGRA_LLAMA_SERVER` names another.
"""
from __future__ import annotations
import atexit
import contextvars
import os
import platform
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

IDLE_SECONDS = 600
CONTEXT = 16384
START_SECONDS = 180
FLOOR = 10            # percent of memory free, below which a running model is unloaded
#: Runs the server and stops it when the engine is gone, however the engine ended (a quit app can
#: take the engine down without its clean-up running; the model would stay, holding gigabytes).
WATCH = ('p=$1; shift; "$@" & c=$!; trap \'kill $c 2>/dev/null; exit\' TERM INT; '
         'while kill -0 "$p" 2>/dev/null && kill -0 $c 2>/dev/null; do sleep 2; done; kill $c 2>/dev/null; wait $c')
CHECK_SECONDS = 5


#: Called when a request has to wait for a model to load (the session shows it loading); set by the caller.
on_load = contextvars.ContextVar('on_load', default=lambda: None)


class LocalModelError(RuntimeError):
    pass


def server_path():
    named = os.environ.get('INTEGRA_LLAMA_SERVER')
    if named: return Path(named)
    arch = 'arm64' if platform.machine() == 'arm64' else 'x86_64'
    name = 'llama-server.exe' if sys.platform == 'win32' else 'llama-server'
    kind = 'linux-x64' if sys.platform == 'linux' else arch
    for place in (Path(sys.executable).parent / 'llama' / kind, Path(__file__).resolve().parents[2] / 'build' / 'llama' / kind):
        if (place / name).is_file(): return place / name
    return None


def memory():
    """(macOS's pressure level: 1 normal, 2 warning, 4 critical; percent of memory free). An 8 GB Mac
    sits at warning with 40% free, so only critical, or free memory itself, is acted on.
    On Windows: GlobalMemoryStatusEx's load, with 97% or more in use counted as critical."""
    if sys.platform == 'win32':
        from .winproc import memory_status
        try: load, _, _ = memory_status()
        except OSError: return 4, 0          # an unreadable probe refuses a model, as on Linux
        return (4 if load >= 97 else 1), 100 - load
    if sys.platform == 'linux':
        total, available = linux_memory()
        return 1, int(available / total * 100)
    try: level = int(subprocess.run(['sysctl', '-n', 'kern.memorystatus_vm_pressure_level'], capture_output=True, text=True).stdout.strip() or 1)
    except (OSError, ValueError): level = 1
    try:
        out = subprocess.run(['memory_pressure'], capture_output=True, text=True, timeout=10).stdout
        free = int(out.rsplit('free percentage:', 1)[1].strip().rstrip('%'))
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired): free = 100
    return level, free


def total_memory():
    if sys.platform == 'win32':
        from .winproc import memory_status
        try: return memory_status()[2]
        except OSError: return 8 * 2**30
    if sys.platform == 'linux': return linux_memory()[0]
    try: return int(subprocess.run(['sysctl', '-n', 'hw.memsize'], capture_output=True, text=True).stdout)
    except (OSError, ValueError): return 8 * 2**30


def linux_memory(file=Path('/proc/meminfo')):
    """Bytes of total and available RAM; refuse an unreadable probe rather than assume room."""
    try:
        values = {line.split(':', 1)[0]: int(line.split()[1]) * 1024
                  for line in file.read_text().splitlines() if ':' in line}
        total, available = values['MemTotal'], values['MemAvailable']
        if total <= 0 or not 0 <= available <= total: raise ValueError('Invalid memory reading')
        return total, available
    except (OSError, ValueError, KeyError, IndexError) as exc:
        raise LocalModelError('Cannot read available system memory; the local model was not started.') from exc


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class LocalServer:
    """One llama-server, for one model at a time."""
    def __init__(self, probe=memory, total=None):
        self.probe = probe
        self.total = total or total_memory()
        self.unloaded = None       # why the model was last unloaded for memory, for the request it cut off
        self.low = 0               # checks in a row with free memory under FLOOR
        self.process = None
        self.model = None
        self.port = None
        self.used = 0.0
        self.lock = threading.Lock()
        self.log = None
        threading.Thread(target=self.watch_idle, daemon=True).start()
        atexit.register(self.stop)

    def ensure(self, model_path, *, lora_paths=(), reasoning_budget=0):
        """The server's base URL for `model_path`, starting (or switching) it if needed.

        Supports simultaneous Multi-LoRA specialists (e.g. Red + Blue) with isolated KV slots
        via `--lora ... --lora-init-without-apply` and adaptive 8K/16K context sizing.
        """
        path = Path(model_path)
        loras = tuple(str(Path(p)) for p in (lora_paths or ()) if p)
        if not path.is_file() or path.suffix != '.gguf':
            raise LocalModelError('The chosen local model is not downloaded. Download it in Settings → AI → Local models.')
        with self.lock:
            self.used = time.monotonic()
            if (self.process and self.process.poll() is None and self.model == path
                    and getattr(self, 'loras', ()) == loras and getattr(self, 'reasoning_budget', 0) == reasoning_budget):
                return f'http://127.0.0.1:{self.port}/v1'
            self.stop_locked()
            binary = server_path()
            if not binary:
                raise LocalModelError('This copy of Integra has no local model runtime (llama.cpp) for this computer.')
            self.room_for(path)
            on_load.get()()
            self.unloaded = None
            self.port = free_port()
            self.log = tempfile.NamedTemporaryFile(prefix='integra-llama-', suffix='.log', delete=False)
            ctx_slot = 8192 if self.total <= 10 * 2**30 else CONTEXT
            parallel = max(1, 1 + len(loras))
            command = [str(binary), '-m', str(path), '--host', '127.0.0.1', '--port', str(self.port),
                       '-c', str(ctx_slot * parallel),
                       '-ngl', '99' if sys.platform == 'darwin' else '0',
                       '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '--parallel', str(parallel), '--jinja']
            if reasoning_budget is not None:
                command += ['--reasoning-budget', str(int(reasoning_budget))]
            if loras:
                for lp in loras:
                    command += ['--lora', lp]
                command.append('--lora-init-without-apply')
            self.loras = loras
            self.reasoning_budget = reasoning_budget
            if str(binary).endswith('.py'): command = [sys.executable, *command]
            if sys.platform == 'win32':
                # The job ends the server with the engine, however the engine ends (kill-on-close).
                from .winproc import popen_in_job
                self.process, self.job = popen_in_job(command, stdout=self.log, stderr=subprocess.STDOUT,
                                                      stdin=subprocess.DEVNULL)
            else: self.process = subprocess.Popen(['/bin/sh', '-c', WATCH, 'watch', str(os.getpid()), *command], stdout=self.log,
                                            stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
            self.model = path
            deadline = time.monotonic() + START_SECONDS
            while time.monotonic() < deadline:
                if self.process.poll() is not None:
                    self.stop_locked()
                    raise LocalModelError(f'The local model {path.name} could not start (see {self.log.name}).')
                try:
                    with urllib.request.urlopen(f'http://127.0.0.1:{self.port}/health', timeout=2) as r:
                        if r.status == 200: return f'http://127.0.0.1:{self.port}/v1'
                except Exception:
                    time.sleep(.5)
            self.stop_locked()
            raise LocalModelError(f'The local model {path.name} took too long to start.')

    def room_for(self, path):
        """Refuse to start a model the Mac has no room for: it needs about 1.3 times its file, and
        free memory must stay above FLOOR once it is loaded."""
        need = (path.stat().st_size * 1.3 + 0.3 * 2**30) / self.total * 100
        _, free = self.probe()
        if free - need < FLOOR:
            raise LocalModelError(f'There is not enough free memory to run {path.stem} ({free}% of memory is free; it needs '
                                  f'about {need:.0f}% more). Close some apps, or choose a smaller model.')

    def touch(self):
        self.used = time.monotonic()

    def watch_idle(self):
        """Unload the model when it has been idle a while, or at once when memory runs short."""
        last_idle = time.monotonic()
        while True:
            time.sleep(CHECK_SECONDS)
            with self.lock:
                if not (self.process and self.process.poll() is None): self.low = 0; continue
                self.check_memory()
                if self.process and time.monotonic() - last_idle > 15:
                    last_idle = time.monotonic()
                    if time.monotonic() - self.used > IDLE_SECONDS: self.stop_locked()

    def check_memory(self):
        try: level, free = self.probe()
        except LocalModelError:
            self.unloaded = 'Integra unloaded the local model because available memory could not be checked. Try again.'
            self.stop_locked()
            self.low = 0
            return
        self.low = self.low + 1 if free < FLOOR else 0
        if level >= 4 or self.low >= 2:
            name = self.model.stem if self.model else 'The local model'
            self.unloaded = (f'Integra unloaded {name} because this computer was running out of memory ({free}% free). '
                             'Close some apps, or choose a smaller model, and try again.')
            self.stop_locked()
            self.low = 0

    def stop_locked(self):
        if sys.platform == 'win32' and getattr(self, 'job', None):
            self.job.kill(); self.job.close(); self.job = None
            if self.process:
                try: self.process.wait(timeout=10)
                except subprocess.TimeoutExpired: pass
        elif self.process and self.process.poll() is None:
            try: os.killpg(self.process.pid, signal.SIGTERM)          # the watcher and the server with it
            except ProcessLookupError: pass
            try: self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                try: os.killpg(self.process.pid, signal.SIGKILL)
                except ProcessLookupError: pass
        self.process = None
        self.model = None

    def stop(self):
        with self.lock: self.stop_locked()


_shared = None
_shared_lock = threading.Lock()


def shared():
    global _shared
    with _shared_lock:
        if _shared is None: _shared = LocalServer()
        return _shared
