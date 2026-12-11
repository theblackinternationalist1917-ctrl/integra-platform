"""A downloaded model (local_server.py) behind apple.AppleModel's interface, so Goals and Auto run
through the same small-model pipelines as Apple Intelligence (goals_apple.py, build_apple.py):
small requests measured before they are sent, replies held to a shape by llama.cpp's JSON-schema
decoding, and the same answer checks.

A 2B model asked for a whole plan, problem set or grading in one reply (goals.py) wrote wrong answer
keys that passed every check and attached grading feedback to the wrong answers; through the
pipelines the same model graded 11 of 12 right (bench/small_suite.py, 2026-10-11). The assistant's
own turns still use the regular provider path (providers.LocalProvider).
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from pathlib import Path

from .apple import AppleError, AppleModel

WINDOW = 4096        # the window the pipelines were built and measured at; the server's own context is larger
TEMPLATE = 24        # tokens the chat template adds around a request


def json_schema(spec):
    """The pipelines' schema description as JSON Schema, properties kept in order (the order the
    model writes them in: reasoning before a verdict)."""
    t = spec['type']
    if t == 'object':
        props = spec.get('properties', [])
        return {'type': 'object', 'additionalProperties': False,
                'properties': {p['name']: {**json_schema(p['schema']), **({'description': p['description']} if p.get('description') else {})}
                               for p in props},
                'required': [p['name'] for p in props if not p.get('optional')]}
    if t == 'array':
        return {'type': 'array', 'items': json_schema(spec['items']),
                **({'minItems': spec['min']} if spec.get('min') is not None else {}),
                **({'maxItems': spec['max']} if spec.get('max') is not None else {})}
    if t == 'string':
        return {'type': 'string', **({'enum': spec['enum']} if spec.get('enum') else {}),
                **({'description': spec['description']} if spec.get('description') else {})}
    if t in ('integer', 'number'):
        return {'type': t, **({'minimum': spec['min']} if 'min' in spec else {}), **({'maximum': spec['max']} if 'max' in spec else {})}
    return {'type': t}


class LocalSmallModel(AppleModel):
    """`fit`, `room` and `respond`'s retries are AppleModel's; only the transport differs."""
    label = 'The local model'

    def __init__(self, model_path, server=None, window=WINDOW):
        super().__init__(path=None)
        self.model_path, self.server, self.window = model_path, server, window

    def base(self):
        from .local_server import shared
        server = self.server or shared()
        url = server.ensure(self.model_path)
        server.touch()
        return url.removesuffix('/v1')

    def post(self, route, body, timeout=600):
        from .local_server import LocalModelError, shared
        request = urllib.request.Request(self.base() + route, data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response: return json.loads(response.read())
        except urllib.error.HTTPError as exc:
            text = exc.read().decode(errors='replace')
            raise AppleError('context' if 'context' in text or 'exceed' in text else 'other', text[:300]) from None
        except TimeoutError:
            raise AppleError('timeout', 'The local model took too long to answer') from None
        except (urllib.error.URLError, ConnectionError) as exc:
            # Unloaded for memory mid-request: say that, not "connection refused".
            why = (self.server or shared()).unloaded
            raise AppleError('unavailable', why or f'The local model stopped answering ({exc})') from None
        except LocalModelError as exc:
            raise AppleError('unavailable', str(exc)) from None

    def _live(self, status):
        """Whether a model is *loaded right now*, which the cached availability answer cannot know.

        `available` is a fact about the disk and the runtime, so it is cached for its window; warmth
        is a fact about a running process that `local_server.py` releases on its own idle timer and
        on memory pressure. Caching it with the availability answer would tell a person their model
        was resident minutes after it had been released — the same shape of wrong answer this status
        used to give when it answered `available: True` unconditionally. So it is read on every call:
        `warm` is true only while the server holds a live process for *this* model, and `unloaded`
        carries the server's own last unload sentence (which names the model in its own words) so a
        model that is not warm for a reason says why.
        """
        from .local_server import shared
        server = self.server or shared()
        process, model = getattr(server, 'process', None), getattr(server, 'model', None)
        chosen = str(self.model_path).strip() if isinstance(self.model_path, str) else ''
        running = process is not None and process.poll() is None
        warm = bool(running and chosen and model is not None and str(model) == str(Path(chosen)))
        return {**status, 'warm': warm, 'unloaded': None if warm else getattr(server, 'unloaded', None)}

    def status(self, fresh=False):
        """What this model can actually serve, measured rather than asserted.

        The base class asks a running helper; this one has no helper to ask, and a status call must
        not start a model in order to answer — so the two facts that decide it are library checks,
        not a request: the chosen file is on disk and is a `.gguf`, and a llama.cpp runtime is
        present for this computer. `available: True` therefore means *the next call will start*,
        not that a model is loaded — `self._live()` adds whether one is loaded now, and
        `local_server.py` keeps one warm and reports its own unloads in words, and answering `True`
        unconditionally told a person their model was ready on a machine where the file had been
        moved or the runtime was missing, so every turn then failed with the same reason the status
        had just denied.
        """
        if not fresh and self.known and time.monotonic() - self.known[1] < 30:
            return self._live(self.known[0])
        from .local_server import server_path
        chosen = self.model_path.strip() if isinstance(self.model_path, str) else ''
        path = Path(chosen) if chosen else None
        if path is None:
            status = {'available': False, 'reason': 'unavailable', 'context': self.window,
                      'message': 'No local model is chosen. Choose one in Settings → AI → Local models.'}
        elif path.suffix != '.gguf' or not path.is_file():
            status = {'available': False, 'reason': 'unavailable', 'context': self.window,
                      'message': f'{path.name or "The chosen local model"} is not on this computer. '
                                 'Download it in Settings → AI → Local models.'}
        elif not (server_path() and Path(server_path()).is_file()):
            # A named runtime is not a runtime: `INTEGRA_LLAMA_SERVER` is returned unchecked, so a
            # path that does not exist reads as present unless it is tested here.
            status = {'available': False, 'reason': 'noHelper', 'context': self.window,
                      'message': 'This copy of Integra has no local model runtime (llama.cpp) for this '
                                 'computer.'}
        else:
            status = {'available': True, 'reason': None, 'context': self.window, 'message': None}
        self.known = (status, time.monotonic())
        return self._live(status)

    def call(self, op, timeout=None, **fields):
        self.calls += 1
        if op == 'count':
            text = fields['instructions'] + '\n' + fields['prompt'] + ('\n' + json.dumps(json_schema(fields['schema'])) if fields.get('schema') else '')
            return {'tokens': len(self.post('/tokenize', {'content': text}, timeout=timeout or 60)['tokens']) + TEMPLATE}
        if op != 'respond': raise AppleError('other', f'Unknown operation {op}')
        body = {'messages': [{'role': 'system', 'content': fields['instructions']}, {'role': 'user', 'content': fields['prompt']}],
                'max_tokens': fields.get('max_tokens') or 1024,
                'temperature': 0 if fields.get('greedy') else fields.get('temperature', .6),
                # The server's --reasoning-budget 0 does not reach every template: MiniCPM5 spent a whole
                # reply thinking and returned nothing. Templates without the switch ignore it.
                'chat_template_kwargs': {'enable_thinking': False}}
        if fields.get('schema'):
            body['response_format'] = {'type': 'json_schema', 'json_schema': {'name': 'reply', 'schema': json_schema(fields['schema'])}}
        choice = self.post('/v1/chat/completions', body, timeout=timeout or 600)['choices'][0]
        text = choice['message'].get('content') or ''
        if not fields.get('schema'): return {'text': text}
        try:
            return {'json': json.loads(text)}
        except json.JSONDecodeError:
            cut = choice.get('finish_reason') == 'length'
            raise AppleError('decoding', 'The local model ran out of room before finishing its reply' if cut
                             else 'The local model’s reply was not the shape asked for') from None

    def stop(self):
        """Release the model, rather than leaving it resident.

        The server is shared and keeps one model warm for the next request — `local_server.py`'s
        IDLE_SECONDS is what normally unloads it — so stopping asks it to unload now; the same model
        comes back on the next call, starting again. A no-op here meant a caller that stopped the
        model it had been using went on holding gigabytes it had just said it was done with.
        """
        from .local_server import shared
        (self.server or shared()).stop()
