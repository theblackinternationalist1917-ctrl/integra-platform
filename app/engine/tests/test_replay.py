"""The recorded-fixture contract, end to end (audit F-003).

Two properties were asserted in prose and pinned by nothing:

* `docs/PLAN.md` Part 4 — *"Replay determinism: same fixture in → identical `Decision`
  out."* No test replayed one fixture twice and compared the decisions, so a replay that
  returned varying-but-valid answers would have left every test green.
* `docs/PLAN.md:388` — *"assert `failure_class` is **not read** when `satisfies != \"error\"`,
  and that it was still **sent**."* The "not read" half existed, over a hand-built
  `AnswerView`; nothing asserted the outgoing request carried the gated questions.

The gate is a **read** boundary, never a send boundary. Gated questions go out with every
request and are only read once their premise holds, because a second round trip costs far
more than asking speculatively does (see `questions.Gate` and `specs/post_tool`). These
tests pin both halves against a recorded fixture — the request the fixture served — and
against the wire the plane actually writes.
"""

from __future__ import annotations

from pathlib import Path

from decision_plane import (
    TOOL_RESULT,
    DecisionPlane,
    FakeTransport,
    ReplayTransport,
    TraceWriter,
    project_tool_result,
    read_fixture,
    tool_result_policy,
)
from decision_plane.policy import decide_post_tool
from decision_plane.questions import AnswerView
from decision_plane.specs import post_tool as pt
from decision_plane.trace import read_jsonl

FIXTURES = Path(__file__).parent / "fixtures"
TRIAGE = FIXTURES / "triage.json"

#: The questions the tool-result battery gates on `satisfies == "error"`, named from
#: `docs/PLAN.md` Part 2 — six significance nouls plus the taxonomy `Choice`.
#:
#: Hand-listed on purpose. An expectation derived *only* from `specs.post_tool.build()`
#: could never fail when `build()` loses a question: the derived set would shrink with it.
#: This is the contract the wire has to carry, so it is written down independently and
#: then checked against both the battery and the request.
PINNED_GATED: frozenset[str] = frozenset(
    {
        "retry_unchanged_helps",
        "needs_different_args",
        "wrong_tool",
        "needs_person",
        "needs_reasoning",
        "actually_succeeded",
        "failure_class",
    }
)


def gated_in_battery() -> frozenset[str]:
    """The gated ids the shipped battery actually defines."""
    return frozenset(s.id for s in pt.build() if s.gate is not None)


def recorded_verdict(choice: str) -> tuple[dict, dict, dict]:
    """A `(state, questions, answers)` triple from a request Jev answered `choice`.

    Reading the fixture's own `request` is the point: `ReplayTransport` keys on a
    fingerprint of `(state, questions, model)`, so this is exactly the request that was
    served, and it is still the request the plane will send.
    """
    for entry in read_fixture(TRIAGE).values():
        answers = entry["answers"]
        if answers.get("satisfies", {}).get("choice") == choice:
            return entry["request"]["state"], entry["request"]["questions"], answers
    raise AssertionError(f"no recorded request answered satisfies={choice!r} in {TRIAGE.name}")


class CapturingReplay(ReplayTransport):
    """`ReplayTransport` that remembers what went out — the house `t.calls` pattern.

    `ReplayTransport` itself only reads. The assertion F-003 asks for is about the
    *outgoing request*, so the test has to watch the wire.
    """

    def __init__(self, path: str | Path) -> None:
        super().__init__(path)
        self.calls: list[dict] = []

    def send(self, state: dict, questions: dict, model: str):
        self.calls.append({"state": state, "questions": questions, "model": model})
        return super().send(state, questions, model)


def replayed(path: Path, sink: TraceWriter | None = None):
    """A plane that replays `path`, plus the transport so the test can see the wire."""
    transport = CapturingReplay(path)
    plane = DecisionPlane(transport, on_trace=sink).register(tool_result_policy())
    return plane, transport


# --- replay determinism: same fixture in, identical Decision out -----------------------


def test_replaying_one_fixture_twice_yields_identical_decisions(tmp_path):
    """PLAN Part 4's replay-determinism clause, which nothing pinned before this."""
    state, _questions, _answers = recorded_verdict("error")
    sink = TraceWriter(tmp_path / "run.jsonl")
    plane, _t = replayed(TRIAGE, sink)

    first = plane.evaluate(TOOL_RESULT, state)
    second = plane.evaluate(TOOL_RESULT, state)

    assert first.decisions == second.decisions, "the same fixture must decide the same way"
    assert first.only == second.only
    assert first.questions == second.questions, "including the request itself"

    # And the determinism is visible in the artifact a claim would rest on, not just here.
    rows = read_jsonl(sink.path)
    assert [r["seq"] for r in rows] == [1, 2]
    assert rows[0]["decisions"] == rows[1]["decisions"]
    assert rows[0]["state_hash"] == rows[1]["state_hash"]


def test_the_replayed_decision_is_the_one_the_recorded_answers_imply():
    """The replay path must actually *drive* the policy, not merely not crash.

    Comparing a call to itself is a weak oracle. This cross-checks the end-to-end replay
    against the same pure `decide` run over the fixture's own recorded answers, so a
    replay that served a different (or mutated) answer set would fail here.
    """
    state, _questions, answers = recorded_verdict("error")
    plane, _t = replayed(TRIAGE)

    replayed_decision = plane.evaluate(TOOL_RESULT, state).only
    direct = decide_post_tool(AnswerView(answers), facts=state["result"])

    assert replayed_decision == direct


# --- the gate is a read boundary, not a send boundary ---------------------------------


def test_the_battery_defines_exactly_the_pinned_gated_questions():
    """The contract first: these seven, gated on `satisfies == "error"`, and no others."""
    assert gated_in_battery() == PINNED_GATED
    assert all(s.gate is not None and s.gate.question == "satisfies" for s in pt.build() if s.id in PINNED_GATED)


def test_every_gated_failure_question_is_on_the_wire_on_every_request():
    """PLAN:388's *"still sent"* half, instrumented where it cannot be fudged.

    Every gated question must be in the outgoing request map. Asserted over
    `FakeTransport`, which records the wire unconditionally with no fixture fingerprint to
    hide behind — so dropping one of the pinned questions from the battery fails here with
    an assertion. A live caller gets the same guarantee: a missing question would mean a
    second round trip, the one cost this design exists to avoid.
    """
    t = FakeTransport()
    plane = DecisionPlane(t).register(tool_result_policy())
    plane.evaluate(
        TOOL_RESULT,
        project_tool_result(
            intent="check the build",
            tool="shell",
            args={"cmd": "make"},
            result=pt.digest("boom", "", exit_code=1),
        ),
    )

    assert len(t.calls) == 1, "one event is one request, gated questions included"
    assert PINNED_GATED <= set(t.calls[0]["questions"])


def test_the_gated_answers_are_not_read_when_the_verdict_is_not_an_error():
    """The other half of PLAN:388 — sent, and *not read*, on a non-error verdict.

    Sending speculatively is the trade: an extra question is a few input tokens, a second
    round trip is a whole call. So the request must carry them even though the decision
    must ignore them.
    """
    state, recorded_questions, _answers = recorded_verdict("satisfies")
    plane, transport = replayed(TRIAGE)

    ev = plane.evaluate(TOOL_RESULT, state)

    sent = transport.calls[0]["questions"]
    assert len(transport.calls) == 1, "one event is one request"
    assert PINNED_GATED <= set(sent), "gated questions are sent, not fetched later"
    assert set(sent) == set(recorded_questions), "the same battery the fixture was recorded against"

    # ...and none of them was read: the premise `satisfies == "error"` did not hold.
    assert ev.only.verdict != "error"
    assert ev.only.failure_class is None, "a gated answer was read on a non-error verdict"
    assert not any("taxonomy says" in r for r in ev.only.reasons), "failure_class influenced the routing"


def test_the_same_gated_answers_are_read_when_the_verdict_is_an_error():
    """The other side of the gate: sent *and* read once the premise holds.

    Without this, a battery that always discarded the gated answers would pass the test
    above while the failure-triage result quietly stopped reading anything.
    """
    state, _questions, _answers = recorded_verdict("error")
    plane, transport = replayed(TRIAGE)

    ev = plane.evaluate(TOOL_RESULT, state)

    assert PINNED_GATED <= set(transport.calls[0]["questions"])
    assert ev.only.verdict == "error"
    assert ev.only.failure_class is not None, "the gate opened; failure_class must be read"
