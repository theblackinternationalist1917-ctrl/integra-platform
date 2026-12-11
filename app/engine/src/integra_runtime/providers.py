"""The demo host's provider boundary. One method, no vendor SDK on the library side.

`decision_plane` must stay installable without a vendor SDK, so the boundary is a
`Protocol` with a single method and the concrete client below speaks plain
OpenAI-compatible HTTP. There is deliberately no `anthropic` or `openai` import anywhere in
this package.

**The four wire requirements are in `to_wire()` and the request builder, and they are
enforced by tests, not by comments.** Each one cost a probe on 2026-09-17 (see the *Provider
decision* section of `ops/BUILD_STATE.md`):

1. `x-opencode-session` is mandatory — without it every request is
   `400 MissingSessionID`.
2. A non-default `User-Agent` is required — `Python-urllib/3.x` is rejected by Cloudflare
   with `403 error code 1010`.
3. `name` must be absent from `role: "tool"` messages — some upstreams reject the field
   outright, which is what was killing the operator's own cron jobs
   (`messages[3]: "name" is not supported by this endpoint`). The models chosen for the
   benchmark tolerate it; we do not send it.
4. `reasoning_content` must be echoed back on an assistant message that carries
   `tool_calls` — DeepSeek's thinking mode answers anything else with
   `400 ... The reasoning_content in the thinking mode must be passed back to the API`.

The provider axis is the operator's OpenCode Go subscription because no Anthropic or OpenAI
credentials exist for this phase. `qwen3.8-max` (Alibaba) and `glm-5.3` (Zhipu) are the two
providers of record: different vendors, both verified against the *two-round* loop shape in
which every failure above actually appears.
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator, Protocol, Sequence, runtime_checkable

DEFAULT_BASE_URL = "https://opencode.ai/zen/go/v1"
#: The two providers of record. Different vendors on one subscription, chosen because they
#: pass the two-round tool loop with and without `name` on tool messages.
QWEN = "qwen3.8-max"
GLM = "glm-5.3"
PROVIDERS_OF_RECORD = (QWEN, GLM)
DEFAULT_MODEL = QWEN

#: Not the urllib default — see requirement 2.
USER_AGENT = "decision-plane-demo/0.1"
KEY_ENV = "OPENCODE_GO_API_KEY"

#: (url, headers, payload, timeout) -> (status, body bytes). The one seam tests replace.
HttpPost = Callable[[str, dict[str, str], dict[str, Any], float], "tuple[int, bytes]"]
#: (url, headers, payload, timeout) -> the response's lines as they arrive; raises
#: `ProviderError` for an HTTP error status. The streaming seam.
HttpStream = Callable[[str, dict[str, str], dict[str, Any], float], "Iterator[bytes]"]


# --- the boundary --------------------------------------------------------------------


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]

    @classmethod
    def from_wire(cls, raw: dict[str, Any]) -> "ToolCall":
        fn = raw.get("function") or {}
        args = fn.get("arguments")
        if isinstance(args, str):
            try:
                args = json.loads(args or "{}")
            except json.JSONDecodeError:
                # A model that emits malformed JSON is a host concern, not a plane concern:
                # keep the raw string under a named key rather than raising here.
                args = {"__unparsed__": args}
        return cls(id=raw.get("id") or "", name=fn.get("name") or "", arguments=args or {})

    def to_wire(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "type": "function",
            "function": {"name": self.name, "arguments": json.dumps(self.arguments)},
        }


@dataclass
class Response:
    """What one completion returned. `reasoning_content` must survive the round trip."""

    text: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    model: str = ""
    reasoning_content: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)
    cached_input_tokens: int | None = None
    reasoning_output_tokens: int | None = None
    #: The model's reasoning as it showed it (`reasoning_content`, `reasoning`, or a leading
    #: `<think>` block), for display only; never sent back to the model.
    thinking: str | None = None
    finish_reason: str | None = None
    #: False when the wire reply omitted either measured token total. Zero may be measured.
    tokens_complete: bool = True

    @property
    def wants_tools(self) -> bool:
        return bool(self.tool_calls)

    def assistant_message(self) -> dict[str, Any]:
        """The assistant turn as it must be sent *back* on the next request.

        This is where requirement 4 lives: `reasoning_content` rides along with the
        tool calls, because an assistant message that dropped it cannot be continued on a
        DeepSeek model at all.
        """
        msg: dict[str, Any] = {"role": "assistant", "content": self.text or ""}
        if self.tool_calls:
            msg["tool_calls"] = [tc.to_wire() for tc in self.tool_calls]
        if self.reasoning_content:
            msg["reasoning_content"] = self.reasoning_content
        return msg


@runtime_checkable
class Provider(Protocol):
    """One method. Nothing above this line imports a vendor SDK."""

    def complete(
        self, messages: Sequence[dict[str, Any]], tools: Sequence[dict[str, Any]] | None = None
    ) -> Response: ...


# --- request shaping (requirements 3 and 4, testable without a network) --------------


def to_wire(messages: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Messages as they go on the wire. The only lossy step, so it is pure and tested.

    Drops `name` from `role: "tool"` messages (requirement 3) and leaves everything else —
    including `reasoning_content` and `tool_calls` — untouched.
    """
    out: list[dict[str, Any]] = []
    for msg in messages:
        if msg.get("role") == "tool" and "name" in msg:
            msg = {k: v for k, v in msg.items() if k != "name"}
        out.append(dict(msg))
    return out


def tool_schemas(tools: Sequence[Any]) -> list[dict[str, Any]]:
    """Accept either wire schemas or objects exposing `.schema()`, so a host can pass its
    own tool registry straight through."""
    out = []
    for t in tools:
        out.append(t.schema() if hasattr(t, "schema") and not isinstance(t, dict) else t)
    return out


def _default_http_post(url: str, headers: dict[str, str], payload: dict, timeout: float):
    from decision_plane.http_security import open_model_request, read_model_body
    body = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with open_model_request(req, timeout) as resp:
            return resp.status, read_model_body(resp)
    except urllib.error.HTTPError as e:  # a 4xx body carries the real reason
        with e: return e.code, read_model_body(e)


def _default_http_stream(url: str, headers: dict[str, str], payload: dict, timeout: float):
    from decision_plane.http_security import open_model_request, read_model_body, RESPONSE_LIMIT
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        resp = open_model_request(req, timeout)
    except urllib.error.HTTPError as e:
        with e: detail = read_model_body(e).decode(errors="replace")[:400]
        raise ProviderError(e.code, detail) from e
    with resp:
        total = 0
        while True:
            line = resp.readline(1024 * 1024 + 1)
            if not line: break
            total += len(line)
            if len(line) > 1024 * 1024 or total > RESPONSE_LIMIT:
                raise ProviderError(0, 'Model stream exceeds the safety limit')
            yield line


# --- the concrete client -------------------------------------------------------------


class OpenCodeGoProvider:
    """OpenAI-compatible chat completions against OpenCode Go.

    `http_post` and `session` are injectable so the whole client is testable offline and
    keyless, and so a recording layer can wrap it for M4 without touching this code.
    """

    def __init__(
        self,
        model: str = DEFAULT_MODEL,
        *,
        api_key: str | None = None,
        base_url: str = DEFAULT_BASE_URL,
        session: str | None = None,
        http_post: HttpPost | None = None,
        http_stream: HttpStream | None = None,
        timeout: float = 120.0,
        max_tokens: int | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key if api_key is not None else os.environ.get(KEY_ENV, "")
        # Requirement 1: one session id per client, stable for the run's lifetime.
        self.session = session or str(uuid.uuid4())
        self._post = http_post or _default_http_post
        self._stream = http_stream or _default_http_stream
        self.streaming = True   # off once an endpoint refuses a streamed request that it serves whole
        self.timeout = timeout
        self.max_tokens = max_tokens
        self.requests: list[dict[str, Any]] = []  # last payload sent, for auditing

    def headers(self) -> dict[str, str]:
        if not self.api_key:
            raise RuntimeError(
                f"{KEY_ENV} is not set and no api_key was passed. The provider is live-only; "
                "tests must inject `http_post` and never reach this path."
            )
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            # Requirements 1 and 2.
            "x-opencode-session": self.session,
            "User-Agent": USER_AGENT,
        }

    def payload(self, messages, tools=None) -> dict[str, Any]:
        body: dict[str, Any] = {"model": self.model, "messages": to_wire(messages)}
        if tools:
            body["tools"] = tool_schemas(tools)
        if self.max_tokens is not None:
            body["max_tokens"] = self.max_tokens
        return body

    def complete(self, messages, tools=None, on_text=None, on_thinking=None) -> Response:
        """One completion. With `on_text`, the answer's text is streamed to it as it is written, and
        the model's reasoning, if it sends any, to `on_thinking`; the `Response` is the same either way."""
        headers = self.headers()
        body = self.payload(messages, tools)
        if on_text is not None and self.streaming:
            try:
                return self.stream(headers, body, on_text, on_thinking)
            except ProviderError as e:
                if e.status not in (400, 404, 415, 422):
                    raise
            response = self.complete(messages, tools)      # raises if the request itself was bad
            self.streaming = False                         # it was the streaming that was refused
            if on_thinking is not None and response.thinking:
                on_thinking(response.thinking)
            return response
        self.requests[:] = [body]
        try:
            status, raw = self._post(
                f"{self.base_url}/chat/completions", headers, body, self.timeout
            )
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            # The one place transport failures are normalised (R-003 of the fourth round):
            # `_post` is injectable and wrappable, so wrapping here covers every path,
            # including the ones tests and recording layers take. A transport failure is the
            # provider being unavailable wherever it was raised from. Left unnormalised it
            # reached the loop as an anonymous exception and was recorded as a *host* failure
            # -- excluded from the verdict for the wrong reason, and reported under the wrong
            # provenance, so a genuine provider outage looked like a harness bug.
            raise ProviderError(0, f"{type(e).__name__}: {e}") from e
        if 300 <= status < 400:
            raise ProviderError(status, 'Endpoint redirect refused; use the final API URL in Settings', model=self.model)
        if status >= 400:
            raise ProviderError(status, raw.decode(errors="replace")[:400], model=self.model)
        return self.parse(json.loads(raw))

    def stream(self, headers, body, on_text, on_thinking=None) -> Response:
        """Server-sent events -> the same `Response` a whole reply gives. Text goes to `on_text`
        and reasoning to `on_thinking` as they arrive; tool calls and usage are gathered from their
        deltas. Only DeepSeek's `reasoning_content` is kept for the round trip it requires."""
        body = {**body, "stream": True, "stream_options": {"include_usage": True}}
        self.requests[:] = [body]
        text: list[str] = []
        reasoning: list[str] = []
        thought: list[str] = []
        tags = ThinkTags()
        def think(piece):
            if piece:
                thought.append(piece)
                if on_thinking is not None: on_thinking(piece)
        def say(piece):
            if piece:
                text.append(piece); on_text(piece)
        calls: dict[int, dict[str, Any]] = {}
        usage: dict[str, Any] = {}
        model = None
        finish_reason = None
        ended = False
        try:
            for line in self._stream(f"{self.base_url}/chat/completions", headers, body, self.timeout):
                line = line.strip()
                if not line.startswith(b"data:"):
                    continue                                   # blank separators and `: keep-alive`
                data = line[5:].strip()
                if data == b"[DONE]":
                    ended = True
                    break
                chunk = json.loads(data)
                if chunk.get("error"):
                    raise ProviderError(500, json.dumps(chunk["error"])[:400], model=self.model)
                model = chunk.get("model") or model
                usage = chunk.get("usage") or usage
                for choice in chunk.get("choices") or []:
                    finish_reason = choice.get("finish_reason") or finish_reason
                    delta = choice.get("delta") or {}
                    if delta.get("reasoning_content"):
                        reasoning.append(delta["reasoning_content"])
                        think(delta["reasoning_content"])
                    if isinstance(delta.get("reasoning"), str):
                        think(delta["reasoning"])              # OpenRouter and others
                    if delta.get("content"):
                        thinking, said = tags.feed(delta["content"])
                        think(thinking); say(said)
                    for tc in delta.get("tool_calls") or []:
                        slot = calls.setdefault(tc.get("index", len(calls)),
                                                {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                        fn = tc.get("function") or {}
                        slot["id"] = tc.get("id") or slot["id"]
                        slot["function"]["name"] = fn.get("name") or slot["function"]["name"]
                        slot["function"]["arguments"] += fn.get("arguments") or ""
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as e:
            raise ProviderError(0, f"{type(e).__name__}: {e}") from e
        if not ended and not finish_reason:
            raise ProviderError(0, "Model stream ended before its completion marker", model=self.model)
        thinking, said = tags.finish()
        think(thinking); say(said)
        message = {"content": "".join(text), "tool_calls": [calls[i] for i in sorted(calls)],
                   "reasoning_content": "".join(reasoning) or None}
        response = self.parse({"model": model or self.model, "choices": [{"message": message, "finish_reason": finish_reason}], "usage": usage})
        response.thinking = "".join(thought) or None
        return response

    def parse(self, data: dict[str, Any]) -> Response:
        """Live wire -> `Response`. Kept separate so a recorded fixture replays offline."""
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        usage = data.get("usage") or {}
        cached = usage.get('prompt_cache_hit_tokens',
                           (usage.get('prompt_tokens_details') or {}).get('cached_tokens'))
        reasoning = (usage.get('completion_tokens_details') or {}).get('reasoning_tokens')
        tokens_complete = all(type(usage.get(k)) is int and usage[k] >= 0
                              for k in ("prompt_tokens", "completion_tokens"))
        tagged, content = split_think(message.get("content") or "")
        shown = message.get("reasoning_content") or (message.get("reasoning") if isinstance(message.get("reasoning"), str) else None)
        return Response(
            text=content,
            finish_reason=choice.get("finish_reason"),
            thinking=(shown or tagged) or None,
            tool_calls=[ToolCall.from_wire(tc) for tc in (message.get("tool_calls") or [])],
            input_tokens=int(usage.get("prompt_tokens") or 0),
            output_tokens=int(usage.get("completion_tokens") or 0),
            model=data.get("model") or self.model,
            reasoning_content=message.get("reasoning_content"),
            raw=data,
            tokens_complete=tokens_complete,
            cached_input_tokens=int(cached) if cached is not None else None,
            reasoning_output_tokens=int(reasoning) if reasoning is not None else None,
        )


_THINK = re.compile(r'\s*<think>(.*?)(?:</think>\s*|$)', re.S)


def split_think(content: str) -> tuple[str, str]:
    """(reasoning, answer) for a whole reply that opens with a `<think>` block, as Qwen- and
    QwQ-style models write it; ('', content) for any other reply."""
    m = _THINK.match(content or '')
    return (m.group(1).strip(), content[m.end():]) if m else ('', content)


class ThinkTags:
    """`split_think` for a stream: text pieces in, (reasoning, answer) pieces out. It waits only
    while the reply might still be opening a `<think>` block, or might be closing one."""
    OPEN, CLOSE = '<think>', '</think>'

    def __init__(self):
        self.state, self.buffer = 'start', ''

    def feed(self, piece: str) -> tuple[str, str]:
        self.buffer += piece
        if self.state == 'start':
            head = self.buffer.lstrip()
            if head.startswith(self.OPEN):
                self.state, self.buffer = 'think', head[len(self.OPEN):]
            elif self.OPEN.startswith(head):
                return '', ''                                   # '<thi…' — not decided yet
            else:
                self.state = 'text'
        if self.state == 'think':
            end = self.buffer.find(self.CLOSE)
            if end < 0:                                         # keep what could be a split '</think>'
                keep = len(self.CLOSE) - 1
                out, self.buffer = self.buffer[:-keep] if len(self.buffer) > keep else '', self.buffer[-keep:]
                return out, ''
            thought, rest = self.buffer[:end], self.buffer[end + len(self.CLOSE):].lstrip()
            self.state, self.buffer = 'text', ''
            return thought, rest
        out, self.buffer = self.buffer, ''
        return '', out

    def finish(self) -> tuple[str, str]:
        out, self.buffer = self.buffer, ''
        return (out, '') if self.state == 'think' else ('', out)


class ProviderError(RuntimeError):
    def __init__(self, status: int, body: str, *, model: str = "") -> None:
        where = model or "provider"
        if status == 0:  # no HTTP response at all: the connection itself failed
            super().__init__(f"transport failure from {where}: {body}")
        else:
            super().__init__(f"HTTP {status} from {where}: {body}")
        self.status = status
        self.body = body


# --- offline double ------------------------------------------------------------------


class StubProvider:
    """Scripted responses for tests and for the loop's plane-off baseline.

    Never reaches a network, never needs a key, and records what it was asked so a test can
    assert on the request as well as the reply (`README.md` rule 2).
    """

    def __init__(self, *responses: Response) -> None:
        self.scripted = list(responses)
        self.calls: list[dict[str, Any]] = []

    def complete(self, messages, tools=None, on_text=None, on_thinking=None) -> Response:
        self.calls.append({"messages": to_wire(messages), "tools": tool_schemas(tools or [])})
        if not self.scripted:
            raise AssertionError(
                f"StubProvider ran out of scripted responses after {len(self.calls)} calls"
            )
        response = self.scripted.pop(0)
        if on_thinking is not None and response.thinking:
            on_thinking(response.thinking)
        if on_text is not None and response.text:
            for i in range(0, len(response.text), 16):         # in pieces, as a live stream arrives
                on_text(response.text[i:i + 16])
        return response


__all__ = [
    "Provider", "Response", "ToolCall", "OpenCodeGoProvider", "ProviderError", "StubProvider",
    "to_wire", "tool_schemas", "DEFAULT_BASE_URL", "DEFAULT_MODEL", "PROVIDERS_OF_RECORD",
    "QWEN", "GLM", "USER_AGENT", "KEY_ENV",
]


class OpenAICompatibleProvider(OpenCodeGoProvider):
    """Standard chat-completions transport without OpenCode-specific headers."""
    def headers(self):
        if not self.api_key:
            raise RuntimeError('Reasoning provider credential is missing; configure key_env')
        return {'Authorization': f'Bearer {self.api_key}', 'Content-Type': 'application/json',
                'User-Agent': 'integra-runtime/0.2'}


class LocalProvider(OpenAICompatibleProvider):
    """A model on this Mac (local_server.py). A second system message partway through a conversation
    (where the assistant sends its evidence) becomes a user turn with the same content: Qwen 3.5's
    chat template, like several small models', refuses one anywhere but first."""
    def headers(self):
        return {'Content-Type': 'application/json', 'User-Agent': 'integra-runtime/0.2'}

    def payload(self, messages, tools=None):
        body = super().payload(messages, tools)
        if getattr(self, 'course_schema', None):
            body['response_format'] = {'type': 'json_schema', 'json_schema': {'name': 'course_job', 'schema': self.course_schema}}
            body['chat_template_kwargs'] = {'enable_thinking': False}
            body['temperature'] = 0
        lora_opts = getattr(self, 'lora_options', None) or {}
        if lora_opts.get('lora') is not None:
            body['lora'] = lora_opts['lora']
        if lora_opts.get('id_slot') is not None:
            body['id_slot'] = lora_opts['id_slot']
        if lora_opts.get('reasoning_budget') is not None:
            rb = int(lora_opts['reasoning_budget'])
            body['chat_template_kwargs'] = {**body.get('chat_template_kwargs', {}), 'enable_thinking': rb > 0}
            if rb > 0:
                body['reasoning_budget'] = rb
        body['messages'] = [m if m.get('role') != 'system' or i == 0 else {**m, 'role': 'user', 'content': '[Context]\n' + str(m.get('content', ''))}
                            for i, m in enumerate(body['messages'])]
        return body

    def complete(self, messages, tools=None, on_text=None, on_thinking=None):
        from .local_server import LocalModelError, shared
        server = shared()
        server.touch()
        try:
            return super().complete(messages, tools=tools, on_text=on_text, on_thinking=on_thinking)
        except Exception as exc:
            # A model unloaded for memory mid-request: say that, not "connection refused".
            if server.unloaded: raise LocalModelError(server.unloaded) from exc
            raise


def create_provider(config, *, escalated=False):
    if config.provider == 'local':
        # A downloaded model, started on demand; no key, and nothing leaves this Mac.
        from .local_server import shared
        base = shared().ensure(config.local_model_path)
        return LocalProvider(model=config.model or 'local', api_key='', base_url=base, timeout=max(config.timeout, 600),
                             max_tokens=config.max_output_tokens)
    model = config.escalation_model if escalated else config.model
    if not model:
        raise RuntimeError('No escalation model is configured')
    if not os.environ.get(config.key_env):
        raise RuntimeError(f'Set {config.key_env} to configure the reasoning provider')
    # The one place the key leaves the engine: only to the host it was saved for, only over HTTPS.
    from .credentials import check_endpoint
    check_endpoint(config.key_env, config.base_url)
    if getattr(config, 'chutes_id', ''):
        # A private Chutes deployment, switched on by the requests that need it (chutes_power.py).
        from . import chutes_power
        key = os.environ.get(chutes_power.MANAGEMENT_KEY, '')
        if key: check_endpoint(chutes_power.MANAGEMENT_KEY, chutes_power.API)
        made = chutes_power.ChutesProvider(model=model, api_key=os.environ.get(config.key_env, ''),
                                           base_url=config.base_url, timeout=config.timeout,
                                           max_tokens=config.max_output_tokens)
        made.power = chutes_power.Power(config.chutes_id, key)
        return made
    cls = OpenCodeGoProvider if config.provider == 'opencode' else OpenAICompatibleProvider
    return cls(model=model, api_key=os.environ.get(config.key_env, ''),
               base_url=config.base_url, timeout=config.timeout,
               max_tokens=config.max_output_tokens)


#: Which backends this module has itself seen answer a tool-bearing request: `opencode` is the
#: provider of record, verified against the two-round tool loop (the *Provider decision* section of
#: `ops/BUILD_STATE.md`), and `local` is the same client against a llama-server on this Mac. A custom
#: `openai-compatible` endpoint is the person's own server and nothing here has verified it, so its
#: tool support is *undeclared* until `RuntimeConfig.provider_tools` says otherwise.
TOOL_CALLS_BY_PROVIDER = {'opencode': True, 'local': True, 'chatgpt-plan': True, 'claude-plan': True}


def provider_capabilities(config):
    configured = True if config.provider in ('chatgpt-plan', 'claude-plan') else (bool(config.local_model_path) and os.path.isfile(config.local_model_path)) if config.provider == 'local' \
        else bool(os.environ.get(config.key_env))
    # `None` is not "no": it is "nobody has declared it". An unknown capability is reported as absent
    # so a role that needs it is not claimed ready on a label alone, and `tool_calls_declared` lets a
    # report tell the two apart instead of blaming an endpoint that was never asked.
    declared = TOOL_CALLS_BY_PROVIDER.get(config.provider, getattr(config, 'provider_tools', None))
    return {'provider': config.provider, 'model': config.model,
            'escalation_model': config.escalation_model or None,
            'tool_calls': bool(declared), 'tool_calls_declared': declared is not None,
            'streaming': True, 'cancellation': 'logical',
            'configured': configured}
