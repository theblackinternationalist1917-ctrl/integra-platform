"""The provider boundary, tested offline. No key, no network, no vendor SDK.

Each of the four wire requirements has its own test, because each one cost a probe to
discover and every one of them fails *silently* at the wrong layer otherwise: a missing
session header and a rejected `name` field both come back as an opaque 4xx, and a dropped
`reasoning_content` only shows up on the second round of a tool loop.
"""

from __future__ import annotations

import json
import pathlib
import sys
from typing import Any

import pytest

from demo_agent.providers import (
    GLM,
    KEY_ENV,
    PROVIDERS_OF_RECORD,
    QWEN,
    USER_AGENT,
    OpenCodeGoProvider,
    ProviderError,
    Response,
    StubProvider,
    ToolCall,
    to_wire,
)

MODULE_SRC = pathlib.Path(__file__).resolve().parents[1] / "src/demo_agent/providers.py"


# --- the seam tests use instead of a network -----------------------------------------


class Recorder:
    """A stand-in for `http_post` that records the request and returns a canned reply."""

    def __init__(self, status: int = 200, body: dict[str, Any] | None = None) -> None:
        self.status = status
        self.body = body if body is not None else _completion("hello", [])
        self.url: str | None = None
        self.headers: dict[str, str] = {}
        self.payload: dict[str, Any] | None = None

    def __call__(self, url, headers, payload, timeout):
        self.url, self.headers, self.payload = url, dict(headers), payload
        return self.status, json.dumps(self.body).encode()


def _completion(text: str, tool_calls: list[dict], *, prompt=11, completion=7,
                reasoning: str | None = None, model=QWEN) -> dict[str, Any]:
    message: dict[str, Any] = {"content": text}
    if tool_calls:
        message["tool_calls"] = tool_calls
    if reasoning is not None:
        message["reasoning_content"] = reasoning
    return {
        "model": model,
        "choices": [{"message": message}],
        "usage": {"prompt_tokens": prompt, "completion_tokens": completion},
    }


CALL_READ = {
    "id": "c1",
    "type": "function",
    "function": {"name": "read_file", "arguments": json.dumps({"path": "/etc/hosts"})},
}
LOOP_MESSAGES: list[dict[str, Any]] = [
    {"role": "system", "content": "You are an agent."},
    {"role": "user", "content": "Read /etc/hosts."},
]


def provider(recorder: Recorder, **kw) -> OpenCodeGoProvider:
    kw.setdefault("api_key", "test-key")
    return OpenCodeGoProvider(QWEN, http_post=recorder, **kw)


# --- requirement 3: no `name` on tool messages ---------------------------------------


def test_to_wire_strips_name_from_tool_messages_and_nothing_else():
    messages = [
        {"role": "assistant", "content": "", "tool_calls": [CALL_READ],
         "reasoning_content": "thinking"},
        {"role": "tool", "name": "read_file", "tool_call_id": "c1", "content": "127.0.0.1"},
        {"role": "user", "name": "operator", "content": "hello"},
    ]
    out = to_wire(messages)

    assert "name" not in out[1], "a `name` on role:tool is what upstreams reject"
    assert out[1]["tool_call_id"] == "c1" and out[1]["content"] == "127.0.0.1"
    # A `name` elsewhere is left alone: only the tool role is the rejected shape.
    assert out[2]["name"] == "operator"
    assert out[0]["reasoning_content"] == "thinking"
    # The input is not mutated -- callers keep their own history.
    assert messages[1]["name"] == "read_file"


def test_the_payload_actually_sent_has_no_name_on_tool_messages():
    rec = Recorder()
    p = provider(rec)
    p.complete(LOOP_MESSAGES + [
        {"role": "assistant", "content": "", "tool_calls": [CALL_READ]},
        {"role": "tool", "name": "read_file", "tool_call_id": "c1", "content": "127.0.0.1"},
    ])
    assert rec.payload is not None
    tool_messages = [m for m in rec.payload["messages"] if m.get("role") == "tool"]
    assert tool_messages, "the tool result must actually be in the request"
    for msg in tool_messages:
        assert "name" not in msg, f"a `name` reached the wire on a tool message: {msg}"
    # ...while the function *name* inside tool_calls is required and stays:
    assert rec.payload["messages"][2]["tool_calls"][0]["function"]["name"] == "read_file"


# --- requirement 4: reasoning_content round trip --------------------------------------


def test_reasoning_content_is_echoed_back_on_a_tool_call_turn():
    rec = Recorder(body=_completion("", [CALL_READ], reasoning="I should read the file"))
    p = provider(rec)
    first = p.complete(LOOP_MESSAGES)

    assert first.reasoning_content == "I should read the file"
    msg = first.assistant_message()
    assert msg["reasoning_content"] == "I should read the file"
    assert msg["tool_calls"] == [CALL_READ], "the calls must go back too"

    # And it survives the second request: that is exactly what DeepSeek demands.
    p.complete(LOOP_MESSAGES + [msg, {"role": "tool", "tool_call_id": "c1", "content": "ok"}])
    assert rec.payload is not None
    assert rec.payload["messages"][2].get("reasoning_content") == "I should read the file"


def test_a_turn_without_reasoning_sends_no_field_rather_than_null():
    rec = Recorder(body=_completion("", [CALL_READ]))
    msg = provider(rec).complete(LOOP_MESSAGES).assistant_message()
    assert "reasoning_content" not in msg


# --- requirements 1 and 2: session header and User-Agent ------------------------------


def test_session_header_and_non_default_user_agent_are_sent():
    rec = Recorder()
    p = provider(rec, session="session-fixed-123")
    p.complete(LOOP_MESSAGES)

    assert rec.headers["x-opencode-session"] == "session-fixed-123"
    assert rec.url is not None
    assert rec.headers["User-Agent"] == USER_AGENT != "Python-urllib"
    assert rec.headers["Authorization"].startswith("Bearer ")
    assert rec.url.endswith("/chat/completions")


def test_the_session_id_is_stable_across_calls_and_not_shared_between_clients():
    rec = Recorder()
    p = provider(rec)
    p.complete(LOOP_MESSAGES)
    p.complete(LOOP_MESSAGES)
    assert len({r["model"] for r in p.requests}) == 1

    a, b = provider(Recorder()), provider(Recorder())
    assert a.session != b.session, "two runs must not share a routing session"


# --- the client's contract ------------------------------------------------------------


def test_a_missing_key_fails_before_any_request_is_attempted(monkeypatch):
    monkeypatch.delenv(KEY_ENV, raising=False)
    rec = Recorder()
    p = OpenCodeGoProvider(QWEN, http_post=rec)
    with pytest.raises(RuntimeError, match=KEY_ENV):
        p.complete(LOOP_MESSAGES)
    assert rec.payload is None, "no request should have been built"


def test_the_key_is_read_from_the_environment(monkeypatch):
    monkeypatch.setenv(KEY_ENV, "from-env")
    rec = Recorder()
    OpenCodeGoProvider(QWEN, http_post=rec).complete(LOOP_MESSAGES)
    assert rec.headers["Authorization"] == "Bearer from-env"


def test_an_error_status_raises_with_the_provider_body():
    body = {"error": {"type": "MissingSessionID",
                      "message": "Request is missing x-opencode-session"}}
    rec = Recorder(status=400, body=body)
    with pytest.raises(ProviderError) as excinfo:
        provider(rec).complete(LOOP_MESSAGES)
    assert excinfo.value.status == 400
    assert "MissingSessionID" in excinfo.value.body


# --- the two-round loop shape ---------------------------------------------------------


def test_a_two_round_tool_loop_parses_end_to_end():
    """The shape every model had to pass before being chosen -- and where four of twelve
    failed while passing a first-call-only probe."""
    first = Recorder(body=_completion("", [CALL_READ], prompt=372, completion=73))
    p = provider(first)
    turn1 = p.complete(LOOP_MESSAGES)
    assert turn1.wants_tools and turn1.tool_calls[0].arguments == {"path": "/etc/hosts"}
    assert (turn1.input_tokens, turn1.output_tokens) == (372, 73)

    second = Recorder(body=_completion("The first line is 127.0.0.1.", []))
    p._post = second
    turn2 = p.complete(LOOP_MESSAGES + [
        turn1.assistant_message(),
        {"role": "tool", "tool_call_id": "c1", "content": "127.0.0.1 localhost"},
    ])
    assert not turn2.wants_tools
    assert "127.0.0.1" in turn2.text


def test_malformed_tool_arguments_do_not_crash_the_boundary():
    bad = {"id": "c9", "type": "function",
           "function": {"name": "read_file", "arguments": "{not json"}}
    assert ToolCall.from_wire(bad).arguments == {"__unparsed__": "{not json"}


def test_tool_schemas_pass_wire_dicts_through_unchanged():
    rec = Recorder()
    schema = {"type": "function", "function": {"name": "f", "parameters": {}}}
    provider(rec).complete(LOOP_MESSAGES, tools=[schema])
    assert rec.payload is not None and rec.payload["tools"] == [schema]


# --- the stub double ------------------------------------------------------------------


def test_stub_provider_scripts_replies_and_records_requests():
    stub = StubProvider(Response(text="one"), Response(text="two"))
    assert stub.complete(LOOP_MESSAGES).text == "one"
    assert stub.complete(LOOP_MESSAGES, tools=[{"type": "function"}]).text == "two"
    assert len(stub.calls) == 2 and stub.calls[0]["messages"][0]["role"] == "system"
    with pytest.raises(AssertionError, match="ran out of scripted"):
        stub.complete(LOOP_MESSAGES)


# --- vendor isolation -----------------------------------------------------------------


def test_the_provider_module_imports_no_vendor_sdk():
    src = MODULE_SRC.read_text()
    for vendor in ("import anthropic", "import openai", "from anthropic", "from openai"):
        assert vendor not in src, f"{vendor!r} must not appear in the provider boundary"
    for name in ("anthropic", "openai"):
        assert name not in sys.modules, f"importing the provider pulled {name}"


def test_the_library_still_imports_without_a_vendor_sdk():
    import decision_plane  # noqa: F401

    assert "anthropic" not in sys.modules
    assert "openai" not in sys.modules


def test_the_providers_of_record_are_two_different_vendors():
    assert PROVIDERS_OF_RECORD == (QWEN, GLM)
    assert QWEN != GLM
    src = MODULE_SRC.read_text()
    assert "Alibaba" in src and "Zhipu" in src, "the vendor provenance must stay recorded"


def test_an_injected_transport_failure_raises_ProviderError():
    """R-002: `_post` is injectable and wrappable, so normalising only inside the default
    implementation covers exactly the path tests and recording layers do not take."""
    from demo_agent.providers import OpenCodeGoProvider, ProviderError

    def exploding_post(url, headers, payload, timeout):
        raise TimeoutError("upstream timed out")

    provider = OpenCodeGoProvider("glm-5.3", api_key="k", http_post=exploding_post)
    with pytest.raises(ProviderError) as caught:
        provider.complete([{"role": "user", "content": "hi"}])

    assert caught.value.status == 0
    assert "transport failure" in str(caught.value)
