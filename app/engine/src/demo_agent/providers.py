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
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Protocol, Sequence, runtime_checkable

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
    body = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:  # a 4xx body carries the real reason
        return e.code, e.read()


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
        timeout: float = 120.0,
        max_tokens: int | None = None,
    ) -> None:
        self.model = model
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key if api_key is not None else os.environ.get(KEY_ENV, "")
        # Requirement 1: one session id per client, stable for the run's lifetime.
        self.session = session or str(uuid.uuid4())
        self._post = http_post or _default_http_post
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

    def complete(self, messages, tools=None) -> Response:
        headers = self.headers()
        body = self.payload(messages, tools)
        self.requests.append(body)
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
        if status >= 400:
            raise ProviderError(status, raw.decode(errors="replace")[:400], model=self.model)
        return self.parse(json.loads(raw))

    def parse(self, data: dict[str, Any]) -> Response:
        """Live wire -> `Response`. Kept separate so a recorded fixture replays offline."""
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        usage = data.get("usage") or {}
        return Response(
            text=message.get("content") or "",
            tool_calls=[ToolCall.from_wire(tc) for tc in (message.get("tool_calls") or [])],
            input_tokens=int(usage.get("prompt_tokens") or 0),
            output_tokens=int(usage.get("completion_tokens") or 0),
            model=data.get("model") or self.model,
            reasoning_content=message.get("reasoning_content"),
            raw=data,
        )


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

    def complete(self, messages, tools=None) -> Response:
        self.calls.append({"messages": to_wire(messages), "tools": tool_schemas(tools or [])})
        if not self.scripted:
            raise AssertionError(
                f"StubProvider ran out of scripted responses after {len(self.calls)} calls"
            )
        return self.scripted.pop(0)


__all__ = [
    "Provider", "Response", "ToolCall", "OpenCodeGoProvider", "ProviderError", "StubProvider",
    "to_wire", "tool_schemas", "DEFAULT_BASE_URL", "DEFAULT_MODEL", "PROVIDERS_OF_RECORD",
    "QWEN", "GLM", "USER_AGENT", "KEY_ENV",
]
