"""The stdio contract: one JSON line in, one JSON line out.

This module *is* the contract. It is the only thing a host needs to speak, and the reason
it is a module rather than two hundred words of prose is that prose cannot be executed —
`serve.py` builds its answers with these functions and `tests/test_serve.py` parses them
with the same ones, so a change to the wire shape breaks the test in the same commit.

**The plane is reached only through this contract** (Integra's I-5). No host imports
`DecisionPlane`, and no host sends code: a request names an *event* and carries a *state*,
and the batteries stay on this side of the pipe. That is what keeps a host free to be
rewritten without the judgments moving with it.

## Request — one JSON object on one line

    {"v": 1, "id": "any string or null", "event": "vault_turn", "state": { ... }}

* `v` — protocol version. Absent means 1. A version this build does not know is refused
  rather than guessed at, because the failure mode of guessing is a host silently getting
  answers to questions it did not ask.
* `id` — echoed back untouched, for a host pipelining requests. Optional.
* `event` — one of the plane's event names (`hooks.POLICY_FACTORIES`).
* `state` — the projected state, exactly the dict `hooks.project_*` produces. The plane
  does not accept "the conversation": a host projects first, and this line is why.

## Response — one JSON object on one line

    {"v":1,"batch":{...},"decisions":{...},"error":null,"event":"vault_turn","id":...,"ok":true}

`decisions` maps policy name to the decision dataclass, as plain JSON. `batch` carries the
call's own accounting — the fingerprint, the model that answered, input tokens, `usd`,
latency, and the token estimate beside the billed figure, so a host can account for a call
and check the estimator without opening a trace.

## Failure is a line, never an exit

A request the plane refused, a response that did not fit its battery, a provider refusal, a
malformed line — each comes back as `ok: false` with `error.type` and `error.message`, and
the server keeps serving. A host must be able to tell "the plane said no" from "the plane
died", and the second one must not take the host's run with it (Integra: *failure isolation
is a test, not an aspiration*).
"""

from __future__ import annotations

import dataclasses
import json
from typing import Any

PROTOCOL_VERSION = 1


class ProtocolError(ValueError):
    """A line that is not a request. Answered with an error line, never with a crash."""


def encode(obj: Any) -> str:
    """One response line, without the newline. Compact and key-sorted, so a fixture of the
    wire is diffable."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def decision_to_dict(decision: Any) -> Any:
    """A decision dataclass as plain JSON. Non-dataclasses pass through unchanged."""
    if dataclasses.is_dataclass(decision) and not isinstance(decision, type):
        return dataclasses.asdict(decision)
    return decision


def batch_to_dict(batch: Any) -> dict:
    """The call's own accounting, as the response carries it.

    `estimated_tokens` sits beside `input_tokens` deliberately: the two are only comparable
    in the same object, and a host that quotes one without the other is quoting a number
    nothing can check. `backend`/`reliability`/`priced` travel too, so a host that swaps the
    judgement backend cannot mistake a substituted backend's verdict — or its costing — for
    the model of record's.
    """
    return {
        "battery": batch.battery,
        "fingerprint": batch.fingerprint,
        "model": batch.model,
        "backend": batch.backend,
        "reliability": batch.reliability,
        "priced": batch.priced,
        "input_tokens": batch.input_tokens,
        "usd": batch.usd,
        "latency_ms": batch.latency_ms,
        "estimated_tokens": batch.estimated_tokens,
        "judgments": len(batch.answers),
    }


def request(event: str, state: dict, *, req_id: str | None = None) -> dict:
    """A request object. The reference client's other half."""
    return {"v": PROTOCOL_VERSION, "id": req_id, "event": event, "state": state}


def parse_request(line: str) -> tuple[str | None, str, dict]:
    """A request line -> `(id, event, state)`. Raises `ProtocolError` for anything else."""
    try:
        obj = json.loads(line)
    except json.JSONDecodeError as exc:
        raise ProtocolError(f"not JSON: {exc}") from None
    if not isinstance(obj, dict):
        raise ProtocolError(f"a request must be a JSON object, not {type(obj).__name__}")
    version = obj.get("v", PROTOCOL_VERSION)
    if version != PROTOCOL_VERSION:
        raise ProtocolError(
            f"protocol version {version!r} is not {PROTOCOL_VERSION}; this server refuses "
            f"a version it does not know rather than guessing at its meaning"
        )
    event = obj.get("event")
    if not isinstance(event, str) or not event:
        raise ProtocolError("`event` is required and must be a non-empty string")
    state = obj.get("state")
    if not isinstance(state, dict):
        raise ProtocolError(
            "`state` is required and must be a JSON object — a projected state, not the "
            "conversation"
        )
    req_id = obj.get("id")
    return (req_id if isinstance(req_id, str) else None), event, state


def response(*, req_id: str | None, event: str, decisions: dict, batch: dict) -> dict:
    """A successful answer."""
    return {
        "v": PROTOCOL_VERSION,
        "id": req_id,
        "ok": True,
        "event": event,
        "decisions": {name: decision_to_dict(d) for name, d in decisions.items()},
        "batch": batch,
        "error": None,
    }


def error(*, req_id: str | None, error_type: str, message: str) -> dict:
    """A refusal. `ok: false` and an empty `decisions` — never a partial success."""
    return {
        "v": PROTOCOL_VERSION,
        "id": req_id,
        "ok": False,
        "event": None,
        "decisions": {},
        "batch": None,
        "error": {"type": error_type, "message": message},
    }


def salvage_id(line: str) -> str | None:
    """The `id` off a line that failed to parse, so an error can still be correlated."""
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        return None
    req_id = obj.get("id") if isinstance(obj, dict) else None
    return req_id if isinstance(req_id, str) else None
