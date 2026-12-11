"""Judgment specs: what we ask Jev, as pure data.

A spec carries no vendor types. `batch.py` converts specs into SDK question objects at
call time, so a battery can be serialized, diffed in review, and replayed from a fixture
without importing anything from TypeSafe.

Every spec here is written to the `jev-1.13` jaggedness rules:

- one narrow judgment per question, stated literally
- boundary cases live in `criteria`, not in the reader's head
- state is referenced by backticked path, so the model is not asked to hunt
- no arithmetic, no counting, no date ordering, no property-of-a-property

See https://docs.typesafe.ai/model-jaggedness/jev-1.13.md
"""

from __future__ import annotations

import json

from dataclasses import dataclass, field
from typing import Literal

Kind = Literal["noul", "choice", "score"]


@dataclass(frozen=True)
class Gate:
    """When a spec is only worth *reading* if another answer came back a certain way.

    Gated questions are still **sent**. An extra question costs some input tokens and
    barely any latency, where a second round trip costs a whole call — so asking
    speculatively and discarding is the cheaper trade by a wide margin. The gate governs
    what the policy layer reads, never what the batch contains.

    See https://docs.typesafe.ai/patterns/fan-out.md
    """

    question: str
    equals: str | None = None
    at_least: float | None = None

    def passes(self, answers: "AnswerView") -> bool:
        if self.equals is not None:
            return answers.choice(self.question) == self.equals
        if self.at_least is not None:
            return answers.number(self.question) >= self.at_least
        raise ValueError(f"Gate on {self.question!r} sets neither `equals` nor `at_least`")


@dataclass(frozen=True)
class QuestionSpec:
    """One atomic judgment.

    `criteria` shape follows the primitive:
      noul   -> {"true": ..., "false": ...} or None
      choice -> {option: description_or_None, ...}   (>=2 entries)
      score  -> [level0, level1, ...]                (>=2 levels, ordered low to high)
    """

    id: str
    kind: Kind
    instructions: str
    criteria: dict[str, str | None] | list[str] | None = None
    gate: Gate | None = None
    # Documentation only: which state paths this question reads. Used by `state.py` to
    # warn when a battery is being sent state that nothing asks about (context rot) and
    # when a question references state that is missing.
    reads: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.kind == "choice":
            if not isinstance(self.criteria, dict) or len(self.criteria) < 2:
                raise ValueError(f"choice {self.id!r} needs a criteria dict of >=2 options")
        elif self.kind == "score":
            if not isinstance(self.criteria, list) or len(self.criteria) < 2:
                raise ValueError(f"score {self.id!r} needs an ordered list of >=2 levels")
        elif self.kind == "noul":
            if self.criteria is not None and set(self.criteria) - {"true", "false"}:
                raise ValueError(f"noul {self.id!r} criteria may only set 'true'/'false'")
        else:
            raise ValueError(f"unknown kind {self.kind!r} for {self.id!r}")

        # Pure data, enforced (F-017). A spec is a wire object: `to_wire()` sends it, so
        # anything that is not JSON-serializable here fails at the transport instead — far
        # from the line that smuggled it in. A callable is the realistic case: it constructs
        # happily and `json.dumps` raises only when the request is being built.
        if self.gate is not None and not isinstance(self.gate, Gate):
            raise ValueError(
                f"{self.id!r}: `gate` must be a Gate or None, not {type(self.gate).__name__}"
            )
        try:
            json.dumps(
                {
                    "id": self.id,
                    "kind": self.kind,
                    "instructions": self.instructions,
                    "criteria": self.criteria,
                    "reads": list(self.reads),
                    "gate": None
                    if self.gate is None
                    else {
                        "question": self.gate.question,
                        "equals": self.gate.equals,
                        "at_least": self.gate.at_least,
                    },
                }
            )
        except TypeError as exc:
            raise ValueError(
                f"{self.id!r} is not pure data ({exc}). A QuestionSpec is a wire object — code "
                "supplies facts, Jev judges their meaning, and a spec never carries a callable."
            ) from exc


class AnswerView:
    """Uniform read access over a batch's answers, whatever primitive produced them.

    Jev returns confidence on Choice and Score but **not** on Noul, where the returned
    value *is* the probability. `confidence()` reflects that honestly rather than
    inventing a number for nouls.

    See https://docs.typesafe.ai/confidence.md
    """

    def __init__(self, raw: dict[str, dict]) -> None:
        self._raw = raw

    def __contains__(self, qid: str) -> bool:
        return qid in self._raw

    def __len__(self) -> int:
        return len(self._raw)

    def ids(self) -> list[str]:
        return sorted(self._raw)

    def to_dict(self) -> dict[str, dict]:
        """Every answer, as the documented wire shape. What a trace stores."""
        return {k: dict(v) for k, v in self._raw.items()}

    def raw(self, qid: str) -> dict:
        try:
            return self._raw[qid]
        except KeyError:
            raise KeyError(f"no answer for question {qid!r}; asked: {sorted(self._raw)}") from None

    def choice(self, qid: str) -> str:
        a = self.raw(qid)
        if a["type"] != "choice":
            raise TypeError(f"{qid!r} is a {a['type']}, not a choice")
        return a["choice"]

    def number(self, qid: str) -> float:
        """The comparable scalar: noul probability, or score expectation."""
        a = self.raw(qid)
        if a["type"] == "noul":
            return float(a["noul"])
        if a["type"] == "score":
            return float(a["score"])
        raise TypeError(f"{qid!r} is a choice; use .choice() or .probability()")

    def probability(self, qid: str, option: str) -> float:
        """Probability mass on one option/level. Sums to 1 across a question.

        Unknown options raise. A noul has exactly two outcomes, so returning `1 - p` for
        anything that is not "true" would hand back a plausible number for a typo — and a
        confident wrong number is worse here than an exception.
        """
        a = self.raw(qid)
        if a["type"] == "noul":
            if option not in ("true", "false"):
                raise KeyError(
                    f"noul {qid!r} has outcomes 'true'/'false', not {option!r}"
                )
            p = float(a["noul"])
            return p if option == "true" else 1.0 - p
        try:
            return float(a["probabilities"][option])
        except KeyError:
            raise KeyError(
                f"{qid!r} has no option {option!r}; it has: "
                f"{', '.join(sorted(a['probabilities']))}"
            ) from None

    def confidence(self, qid: str) -> float | None:
        """None for nouls, which carry no confidence by design."""
        return self.raw(qid).get("confidence")

    def ranked(self, qid: str) -> list[tuple[str, float]]:
        """Options high to low. The basis for shortlisting without a second call."""
        a = self.raw(qid)
        if a["type"] == "noul":
            p = float(a["noul"])
            return sorted([("true", p), ("false", 1.0 - p)], key=lambda kv: -kv[1])
        return sorted(a["probabilities"].items(), key=lambda kv: -kv[1])

    def gate_open(self, gate: Gate | None) -> bool:
        return True if gate is None else gate.passes(self)


@dataclass
class Battery:
    """The full set of questions fired at one hook point, as one request."""

    name: str
    specs: list[QuestionSpec] = field(default_factory=list)

    def __post_init__(self) -> None:
        seen: set[str] = set()
        for s in self.specs:
            if s.id in seen:
                raise ValueError(f"duplicate question id {s.id!r} in battery {self.name!r}")
            seen.add(s.id)
        by_id = {s.id: s for s in self.specs}
        for s in self.specs:
            if s.gate and s.gate.question not in by_id:
                raise ValueError(
                    f"{s.id!r} is gated on {s.gate.question!r}, which is not in battery {self.name!r}"
                )

    def __len__(self) -> int:
        return len(self.specs)

    def __iter__(self):
        return iter(self.specs)

    def extend(self, specs: list[QuestionSpec]) -> "Battery":
        return Battery(self.name, [*self.specs, *specs])
