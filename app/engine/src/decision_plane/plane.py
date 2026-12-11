"""The plane: agent events in, decisions out, one request per event.

    agent event
        -> project the state code already has
        -> collect every policy registered for that event
        -> union their questions into ONE battery
        -> ONE Jev request
        -> each policy reads the shared answers and returns its decision

Why an event abstraction rather than two named hooks: the right number of decision points
is a property of the *host*, not of this library. A harness may eventually want
`TURN_START`, `BEFORE_ACTION`, `TOOL_RESULT`, `BEFORE_COMPLETION` and more. Baking in two
would be as wrong as mandating six. So events are plain strings, any number of policies
can register against one, and the MVP ships the smallest set that demonstrates the thesis
— currently two.

The invariant that matters is **one request per event, not one per policy**. Ten policies
on one event still cost one round trip, because questions are evaluated in parallel
against a state that is sent once:

    "Adding questions barely changes the response time."
    -- https://docs.typesafe.ai/introduction.md

The cost saving is the sturdier half of that. TypeSafe's own batching measurement — 13
questions, one call vs thirteen — came out $0.000497 / 0.27 s against $0.006090 / 2.71 s,
and they note the speed gap narrows if you fire the separate calls concurrently, while
the ~13x token saving holds regardless, because the state is sent once instead of N times.
-- https://docs.typesafe.ai/cookbooks/parallel_questions.md
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

from .batch import BadResponse, BatchResult, ask, to_wire
from .questions import AnswerView, Battery, QuestionSpec
from .state import DecisionState

# Event names the MVP ships. Plain strings on purpose — a host may define its own, and
# nothing here requires these two in particular.
TURN_START = "turn_start"
TOOL_RESULT = "tool_result"

# The vault host's two events. Named separately from `TURN_START`/`TOOL_RESULT` rather than
# folded into them for a reason that is measurable: the plane unions every policy bound to
# an event into one request, and a battery's fingerprint is a hash of `(state, questions,
# model)`. A second policy on `TURN_START` would both merge two batteries a host may want
# separately and change the fingerprint of every pre-turn request already recorded in
# `tests/fixtures/`. New events change nothing that was recorded before they existed.
VAULT_TURN = "vault_turn"
BEFORE_WRITE = "before_write"



def _failed(exc: BaseException) -> str:
    """A one-line name for a policy that raised, for the trace row that outlives it."""
    return f"{type(exc).__name__}: {exc}"


@dataclass(frozen=True)
class Policy:
    """One unit of judgment bound to an event.

    `questions` receives the projected state and returns what this policy needs asked;
    it may return nothing, which is how a policy opts out of a given event cheaply.
    `decide` receives the answers to the *whole* batch plus the state, so a policy can
    read another policy's question when that genuinely helps — they share one request.
    """

    name: str
    event: str
    questions: Callable[[dict], list[QuestionSpec]]
    decide: Callable[[AnswerView, dict], Any]


@dataclass
class Evaluation:
    """What one event produced: a decision per policy, and the single call behind them.

    `questions` is the outgoing request's question map — what was *sent*, not what the
    policies happen to read. `batch.fingerprint` is a hash of it, but a hash cannot be
    read back, and a trace that claims to record the request has to carry the request.

    `error` is set only on the row that records an event whose policy raised *after* the
    request was answered and paid for: `decisions` is then empty, because no policy
    produced one, and the batch still carries the tokens, the latency and the `$`. The
    exception is re-raised to the caller; the row is what keeps the paid call from
    vanishing from the record (audit finding F-007).
    """

    event: str
    decisions: dict[str, Any]
    batch: BatchResult
    state: dict
    questions: dict[str, dict] = field(default_factory=dict)
    error: str | None = None

    def __getitem__(self, policy_name: str) -> Any:
        return self.decisions[policy_name]

    @property
    def only(self) -> Any:
        """The single decision, when exactly one policy ran."""
        if len(self.decisions) != 1:
            raise ValueError(
                f"event {self.event!r} ran {len(self.decisions)} policies "
                f"({', '.join(self.decisions)}); index by name instead of using .only"
            )
        return next(iter(self.decisions.values()))

    def summary(self) -> str:
        if self.error:
            return f"[{self.event}] {self.error}  ({self.batch.summary()})"
        parts = "; ".join(
            f"{n}: {d.summary()}" if hasattr(d, "summary") else f"{n}: {d}"
            for n, d in self.decisions.items()
        )
        return f"[{self.event}] {parts}  ({self.batch.summary()})"


class DecisionPlane:
    """Holds the policies, owns the one call per event."""

    def __init__(self, transport, *, strict_unread: bool = False, on_trace=None) -> None:
        self.transport = transport
        self.strict_unread = strict_unread
        self.on_trace = on_trace
        self._policies: dict[str, list[Policy]] = {}

    def register(self, policy: Policy) -> "DecisionPlane":
        bucket = self._policies.setdefault(policy.event, [])
        if any(p.name == policy.name for p in bucket):
            raise ValueError(f"policy {policy.name!r} already registered for {policy.event!r}")
        bucket.append(policy)
        return self

    def policies_for(self, event: str) -> list[Policy]:
        return list(self._policies.get(event, ()))

    @property
    def events(self) -> list[str]:
        """Every event this plane answers, in sorted order."""
        return sorted(self._policies)

    def evaluate(self, event: str, state: DecisionState | dict) -> Evaluation:
        """Fire every policy registered for `event` as a single request."""
        policies = self.policies_for(event)
        if not policies:
            raise LookupError(
                f"no policy registered for event {event!r}; "
                f"known events: {', '.join(sorted(self._policies)) or '(none)'}"
            )

        ds = state if isinstance(state, DecisionState) else DecisionState(dict(state))
        payload = ds.as_payload()

        # Union the questions. Two policies asking the identical question share it; two
        # asking different questions under one id is a bug worth failing on, not merging.
        merged: dict[str, QuestionSpec] = {}
        for p in policies:
            for spec in p.questions(payload):
                prior = merged.get(spec.id)
                if prior is None:
                    merged[spec.id] = spec
                elif prior != spec:
                    raise ValueError(
                        f"policies disagree on question {spec.id!r} for event {event!r}: "
                        f"{p.name!r} defines it differently from an earlier policy"
                    )

        battery = Battery(event, list(merged.values()))
        try:
            batch = ask(self.transport, ds, battery, strict_unread=self.strict_unread)
        except BadResponse as exc:
            # Paid for, unusable. Same rule as F-007 below, one layer up: a response we were
            # billed for must not vanish because it was malformed, so record the event (no
            # decisions, the call's own tokens/latency/$) and then let the error out (F-015).
            self._sink(Evaluation(event, {}, exc.result, payload, to_wire(battery), _failed(exc)))
            raise

        # The request has been answered and paid for by the time `decide` runs. A policy
        # that raises must not erase that evidence: record the event first — error-named,
        # no decisions, the batch's own tokens/latency/$ — and only then let the exception
        # out (audit finding F-007; `tests/test_trace.py`).
        try:
            decisions = {p.name: p.decide(batch.answers, payload) for p in policies}
        except Exception as exc:
            self._sink(Evaluation(event, {}, batch, payload, to_wire(battery), _failed(exc)))
            raise

        evaluation = Evaluation(event, decisions, batch, payload, to_wire(battery))
        self._sink(evaluation)
        return evaluation

    def _sink(self, evaluation: Evaluation) -> None:
        """Hand one `Evaluation` to the trace sink, if there is one."""
        if self.on_trace:
            self.on_trace(evaluation)
