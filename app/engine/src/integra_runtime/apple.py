"""Apple Intelligence's on-device model, through the integra-apple helper (ops/apple/IntegraApple.swift).

What this model is good and bad at shapes everything built on it (goals_apple.py, build_apple.py):

- It sees about 4,096 tokens at a time, question and answer together. So every request is small and
  fresh (the helper never keeps a conversation), is measured with the model's own token counter
  before it is sent, and gets only the passages of the person's material most relevant to it
  (`excerpt`), never the whole of it.
- Its answers can be held to an exact shape (guided generation), so structured replies are always
  well formed and never need a second "please fix your JSON" round.
- It is a small model: good at short, grounded writing, weaker at facts it has to recall. Callers
  ground it in the person's own material and check it where they can.
- It runs on this Mac: nothing sent to it leaves the computer, and it costs nothing per request.

`INTEGRA_APPLE_HELPER` points at another helper (tests use a stand-in).
"""
from __future__ import annotations
import json
import math
import os
import platform
import queue
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

HELPER = 'integra-apple'
#: Tokens kept free beyond the reply's own allowance: the model's wrappers around a request.
MARGIN = 96
#: Characters per token when estimating before an exact count: generous, so the count rarely trims.
CHARS_PER_TOKEN = 3.2


class AppleError(RuntimeError):
    """A request the model did not complete. `kind`: context, guardrail, refusal, language,
    unavailable, rate, busy, decoding, protocol, timeout or other."""
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind


REASONS = {
    'appleIntelligenceNotEnabled': 'Apple Intelligence is turned off. Turn it on in System Settings → Apple Intelligence & Siri.',
    'modelNotReady': 'Apple Intelligence is still getting its model ready. Try again in a few minutes.',
    'deviceNotEligible': 'This Mac cannot run Apple Intelligence.',
    'noHelper': 'Apple Intelligence needs macOS 26.4 or later on an Apple silicon Mac.',
}


def helper_path():
    """The helper beside the packaged engine, else the one built in this checkout (build/apple).
    None on Intel Macs, which have no Apple Intelligence (the helper is Apple silicon only)."""
    named = os.environ.get('INTEGRA_APPLE_HELPER')
    if named: return Path(named)
    if sys.platform != 'darwin' or platform.machine() != 'arm64': return None
    for place in (Path(sys.executable).parent, Path(__file__).resolve().parents[2] / 'build' / 'apple'):
        if (place / HELPER).is_file(): return place / HELPER
    return None


class AppleModel:
    """One helper process, one request at a time, restarted if it dies."""
    label = 'Apple Intelligence'      # how messages to the person name the model (small_local.py has its own)

    def __init__(self, path=None, timeout=180):
        self.path = path or helper_path()
        self.timeout = timeout
        self.process = None
        self.lines = None
        self.lock = threading.Lock()
        self.seq = 0
        self.known = None            # the last status, and when it was asked
        self.calls = 0

    # --- the helper ---------------------------------------------------------------------------

    def start(self):
        if self.process and self.process.poll() is None: return
        if not self.path: raise AppleError('unavailable', REASONS['noHelper'])
        command = [sys.executable, str(self.path)] if str(self.path).endswith('.py') else [str(self.path)]
        try:
            self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.DEVNULL, text=True, bufsize=1)
        except OSError:
            self.process = None
            raise AppleError('unavailable', REASONS['noHelper']) from None
        self.lines = queue.Queue()
        def read(stream, out):
            for line in stream: out.put(line)
            out.put(None)
        threading.Thread(target=read, args=(self.process.stdout, self.lines), daemon=True).start()

    def call(self, op, timeout=None, **fields):
        with self.lock:
            self.start()
            self.seq += 1
            self.calls += 1
            self.process.stdin.write(json.dumps({'id': self.seq, 'op': op, **fields}) + '\n')
            self.process.stdin.flush()
            deadline = time.monotonic() + (timeout or self.timeout)
            while True:
                try: line = self.lines.get(timeout=max(.01, deadline - time.monotonic()))
                except queue.Empty:
                    self.stop()
                    raise AppleError('timeout', 'Apple Intelligence took too long to answer') from None
                if line is None:
                    self.stop()
                    raise AppleError('other', 'The Apple Intelligence helper stopped')
                reply = json.loads(line)
                if reply.get('id') != self.seq: continue
                if not reply.get('ok'):
                    error = reply.get('error') or {}
                    raise AppleError(error.get('kind', 'other'), error.get('message', 'Apple Intelligence failed'))
                return reply

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.kill()
        self.process = None

    # --- what callers use ---------------------------------------------------------------------

    def status(self, fresh=False):
        """{available, reason, message, context}; asked at most every 30 seconds."""
        if not fresh and self.known and time.monotonic() - self.known[1] < 30: return self.known[0]
        try:
            reply = self.call('status', timeout=20)
            status = {'available': bool(reply.get('available')), 'reason': reply.get('reason'),
                      'context': int(reply.get('context') or 4096)}
        except AppleError as exc:
            status = {'available': False, 'reason': 'noHelper' if not self.path else exc.kind, 'context': 4096}
        status['message'] = None if status['available'] else REASONS.get(status['reason'], 'Apple Intelligence is not available.')
        self.known = (status, time.monotonic())
        return status

    @property
    def context(self):
        return self.status()['context']

    def count(self, instructions, prompt, schema=None):
        return int(self.call('count', timeout=30, instructions=instructions, prompt=prompt,
                             **({'schema': schema} if schema else {}))['tokens'])

    def respond(self, instructions, prompt, schema=None, max_tokens=None, temperature=None, greedy=False,
                cancel_check=lambda: None):
        """The reply: text, or with `schema` a value of exactly that shape. Now and then the model
        writes a structured reply it cannot read back ("decoding"); that request is tried again, up
        to twice, sampled a little differently."""
        for attempt in range(3):
            cancel_check()
            warm = attempt and (greedy or temperature is None)
            try:
                reply = self.call('respond', instructions=instructions, prompt=prompt,
                                  **({'schema': schema} if schema else {}),
                                  **({'max_tokens': max_tokens} if max_tokens else {}),
                                  **({'temperature': .3 if warm else temperature} if warm or temperature is not None else {}),
                                  **({'greedy': True} if greedy and not attempt else {}))
                cancel_check()
                return reply['json'] if schema else reply['text']
            except AppleError as exc:
                if exc.kind != 'decoding' or attempt == 2: raise

    def room(self, instructions, prompt, reply_tokens, schema=None):
        """Tokens left for material in a request of this size."""
        return self.context - self.count(instructions, prompt, schema) - reply_tokens - MARGIN

    def fit(self, instructions, build, material, reply_tokens, schema=None):
        """The largest prompt `build(text)` that fits, with `material` (passages, best first) cut to
        what there is room for — measured by the model's own counter, not guessed."""
        bare = build('')
        room = self.room(instructions, bare, reply_tokens, schema)
        if room <= 0: raise AppleError('context', f'This request is too long for {self.label} even without material')
        text = join_passages(material, int(room * CHARS_PER_TOKEN))
        for _ in range(4):
            prompt = build(text)
            over = self.count(instructions, prompt, schema) + reply_tokens + MARGIN - self.context
            if over <= 0: return prompt
            text = join_passages(material, max(0, len(text) - int(over * CHARS_PER_TOKEN * 1.3)))
        return build('')


_shared = None
_shared_lock = threading.Lock()


def shared():
    """The engine's one helper."""
    global _shared
    with _shared_lock:
        if _shared is None: _shared = AppleModel()
        return _shared


# --- the person's material, a little at a time ------------------------------------------------

WORD = re.compile(r"[a-z0-9][a-z0-9'-]{2,}")
STOP = set('the and for are but not you all any can had her was one our out has his how its may new now old see '
           'two way who did get let say she too use that with have this will your from they know want been good '
           'much some time very when come here just like long make many over such take than them well were what '
           'into more only also back after first most which their there about would these other could should'.split())


def passages(sources, size=700):
    """The sources as passages of about `size` characters, split at paragraphs where possible."""
    out = []
    for s in sources:
        buffer = ''
        for para in re.split(r'\n\s*\n', s['text']):
            para = para.strip()
            if not para: continue
            while len(para) > size * 1.5:
                cut = para.rfind('. ', 0, size) + 1 or size
                out.append({'name': s['name'], 'text': (buffer + ' ' + para[:cut]).strip()}); buffer = ''
                para = para[cut:].strip()
            if len(buffer) + len(para) > size and buffer:
                out.append({'name': s['name'], 'text': buffer.strip()}); buffer = ''
            buffer += '\n\n' + para
        if buffer.strip(): out.append({'name': s['name'], 'text': buffer.strip()})
    return out


def rank(chunks, query):
    """Passages most about `query` first (term overlap, rarer terms counting more); ties keep order."""
    terms = [w for w in WORD.findall(query.lower()) if w not in STOP]
    if not terms: return list(chunks)
    docs = [set(WORD.findall(c['text'].lower())) for c in chunks]
    weight = {t: math.log(1 + len(docs) / (1 + sum(t in d for d in docs))) for t in set(terms)}
    scored = [(sum(weight[t] for t in set(terms) if t in d), -i) for i, d in enumerate(docs)]
    order = sorted(range(len(chunks)), key=lambda i: scored[i], reverse=True)
    return [chunks[i] for i in order]


def excerpt(sources, query, size=700):
    """The person's material as passages, the most relevant to `query` first."""
    return rank(passages(sources, size), query)


def join_passages(material, limit):
    """Passages, best first, until `limit` characters; each marked with its source's name."""
    out, used = [], 0
    for p in material:
        block = f'[{p["name"]}]\n{p["text"]}'
        if used + len(block) > limit: continue
        out.append(block); used += len(block) + 2
    return '\n\n'.join(out)
