"""A private Chutes deployment that is on only while Integra is using it.

How Chutes runs one (read from chutes-api, 2026-10-26): a request to an enabled deployment with no
GPU posts a bounty and answers 503 "No instances available (yet)"; a miner claims the bounty and
starts an instance, and billing runs from that instance's creation until `shutdown_after_seconds`
after its last request. Waiting with no instance costs nothing. Disabling deletes the bounty and
stops any instance, so it is the one way to call off a start nobody wants any more.

So a request that finds the deployment cold switches it on and keeps asking (the progress line says
so), and gives up -- switching it off -- after COLD_START_WAIT or when the turn is cancelled. A
session opening starts it speculatively (`warm`), so the first prompt finds it loading or ready. Once
nothing in any Integra process has used it for IDLE it is switched off, so an abandoned or crashed
start cannot leave a bounty for a miner to bill against later.

Switching needs the account's management key (MANAGEMENT_KEY, bound to api.chutes.ai); without it a
request still waits for a deployment left enabled, but cannot switch anything.
"""
import json
import os
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from .execution import Cancelled
from .providers import OpenAICompatibleProvider, ProviderError

API = 'https://api.chutes.ai/chutes/'
MANAGEMENT_KEY = 'CHUTES_MANAGEMENT_KEY'
COLD_START_WAIT = 30 * 60   # a private bounty lives an hour; a 56 GB checkpoint can take a while
POLL = 15
#: The instance stops this long after its last request: long enough to keep a conversation warm
#: (a cold start bills its own download and load), short enough not to idle on the meter.
IDLE = 300


def cold(error):
    return error.status == 503 and ('No instances available' in error.body or 'currently disabled' in error.body)


class Power:
    def __init__(self, chute_id, key):
        self.chute_id, self.key = chute_id, key
        self.stamp = Path(tempfile.gettempdir()) / f'integra-chutes-{chute_id}.json'
        self.timer = None
        self.lock = threading.Lock()

    def call(self, method, url, body=None):
        if not self.key: return None
        req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Authorization': 'Bearer ' + self.key, 'Content-Type': 'application/json'})
        # No redirects: an administrative key goes to api.chutes.ai and nowhere else.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs): return None
        with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as resp:
            return json.load(resp)

    def on(self):
        self.call('PUT', API + self.chute_id, {'disabled': False, 'max_instances': 1, 'shutdown_after_seconds': IDLE})
        self.call('GET', API + 'warmup/' + self.chute_id + '?quick=true')

    def off(self):
        try: self.call('PUT', API + self.chute_id, {'disabled': True})
        except (urllib.error.URLError, OSError, ValueError): pass   # Chutes' own idle shutdown remains

    def touch(self):
        # Shared by every engine process on this Mac, so one that is idle never switches off
        # a deployment another is using.
        # Best effort: a full disk must not fail the request (idle switch-off then sees it as idle).
        tmp = self.stamp.with_suffix(f'.{os.getpid()}.tmp')
        try: tmp.write_text(json.dumps({'used': time.time()})); os.replace(tmp, self.stamp)
        except OSError: tmp.unlink(missing_ok=True)

    def idle(self):
        try: return time.time() - json.loads(self.stamp.read_text())['used']
        except (OSError, ValueError, KeyError): return float('inf')

    def schedule_off(self):
        if not self.key: return
        with self.lock:
            if self.timer: self.timer.cancel()
            self.timer = threading.Timer(IDLE, self.off_if_idle); self.timer.daemon = True; self.timer.start()

    def off_if_idle(self):
        if self.idle() >= IDLE - 1: self.off()
        else: self.schedule_off()


def warm(config):
    """Start the deployment loading when a session opens, before anyone asks; off again after IDLE unused."""
    key = os.environ.get(MANAGEMENT_KEY, '')
    if not getattr(config, 'chutes_id', '') or not key: return
    from .credentials import check_endpoint
    check_endpoint(MANAGEMENT_KEY, API)
    power = Power(config.chutes_id, key)
    power.touch()
    try: power.on()
    except (urllib.error.URLError, OSError, ValueError): return
    power.schedule_off()


class ChutesProvider(OpenAICompatibleProvider):
    """`loading()` and `cancelled()` are set by the session that owns the request."""
    loading = staticmethod(lambda: None)
    cancelled = staticmethod(lambda: False)

    def complete(self, messages, tools=None, on_text=None, on_thinking=None):
        started = time.monotonic()
        while True:
            self.power.touch()
            try:
                response = super().complete(messages, tools=tools, on_text=on_text, on_thinking=on_thinking)
            except ProviderError as e:
                if not cold(e): raise
                waited = time.monotonic() - started
                if waited > COLD_START_WAIT:
                    self.power.off()
                    raise ProviderError(503, f'No GPU was assigned within {COLD_START_WAIT // 60} minutes, so the '
                                        'Chutes deployment was switched off again; nothing more is billed. Try later.') from e
                try: self.power.on()
                except (urllib.error.URLError, OSError, ValueError): pass   # still waits; the request itself posts a bounty
                self.power.schedule_off()
                self.loading()
                for _ in range(POLL):
                    if self.cancelled():
                        self.power.off()
                        raise Cancelled('Cancelled while the model was starting; the Chutes deployment is off') from e
                    time.sleep(1)
                continue
            self.power.touch(); self.power.schedule_off()
            return response
