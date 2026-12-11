"""The optional remote worker backend, held to the same honesty rules as the local one.

Increment 9 of `docs/REMAINING_WORKFLOWS_2026-10-16.md` names a *local adapter contract and
conformance* **before any optional remote backend**. `provider_worker.ProviderWorker` is the local
backend; this is the remote one, and the registry cannot tell them apart — an adapter implements
``run(assignment, stop)`` and returns the output text, optionally with the usage the work cost
(`worker_adapter.py` states the contract and drives it; `workers.py` owns admission, ownership and
accounting). Nothing here decides who may run or what a result means.

What a remote endpoint makes possible that a local model does not, and what is refused because of it:

- **The instructions, the assignment text and the key leave this machine**, so an endpoint that is
  not this machine must be https. Plain http is accepted only on loopback, where nothing crosses a
  network — the tests use that path, and it is how a local gateway is exercised.
- **The endpoint's own report is the only evidence of cost.** Tokens it states are returned; tokens
  it does not state are left **absent** rather than filled with zeros, because the registry names a
  missing figure unknown and would read a zero as work that was free.
- **A refusal is not an empty answer.** A tool call, a cut-off response, an empty answer and a
  non-2xx status each raise by name, so a failed dispatch cannot be recorded as a successful worker.
- **Cancellation is observed, not assumed.** A worker already stopped sends nothing at all; one
  stopped while its request was in flight returns no output, and the usage it incurred is still
  returned — the request was made and paid for, and the driver discards a late result.
"""
import json
import math
import socket
import urllib.error
import urllib.parse
import urllib.request

from decision_plane.http_security import open_model_request, read_model_body

LOOPBACK = frozenset({'127.0.0.1', '::1', 'localhost'})
DEFAULT_TIMEOUT = 120.0


class RemoteWorkerError(ValueError):
    """A dispatch that produced no usable answer, named for the reason it did not."""


def _answer(payload):
    """The answer text and the usage the endpoint stated, or a refusal that names why."""
    if not isinstance(payload, dict):
        raise RemoteWorkerError('The remote endpoint answered no completion')
    choices = payload.get('choices')
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise RemoteWorkerError('The remote endpoint answered no completion')
    choice = choices[0]
    if choice.get('finish_reason') in ('length', 'max_tokens'):
        raise RemoteWorkerError('The model response was cut off; it is not a complete result')
    message = choice.get('message') if isinstance(choice.get('message'), dict) else {}
    if message.get('tool_calls'):
        raise RemoteWorkerError('a remote worker returned a tool call instead of an answer')
    text = message.get('content')
    if not isinstance(text, str) or not text.strip():
        raise RemoteWorkerError('The remote model returned no answer')
    return text, _usage(payload)


def _usage(payload):
    usage = {}
    stated = payload.get('usage') if isinstance(payload, dict) and isinstance(payload.get('usage'), dict) else {}
    for key, name in (('input_tokens', 'prompt_tokens'), ('output_tokens', 'completion_tokens')):
        value = stated.get(name)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            usage[key] = value
    return usage


class RemoteWorker:
    def __init__(self, endpoint, *, api_key, model=None, timeout=DEFAULT_TIMEOUT,
                 opener=open_model_request):
        address = endpoint.strip() if isinstance(endpoint, str) else ''
        parts = urllib.parse.urlsplit(address)
        if parts.scheme not in ('http', 'https') or not parts.hostname:
            raise ValueError('A remote worker needs an http(s) endpoint')
        if parts.scheme == 'http' and parts.hostname not in LOOPBACK:
            raise ValueError('An endpoint that is not this machine must be https: the instructions, '
                             'the key and the answer travel over it')
        if not isinstance(api_key, str) or not api_key.strip():
            raise ValueError('A remote worker needs an API key')
        if (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                or not math.isfinite(timeout) or timeout <= 0):
            raise ValueError('A remote worker needs a positive deadline in seconds')
        self.endpoint, self.api_key, self.model = address, api_key.strip(), model
        self.timeout, self.opener = timeout, opener

    def run(self, assignment, stop):
        if not isinstance(assignment, dict):
            raise ValueError('an assignment must be a mapping')
        if assignment.get('writes'):
            raise ValueError('remote workers stage output; direct writes are not supported')
        if stop():
            # No request is made, so the spend is a *measured* zero rather than an unknown: the
            # local backend reports the same shape, and a batch that reads an unknown figure here
            # stops every later token- or dollar-budgeted assignment for money that was never spent.
            return {'output': '', 'usage': {'input_tokens': 0, 'output_tokens': 0, 'usd': 0}}
        instructions = assignment.get('instructions')
        prompt = assignment.get('prompt', assignment.get('task'))
        if not isinstance(instructions, str) or not instructions.strip():
            raise ValueError('worker instructions must be text')
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError('worker prompt must be text')
        body = json.dumps({
            'model': self.model,
            'messages': [{'role': 'system', 'content': instructions},
                         {'role': 'user', 'content': prompt}],
        }).encode('utf-8')
        request = urllib.request.Request(self.endpoint, data=body, method='POST', headers={
            'Authorization': 'Bearer ' + self.api_key,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        })
        try:
            response = self.opener(request, self.timeout)
        except urllib.error.HTTPError as error:
            detail = ''
            try:
                detail = error.read(400).decode('utf-8', 'replace').strip()
            except Exception:  # the body of a refusal is a courtesy, never the reason
                detail = ''
            raise RemoteWorkerError('The remote endpoint answered {0}{1}'.format(
                error.code, ': ' + detail if detail else '')) from None
        except (urllib.error.URLError, socket.timeout, TimeoutError) as error:
            raise RemoteWorkerError('The remote endpoint did not answer within {0:g}s: {1}'.format(
                self.timeout, getattr(error, 'reason', error))) from None
        try:
            payload = json.loads(read_model_body(response).decode('utf-8', 'replace'))
        except ValueError:
            raise RemoteWorkerError('The remote endpoint answered no JSON') from None
        finally:
            response.close()
        try:
            text, usage = _answer(payload)
        except RemoteWorkerError as error:
            # Refusing an unusable output does not erase an already billed attempt.
            error.usage = _usage(payload)
            raise
        if stop():
            return {'output': '', 'usage': usage}
        return {'output': text, 'usage': usage}
