"""One event, one request.

This is where the thesis lives. Jev ingests `state` once and evaluates every question in
parallel against it, so each extra question costs input tokens but very little marginal
latency:

    "Adding questions barely changes the response time."
    -- https://docs.typesafe.ai/introduction.md

Barely, not zero — the distinction matters for how hard we lean on it. TypeSafe's own
measurement, 13 questions over a ~54k-character document:

    one call, all 13    $0.000497   0.27 s
    13 calls, one each  $0.006090   2.71 s      -> 12.2x cheaper, 10.0x faster

with one caveat they state plainly, and which we inherit: the 10x speed figure assumes
the 13 separate calls run one after another. "Fire them concurrently and the gap shrinks,
but the 13x token cost stays." The state is sent once instead of N times, so the **cost**
advantage is structural and holds however the calls are issued; the **latency** advantage
is real but narrows against a caller that already parallelises.
-- https://docs.typesafe.ai/cookbooks/parallel_questions.md

So the design principle is not "batching is free speed". It is: one state, sent once,
judged many ways. Minimise *events*, not questions — and report latency net, so the
claim stands on what we measured rather than on the best-case reading.
"""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass
from typing import Any, Protocol

from .questions import AnswerView, Battery
from .state import DecisionState, calibration_note

MODEL = "jev-latest"

# $ per input token. Output is free on Jev.
# https://docs.typesafe.ai/models.md
USD_PER_INPUT_TOKEN = 0.042 / 1_000_000


def to_wire(battery: Battery) -> dict[str, dict]:
    """Specs -> the `questions` map of the HTTP API.

    https://docs.typesafe.ai/api.md
    """
    wire: dict[str, dict] = {}
    for s in battery:
        q: dict[str, Any] = {"type": s.kind, "instructions": s.instructions}
        if s.criteria is not None:
            q["criteria"] = s.criteria
        wire[s.id] = q
    return wire


def fingerprint(state: dict, questions: dict, model: str) -> str:
    """Stable key for a request, so a fixture replays exactly the call that made it."""
    blob = json.dumps(
        {"s": state, "q": questions, "m": model}, sort_keys=True, separators=(",", ":"), default=str
    )
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


class Transport(Protocol):
    """The seam between the plane and TypeSafe.

    Live during development, replay in CI. Nothing above this line knows which is in use.
    """

    def send(self, state: dict, questions: dict, model: str) -> dict: ...


@dataclass
class BatchResult:
    battery: str
    answers: AnswerView
    latency_ms: float
    input_tokens: int
    usd: float
    model: str
    fingerprint: str
    estimated_tokens: int
    #: Which backend answered, and what is *known* about its answers in this repo. Both ride
    #: onto the trace row and the wire line, because a number computed against a substituted
    #: backend must never be mistaken for one computed against the model of record. The
    #: defaults are for a `BatchResult` built by hand in a test; a real call fills them from
    #: the transport's own declarations.
    backend: str = "unrecorded"
    reliability: str = "unrecorded"
    #: False when no price is known for this backend. `usd` is then not a fact about anybody's
    #: invoice, and `summary()` prints it as unpriced rather than as `$0.000000` — a zero that
    #: reads as free.
    priced: bool = True

    def calibration(self) -> str:
        return calibration_note(self.estimated_tokens, self.input_tokens)

    def cost(self) -> str:
        return f"${self.usd:.6f}" if self.priced else f"unpriced ({self.input_tokens:,} tok)"

    def summary(self) -> str:
        return (
            f"{self.battery}: {len(self.answers)} judgments in {self.latency_ms:.0f} ms, "
            f"{self.input_tokens:,} tok, {self.cost()}"
        )


class BadResponse(ValueError):
    """A response that was paid for and cannot be used (F-015).

    Carries the call's own `BatchResult` -- tokens, latency, `$` -- with no answers, so a
    caller that records traces can account for what the request cost instead of losing it
    to an exception.
    """

    def __init__(self, reason: str, result: "BatchResult") -> None:
        super().__init__(reason)
        self.reason = reason
        self.result = result


def validate_answers(battery: Battery, answers: dict[str, dict]) -> dict[str, dict]:
    """Refuse a paid response that does not actually answer the battery (F-015).

    Three ways a response can look like a success and not be one:

      * an id nobody asked about -- a fabricated judgment the caller reads as real;
      * a question left unanswered -- silently absent from the batch;
      * an answer that does not fit the question it claims to answer: a kind other than the
        one asked for, or a choice outside the criteria it was given.

    Returns the answers unchanged when they fit, so the caller can use them inline.
    """
    asked = {spec.id: spec for spec in battery}
    returned = set(answers)
    extra, missing = sorted(returned - set(asked)), sorted(set(asked) - returned)
    if extra or missing:
        raise ValueError(
            f"answers do not match battery {battery.name!r}: {len(asked)} asked, "
            f"{len(returned)} returned"
            + (f"; never asked for {extra}" if extra else "")
            + (f"; left unanswered {missing}" if missing else "")
        )
    for qid, spec in asked.items():
        answer = answers[qid]
        if answer.get("type") != spec.kind:
            raise ValueError(f"{qid!r}: answered as {answer.get('type')!r}, asked as {spec.kind!r}")
        if spec.kind == "choice":
            options = spec.criteria or {}
            if answer.get("choice") not in options:
                raise ValueError(
                    f"{qid!r}: chose {answer.get('choice')!r}, which is not one of {sorted(options)}"
                )
        elif spec.kind == "noul":
            value = answer.get("noul")
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{qid!r}: a noul answer needs a number, got {value!r}")
        elif spec.kind == "score":
            value = answer.get("score")
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{qid!r}: a score answer needs a number, got {value!r}")
            if not isinstance(answer.get("probabilities"), dict) or not answer["probabilities"]:
                raise ValueError(f"{qid!r}: a score answer needs its probabilities")
    return answers


def normalize(raw: Any) -> dict[str, dict]:
    """Coerce an SDK response into the HTTP API's answer shape.

    The SDK exposes both `response.answers[...]` and per-type maps (`.nouls`, `.choices`,
    `.scores`). We normalize to the documented wire shape so the rest of the plane, the
    fixtures, and the traces all speak one language.
    """
    if isinstance(raw, dict) and "answers" in raw:
        return {k: dict(v) for k, v in raw["answers"].items()}

    answers = getattr(raw, "answers", None)
    if answers is None:
        raise TypeError(f"cannot find answers on response of type {type(raw).__name__}")

    out: dict[str, dict] = {}
    for qid, a in answers.items():
        if isinstance(a, dict):
            out[qid] = dict(a)
            continue
        kind = getattr(a, "type", None)
        if kind is None:
            kind = (
                "noul" if hasattr(a, "noul") else "choice" if hasattr(a, "choice") else "score"
            )
        d: dict[str, Any] = {"type": kind}
        if kind == "noul":
            d["noul"] = float(a.noul)
        elif kind == "choice":
            d["choice"] = a.choice
            d["probabilities"] = dict(a.probabilities)
            d["confidence"] = float(a.confidence)
        else:
            d["score"] = float(a.score)
            d["probabilities"] = {str(k): float(v) for k, v in dict(a.probabilities).items()}
            d["confidence"] = float(a.confidence)
            legend = getattr(a, "legend", None)
            if legend is not None:
                d["legend"] = {str(k): v for k, v in dict(legend).items()}
        out[qid] = d
    return out


def usage_tokens(raw: Any) -> int:
    if isinstance(raw, dict):
        return int(raw.get("usage", {}).get("input_tokens", 0))
    usage = getattr(raw, "usage", None)
    return int(getattr(usage, "input_tokens", 0)) if usage is not None else 0


def transport_labels(transport) -> dict[str, Any]:
    """What a transport says about itself: which backend it is, and what is *known* here.

    Read with `getattr` and honest defaults rather than required, because a backend is a
    thing a host may write and should not have to inherit from to be usable. `unrecorded`
    is the truthful label for anything that does not declare — a third-party transport is
    then never silently counted as the model of record.
    """
    return {
        "backend": getattr(transport, "backend", "unrecorded"),
        "reliability": getattr(transport, "reliability", "unrecorded"),
        "usd_per_input_token": getattr(transport, "usd_per_input_token", USD_PER_INPUT_TOKEN),
    }


def ask(
    transport: Transport,
    state: DecisionState,
    battery: Battery,
    *,
    model: str = MODEL,
    strict_unread: bool = False,
) -> BatchResult:
    """Fire one battery as one request. The only function that talks to Jev."""
    report = state.validate(battery, strict_unread=strict_unread)
    questions = to_wire(battery)
    payload = state.as_payload()
    fp = fingerprint(payload, questions, model)
    labels = transport_labels(transport)

    started = time.perf_counter()
    raw = transport.send(payload, questions, model)
    latency_ms = (time.perf_counter() - started) * 1000

    tokens = usage_tokens(raw)
    # The rate comes from the backend, not from this module. `USD_PER_INPUT_TOKEN` is Jev's
    # published price; applying it to somebody else's endpoint would print a dollar figure
    # that is not a fact about their invoice. `None` means "not priced", and then `usd` is
    # not reported as a value — see `BatchResult.cost`.
    rate = labels["usd_per_input_token"]
    priced = rate is not None
    usd = tokens * (rate if rate is not None else 0.0)
    model_used = (raw.get("model") if isinstance(raw, dict) else getattr(raw, "model", model)) or model

    def _result(answers: dict[str, dict]) -> BatchResult:
        return BatchResult(
            battery=battery.name,
            answers=AnswerView(answers),
            latency_ms=latency_ms,
            input_tokens=tokens,
            usd=usd,
            model=model_used,
            fingerprint=fp,
            estimated_tokens=report.total_tokens,
            backend=labels["backend"],
            reliability=labels["reliability"],
            priced=priced,
        )

    # Everything from here on can fail on a response we have already paid for, so normalize
    # into a temporary result first: a malformed or unfitting response then raises a typed
    # error that still carries the call's cost, instead of an AttributeError with the
    # tokens gone from the batch and the trace (F-015).
    try:
        answers = validate_answers(battery, normalize(raw))
    except Exception as exc:
        # A backend may know *why* its own response is unusable — the substituted backend
        # does, and says so under `unusable` rather than raising where the cost would be
        # lost. Appending it here keeps the reason on the refusal instead of dropping it.
        note = raw.get("unusable") if isinstance(raw, dict) else None
        raise BadResponse(
            f"{battery.name}: the response cannot be used ({type(exc).__name__}: {exc})"
            + (f" [{note}]" if note else ""),
            _result({}),
        ) from exc
    return _result(answers)
