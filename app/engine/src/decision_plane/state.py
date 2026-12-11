"""Decision state: the compact projection of agent context that a battery reads.

This module exists because of one documented failure mode:

    "Accuracy falls as the state grows with content unrelated to the decision.
     Unrelated detail acts as a distractor."
    -- https://docs.typesafe.ai/model-jaggedness/jev-1.13.md

An agent transcript is the worst possible input by that standard: long, and mostly
irrelevant to any single judgment. So the plane never hands Jev "the conversation". It
hands it a named, typed projection, and refuses to send one that breaks the budget.

Two rules, both deliberate:

1. **Fail loudly.** An over-budget state raises. It is never silently truncated, because
   a truncated state produces a confident answer about content the model never saw.
2. **Nothing unread.** A state field that no question in the battery references is
   distractor weight. It is reported, and can be made an error.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

# Published limits for jev-1.13.
# https://docs.typesafe.ai/model-jaggedness/jev-1.13.md
TOTAL_TOKEN_LIMIT = 64_000  # state + every question
LONGEST_TOKEN_LIMIT = 32_000  # state + the single longest question

# Jev's tokenizer is not published, so these are fitted, not derived.
#
# Fitted against 34 live `usage.input_tokens` readings on 2026-09-17 (jev-1.13.0), over
# request sizes from 556 to 3,109 characters:
#
#     actual_tokens ~= 268 + chars / 4.83
#
# That formula is quoted as what the *fit* looked like, not as the guard. Re-derived
# against the recorded calls it runs up to ~50 tokens low inside the span it was fitted
# over and ~800 low at its largest request, because the request it was fitted on is not
# quite the request this module sends. It was never a budget guard, and the numbers below
# are not it.
#
# The constant is what the first version of this file got badly wrong. A naive
# chars/N estimate under-read *every* real call — the error was 55% at one question and
# 8% at twenty-five — because a request carries a fixed overhead that has nothing to do
# with how much content is in it. Without the intercept the estimator looked "roughly
# right" on big requests and was wildly optimistic on small ones.
#
# Both numbers below are set conservative of the fit (4.0 against a measured 4.83, plus a
# 10% margin) so the estimate stays *above* the truth, and the evidence for that is billed
# calls rather than the formula: `tests/fixtures/` holds requests from well below the fit
# to ~30,000 characters, deliberately outside the span the constants were fitted over, and
# `tests/test_budget_calibration.py` asserts the guard clears every one of them. That is
# the direction that matters: refusing a request that would have fit is a bad afternoon,
# sending one that gets rejected at 60k tokens is a bad outage.
REQUEST_OVERHEAD_TOKENS = 280
# 3.75, re-derived on 2026-09-18 when the vault corpus was recorded, and the evidence is
# billed calls rather than the formula. The 4.0 above was validated against the 178
# recorded requests that existed then and cleared the tightest of them by 4.7%. Adding
# `tests/fixtures/vault.json` (135 requests, a larger `roster` and two per-retrieved-note
# questions) broke that property: at 4.0 the guard **under-read 10 of 313 requests**, the
# tightest by 24 tokens — 2,128 estimated against 2,152 billed — which is the unsafe
# direction, and `tests/test_budget_calibration.py` failed on it rather than shipping it.
# Re-derived from the whole 313-request population, from 538 characters to ~30,000, the
# requirement being that the tightest row clears by roughly the margin the earlier
# population had: 3.75 gives +4.4% where 4.0 gave +4.7%, and clears every row (at 3.95 one
# row still read low). What that leaves undecided: a request *denser* than anything
# recorded here — a state that is nearly all JSON punctuation, or text that tokenizes worse
# than English — can still under-read. The claim is bounded by the population, and the
# population is in `tests/fixtures/`.
CHARS_PER_TOKEN = 3.75
# 1.20 rather than 1.10: at a 1.10 factor the tightest of 55 recorded requests came in
# only 1.1% clear, which at the 64k limit is ~700 tokens of headroom — too thin for a
# guard whose whole job is to prevent a rejection after the state is already assembled.
# Content this was fitted on is English prose, JSON and shell output; denser scripts
# would tokenize worse, and the margin is what absorbs that.
SAFETY_FACTOR = 1.20

_ROOT = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)")


class BudgetExceeded(ValueError):
    """Raised instead of truncating. Carries what to cut."""

    def __init__(self, message: str, *, state_tokens: int, question_tokens: int, limit: int) -> None:
        super().__init__(message)
        self.state_tokens = state_tokens
        self.question_tokens = question_tokens
        self.limit = limit


def content_chars(obj: Any) -> int:
    """Serialized size of one part of a request."""
    if not isinstance(obj, str):
        obj = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, default=str)
    return len(obj)


def estimate_tokens(obj: Any) -> int:
    """Content-only estimate for one part. Carries no request overhead.

    Use `estimate_request` for anything compared against a limit — parts do not sum to a
    request, because the request has a fixed cost of its own.
    """
    return int(content_chars(obj) / CHARS_PER_TOKEN) + 1


def estimate_request(*parts: Any) -> int:
    """What the API will actually bill for a request made of these parts."""
    chars = sum(content_chars(p) for p in parts)
    return int((REQUEST_OVERHEAD_TOKENS + chars / CHARS_PER_TOKEN) * SAFETY_FACTOR) + 1


def root_of(path: str) -> str:
    """`candidates[2].text` -> `candidates`. Used to check a battery against its state."""
    m = _ROOT.match(path.strip("`"))
    if not m:
        raise ValueError(f"cannot read a root key out of state path {path!r}")
    return m.group(1)


@dataclass
class BudgetReport:
    # Content-only figures, for telling *where* a request got big.
    state_tokens: int
    question_tokens: int
    longest_question_tokens: int
    # Request-level figures, including overhead. These are what the limits apply to.
    total_tokens: int
    pair_tokens: int
    n_questions: int
    unread_state_keys: tuple[str, ...]
    missing_state_keys: tuple[str, ...]

    @property
    def fits(self) -> bool:
        return self.total_tokens <= TOTAL_TOKEN_LIMIT and self.pair_tokens <= LONGEST_TOKEN_LIMIT

    def headroom(self) -> str:
        return (
            f"{self.total_tokens:,}/{TOTAL_TOKEN_LIMIT:,} total, "
            f"{self.pair_tokens:,}/{LONGEST_TOKEN_LIMIT:,} state+longest, "
            f"across {self.n_questions} questions"
        )


@dataclass
class DecisionState:
    """A named projection of agent context, built by code, for one hook point."""

    fields: dict[str, Any] = field(default_factory=dict)

    def set(self, key: str, value: Any) -> "DecisionState":
        self.fields[key] = value
        return self

    def as_payload(self) -> dict[str, Any]:
        return self.fields

    def inspect(self, battery) -> BudgetReport:
        """Measure this state against a battery without sending anything."""
        specs = list(battery)
        payloads = [{"i": s.instructions, "c": s.criteria} for s in specs]
        per_spec = [estimate_tokens(p) for p in payloads]
        longest = max(payloads, key=content_chars, default={})
        referenced = {root_of(p) for s in specs for p in s.reads}
        present = set(self.fields)
        return BudgetReport(
            state_tokens=estimate_tokens(self.fields),
            question_tokens=sum(per_spec),
            longest_question_tokens=max(per_spec, default=0),
            total_tokens=estimate_request(self.fields, *payloads),
            pair_tokens=estimate_request(self.fields, longest),
            n_questions=len(specs),
            # Only meaningful when specs declare `reads`; specs that declare none are
            # simply not counted as referencing anything.
            unread_state_keys=tuple(sorted(present - referenced)) if referenced else (),
            missing_state_keys=tuple(sorted(referenced - present)),
        )

    def validate(self, battery, *, strict_unread: bool = False) -> BudgetReport:
        """Raise unless this state and battery can be sent as one request.

        `strict_unread=True` also rejects state that no question reads. Off by default so
        a battery whose specs omit `reads` is not punished for it; on in the benchmark,
        where distractor weight is exactly what we are measuring.
        """
        r = self.inspect(battery)

        if r.missing_state_keys:
            raise KeyError(
                f"battery {battery.name!r} reads state keys that are not present: "
                f"{', '.join(r.missing_state_keys)}. Present: {', '.join(sorted(self.fields)) or '(none)'}"
            )

        if r.total_tokens > TOTAL_TOKEN_LIMIT:
            raise BudgetExceeded(
                f"battery {battery.name!r} needs ~{r.total_tokens:,} tokens, over the "
                f"{TOTAL_TOKEN_LIMIT:,} limit for state + all questions. "
                f"State is ~{r.state_tokens:,} of that across {len(self.fields)} fields "
                f"({', '.join(sorted(self.fields))}). Cut state before cutting questions: "
                f"questions are free, state is the distractor.",
                state_tokens=r.state_tokens,
                question_tokens=r.question_tokens,
                limit=TOTAL_TOKEN_LIMIT,
            )

        if r.pair_tokens > LONGEST_TOKEN_LIMIT:
            raise BudgetExceeded(
                f"battery {battery.name!r}: state (~{r.state_tokens:,}) plus its longest "
                f"question (~{r.longest_question_tokens:,}) comes to ~{r.pair_tokens:,} as a "
                f"request, over the {LONGEST_TOKEN_LIMIT:,} limit for state + longest question.",
                state_tokens=r.state_tokens,
                question_tokens=r.longest_question_tokens,
                limit=LONGEST_TOKEN_LIMIT,
            )

        if strict_unread and r.unread_state_keys:
            raise ValueError(
                f"battery {battery.name!r} is being sent state no question reads: "
                f"{', '.join(r.unread_state_keys)}. Unrelated detail costs accuracy "
                f"(jev-1.13 jaggedness §5); drop the field or add a question that uses it."
            )

        return r


def calibration_note(estimated: int, actual: int) -> str:
    """Compare our estimate against a response's reported `usage.input_tokens`.

    Recorded per call in the trace so CHARS_PER_TOKEN can be refit on real traffic
    instead of guessed at forever.
    """
    if actual <= 0:
        return "no usage reported"
    ratio = estimated / actual
    verdict = "pessimistic (safe)" if ratio >= 1.0 else "OPTIMISTIC — under-estimating, tighten CHARS_PER_TOKEN"
    return f"estimated {estimated:,} vs actual {actual:,} ({ratio:.2f}x, {verdict})"
