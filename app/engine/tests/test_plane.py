"""The two structural invariants: state stays small, and one event costs one request."""

from __future__ import annotations

import pytest

from decision_plane import (
    TURN_START,
    Battery,
    BudgetExceeded,
    DecisionPlane,
    DecisionState,
    FakeTransport,
    Policy,
    QuestionSpec,
    default_plane,
    project_turn_start,
)
from decision_plane.state import LONGEST_TOKEN_LIMIT, TOTAL_TOKEN_LIMIT

ROSTER = {"a": "Does the A thing", "b": "Does the B thing"}


def q(qid: str, instructions: str = "Is `doc` about cats?") -> QuestionSpec:
    return QuestionSpec(qid, "noul", instructions, reads=("doc",))


# --- one event, one request ----------------------------------------------------------


def test_many_policies_on_one_event_still_cost_one_request():
    """The whole architecture rests on this: policies are free, round trips are not."""
    t = FakeTransport()
    plane = DecisionPlane(t)
    for i in range(5):
        plane.register(
            Policy(
                name=f"p{i}",
                event="e",
                questions=lambda _s, i=i: [q(f"p{i}_q{j}") for j in range(4)],
                decide=lambda a, _s, i=i: a.number(f"p{i}_q0"),
            )
        )

    ev = plane.evaluate("e", DecisionState({"doc": "about cats"}))

    assert len(t.calls) == 1, "five policies must not become five requests"
    assert len(t.calls[0]["questions"]) == 20
    assert len(ev.decisions) == 5


def test_policies_sharing_an_identical_question_ask_it_once():
    t = FakeTransport()
    plane = DecisionPlane(t)
    plane.register(Policy("one", "e", lambda _s: [q("shared")], lambda a, _s: a.number("shared")))
    plane.register(Policy("two", "e", lambda _s: [q("shared")], lambda a, _s: a.number("shared")))

    ev = plane.evaluate("e", DecisionState({"doc": "x"}))

    assert len(t.calls[0]["questions"]) == 1
    assert ev["one"] == ev["two"]


def test_two_policies_defining_one_id_differently_is_an_error():
    """Silently merging these would make one policy answer the other's question."""
    plane = DecisionPlane(FakeTransport())
    plane.register(Policy("one", "e", lambda _s: [q("id", "Is `doc` about cats?")], lambda a, _s: None))
    plane.register(Policy("two", "e", lambda _s: [q("id", "Is `doc` about dogs?")], lambda a, _s: None))

    with pytest.raises(ValueError, match="disagree on question"):
        plane.evaluate("e", DecisionState({"doc": "x"}))


def test_an_unregistered_event_names_the_ones_that_exist():
    plane = default_plane(FakeTransport())
    with pytest.raises(LookupError, match="turn_start"):
        plane.evaluate("before_completion", DecisionState({}))


def test_the_shipped_plane_registers_two_events_and_no_more():
    """Two because two demonstrates the thesis — not because the abstraction has two."""
    plane = default_plane(FakeTransport())
    assert plane.events == ["tool_result", "turn_start"]


# --- budget: fail loudly, never truncate ---------------------------------------------


def test_oversized_state_raises_instead_of_being_truncated():
    """A truncated state produces a confident answer about text the model never saw."""
    state = DecisionState({"doc": "word " * 200_000})
    with pytest.raises(BudgetExceeded) as e:
        state.validate(Battery("b", [q("only")]))
    assert e.value.limit == TOTAL_TOKEN_LIMIT
    assert "Cut state before cutting questions" in str(e.value)


def test_the_state_plus_longest_question_limit_is_enforced_separately():
    """A state that fits the 64k total can still break the 32k state+question pair."""
    state = DecisionState({"doc": "word " * 25_000})
    battery = Battery("b", [q("only")])
    report = state.inspect(battery)
    assert report.total_tokens <= TOTAL_TOKEN_LIMIT
    assert report.pair_tokens > LONGEST_TOKEN_LIMIT
    with pytest.raises(BudgetExceeded) as e:
        state.validate(battery)
    assert e.value.limit == LONGEST_TOKEN_LIMIT


def test_a_question_reading_absent_state_fails_before_the_call():
    state = DecisionState({"other": "x"})
    with pytest.raises(KeyError, match="doc"):
        state.validate(Battery("b", [q("only")]))


def test_strict_mode_rejects_state_nothing_asks_about():
    """Unread state is pure distractor weight — jev-1.13 jaggedness §5."""
    state = DecisionState({"doc": "x", "unused_transcript": "y" * 500})
    battery = Battery("b", [q("only")])
    state.validate(battery)  # permissive by default
    with pytest.raises(ValueError, match="unused_transcript"):
        state.validate(battery, strict_unread=True)


def test_the_real_turn_start_projection_reads_everything_it_sends():
    """The shipped projection must survive its own strict check."""
    plane = DecisionPlane(FakeTransport(), strict_unread=True)
    from decision_plane import turn_start_policy

    plane.register(turn_start_policy())
    ev = plane.evaluate(
        TURN_START,
        project_turn_start(
            user_message="Draft the release notes.",
            roster=ROSTER,
            recent=["Shipped v2.1"],
            environment={"cwd": "/repo"},
            candidates=[{"id": "c0", "text": "v2.1 fixed the retry bug."}],
        ),
    )
    assert ev.only.route
