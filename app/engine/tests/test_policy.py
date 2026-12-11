"""Policy is pure: answers and facts in, decisions out. No network, no key, no model.

These tests are table-driven over hand-built answers rather than recorded ones, because
what is under test is *our* composition logic, not Jev. Recorded fixtures test the call;
these test what we do with it.
"""

from __future__ import annotations

import pytest

from decision_plane.policy import THRESHOLDS, decide_post_tool, decide_pre_turn
from decision_plane.questions import AnswerView
from decision_plane.specs import post_tool as pt


def noul(p: float) -> dict:
    return {"type": "noul", "noul": p}


def choice(pick: str, conf: float = 0.9, others: tuple[str, ...] = ()) -> dict:
    rest = {o: round((1 - conf) / max(len(others), 1), 4) for o in others}
    return {"type": "choice", "choice": pick, "probabilities": {pick: conf, **rest}, "confidence": conf}


def score(value: float, conf: float = 0.8) -> dict:
    return {"type": "score", "score": value, "probabilities": {"0": 0.2, "1": 0.8},
            "legend": {"0": "low", "1": "high"}, "confidence": conf}


def tool_answers(**over) -> AnswerView:
    """A satisfied, unremarkable tool result; override individual judgments per test."""
    base = {
        "satisfies": choice("satisfies", 0.9, ("error",)),
        "needs_more_info": noul(0.1),
        "side_effect_unexpected": noul(0.05),
        "actually_succeeded": noul(0.1),
        "needs_person": noul(0.1),
        "wrong_tool": noul(0.1),
        "needs_different_args": noul(0.1),
        "retry_unchanged_helps": noul(0.1),
        "needs_reasoning": noul(0.1),
        "failure_class": choice("transient", 0.8, ("bad_arguments",)),
    }
    return AnswerView({**base, **over})


def turn_answers(**over) -> AnswerView:
    base = {
        "acts_on_user_data": noul(0.9),
        "needs_written_procedure": noul(0.8),
        "is_conversational": noul(0.05),
        "route": choice("single_tool", 0.85, ("multi_step",)),
        "difficulty": score(0.5),
        "needs_isolation": noul(0.1),
        "precondition_met": noul(0.9),
        "skill": choice("pptx-author", 0.7, ("none",)),
    }
    return AnswerView({**base, **over})


# --- the rule that code, not the model, enforces -------------------------------------


def test_retry_exhaustion_overrules_a_confident_transient_judgment():
    """Three identical attempts have failed. No judgment may authorise a fourth."""
    a = tool_answers(satisfies=choice("error", 0.95), retry_unchanged_helps=noul(0.99))

    fresh = decide_post_tool(a, facts={"retry_count": 0})
    assert fresh.action == pt.RETRY_SAME

    exhausted = decide_post_tool(a, facts={"retry_count": THRESHOLDS["max_same_retries"]})
    assert exhausted.action == pt.ESCALATE
    assert "identical attempts" in " ".join(exhausted.reasons)


def test_unexpected_side_effect_blocks_every_automatic_retry():
    """Something already changed that nobody asked for. Never retry into that."""
    a = tool_answers(
        satisfies=choice("error", 0.9),
        side_effect_unexpected=noul(0.95),
        retry_unchanged_helps=noul(0.99),
        needs_different_args=noul(0.99),
    )
    d = decide_post_tool(a, facts={"retry_count": 0})
    assert d.action == pt.ASK_USER
    assert d.side_effect_flagged


def test_an_empty_result_is_an_answer_not_a_failure():
    a = tool_answers(satisfies=choice("error", 0.8), actually_succeeded=noul(0.9), failure_class=choice("found_nothing", 0.9))
    d = decide_post_tool(a, facts={})
    assert d.accepted and d.verdict == "empty"


# --- gating: speculative questions are sent, but only read when their premise holds ---


def test_failure_questions_are_not_read_when_the_call_succeeded():
    """Absurd failure answers must not leak into a successful result's decision.

    This checks the *consequence*; the read boundary itself is pinned by
    `test_the_gated_failure_answers_are_never_read_on_a_satisfied_result` below, because an
    implementation that eagerly read every gated answer and discarded it would keep this test
    green (F-017).
    """
    a = tool_answers(
        satisfies=choice("satisfies", 0.95),
        wrong_tool=noul(0.99),
        needs_person=noul(0.99),
        actually_succeeded=noul(0.99),
    )
    d = decide_post_tool(a, facts={})
    assert d.accepted
    assert d.failure_class is None, "gated questions were read despite a satisfied result"


def test_a_clean_exit_does_not_override_uncertain_semantics():
    """Q16 was fitted on new dev lint cases, not the held-out ``h_clean_lint`` row."""
    a = tool_answers(satisfies=choice("satisfies", 0.42))
    clean = {
        "exit_code": 0, "exception_type": None, "http_status": None,
    }
    assert not decide_post_tool(a, facts=clean).accepted
    assert "below the bar" in " ".join(decide_post_tool(a, facts=clean).reasons)
    assert decide_post_tool(a, facts={**clean, "exit_code": 1}).action == pt.ESCALATE


def test_disagreement_between_independent_reads_is_surfaced():
    """The taxonomy Choice and the significance nouls are two reads of one event."""
    a = tool_answers(
        satisfies=choice("error", 0.9),
        wrong_tool=noul(0.95),                       # implies wrong_tool
        failure_class=choice("transient", 0.8),      # says otherwise
    )
    d = decide_post_tool(a, facts={})
    assert d.disputed
    assert d.action == pt.ESCALATE, "conflicting diagnoses must not choose a recovery"


@pytest.mark.parametrize(
    "fired,expected",
    [
        ("needs_person", pt.ASK_USER),
        ("wrong_tool", pt.DIFFERENT_TOOL),
        ("needs_different_args", pt.RETRY_NEW_ARGS),
        ("retry_unchanged_helps", pt.RETRY_SAME),
        ("needs_reasoning", pt.ESCALATE),
    ],
)
def test_each_significance_judgment_routes_where_it_should(fired, expected):
    a = tool_answers(satisfies=choice("error", 0.9), failure_class=choice({"wrong_tool": "wrong_tool", "needs_different_args": "bad_arguments"}.get(fired, "transient"), .9), **{fired: noul(0.95)})
    assert decide_post_tool(a, facts={"retry_count": 0}).action == expected


def test_an_ambiguous_failure_is_handed_up_rather_than_abandoned():
    """No diagnosis leads. Escalating can still recover; aborting cannot."""
    a = tool_answers(satisfies=choice("error", 0.9))  # every significance noul low
    d = decide_post_tool(a, facts={})
    assert d.action == pt.ESCALATE
    assert "no diagnosis leads" in " ".join(d.reasons)


def test_a_clear_leader_wins_even_below_an_absolute_bar():
    """The signal is which diagnosis leads and by how much, not a fixed cutoff.

    Measured on live judgments: a rate-limit failure scored retry_unchanged_helps at
    0.58 with its nearest rival at 0.24. An absolute 0.60 threshold discarded a reading
    that was ahead more than two to one.
    """
    a = tool_answers(
        satisfies=choice("error", 1.0),
        retry_unchanged_helps=noul(0.58),
        needs_reasoning=noul(0.24),
    )
    assert decide_post_tool(a, facts={"retry_count": 0}).action == pt.RETRY_SAME


def test_a_cluster_of_similar_diagnoses_is_treated_as_ambiguous():
    """Three readings within a hair of each other is not a decision."""
    a = tool_answers(
        satisfies=choice("error", 0.9),
        wrong_tool=noul(0.52),
        needs_different_args=noul(0.50),
        retry_unchanged_helps=noul(0.48),
    )
    assert decide_post_tool(a, facts={}).action == pt.ESCALATE


def test_a_correct_empty_result_is_accepted_not_recovered_from():
    """`empty` exists so a no-match has somewhere to go besides a wrong box."""
    a = tool_answers(satisfies=choice("empty", 0.7))
    d = decide_post_tool(a, facts={})
    assert d.accepted and d.failure_class is None


# --- turn start ----------------------------------------------------------------------


def test_the_gate_suppresses_a_skill_on_a_conversational_turn():
    """A confident skill pick is still dropped when the turn does not call for one."""
    a = turn_answers(
        acts_on_user_data=noul(0.05),
        needs_written_procedure=noul(0.05),
        is_conversational=noul(0.95),
        skill=choice("pptx-author", 0.95),
    )
    d = decide_pre_turn(a)
    assert d.skill is None
    assert "does not call for one" in " ".join(d.reasons)


def test_an_uncertain_pick_over_a_large_roster_is_dropped():
    a = turn_answers(skill=choice("pptx-author", 0.10, ("pptx-edit", "pdf-extract")))
    assert decide_pre_turn(a).skill is None


def test_explicit_none_is_honoured():
    a = turn_answers(skill=choice("none", 0.8))
    assert decide_pre_turn(a).skill is None


def test_uncertain_routing_escalates_even_when_the_task_looks_easy():
    a = turn_answers(route=choice("single_tool", 0.2, ("multi_step", "direct_answer")),
                     difficulty=score(0.1))
    d = decide_pre_turn(a)
    assert d.escalate and "routing itself is uncertain" in " ".join(d.reasons)


def test_a_passage_that_reads_as_an_instruction_is_quarantined_even_if_relevant():
    a = turn_answers(**{
        "ctx_0_relevant": noul(0.99),
        "ctx_0_instructs": noul(0.95),
        "ctx_1_relevant": noul(0.9),
        "ctx_1_instructs": noul(0.02),
    })
    d = decide_pre_turn(a, n_candidates=2)
    assert d.quarantined_context == [0]
    assert d.keep_context == [1]


def test_thresholds_are_injectable_without_touching_questions():
    """Policy is tunable as data — no prompt is reworded to change behaviour."""
    a = turn_answers(skill=choice("pptx-author", 0.30))
    assert decide_pre_turn(a, t={"skill_min_confidence": 0.20}).skill == "pptx-author"
    assert decide_pre_turn(a, t={"skill_min_confidence": 0.40}).skill is None


# --- Q23: a satisfying result is not a reason to abandon the tool --------------------


def _clean_exit(**over) -> dict:
    """The facts `digest()` records for a call that ran and exited cleanly."""
    return {"exit_code": 0, "exception_type": None, "http_status": None,
            "retry_count": 0, **over}


def test_a_satisfying_result_that_needs_more_work_is_still_accepted():
    """Reproduces M4 task-019, which misfired on all four provider x run combinations.

    `read_file` ran, exited clean, returned 28 characters, and Jev said the output
    satisfied the intent. Because the answer was not *wholly* contained in those 28
    characters, `needs_more_info` was true — and the plane told the model "this tool
    cannot do what was asked, however it is called".

    `needs_more_info` is the normal mid-task condition. It is not a verdict on the tool.
    """
    a = tool_answers(
        satisfies=choice("satisfies", 0.75, ("partial", "unrelated")),
        needs_more_info=noul(0.9),
    )
    d = decide_post_tool(a, facts=_clean_exit())
    assert d.action == "accept", "a successful call was routed away from its own tool"
    assert d.needs_more_info, "the signal must survive on the decision for the host to use"


def test_only_an_unrelated_result_justifies_swapping_the_tool():
    """`different_tool` tells the model the tool is wrong however it is called.

    That claim is only true when the call returned a real result about something else.
    """
    swapped = decide_post_tool(
        tool_answers(satisfies=choice("unrelated", 0.9)), facts=_clean_exit()
    )
    assert swapped.action == pt.DIFFERENT_TOOL

    for verdict in ("satisfies", "partial", "empty"):
        d = decide_post_tool(
            tool_answers(satisfies=choice(verdict, 0.9), needs_more_info=noul(0.95)),
            facts=_clean_exit(),
        )
        assert d.action != pt.DIFFERENT_TOOL, (
            f"{verdict!r} with needs_more_info was routed to a different tool"
        )


def test_a_partial_result_still_retries_with_new_arguments():
    d = decide_post_tool(
        tool_answers(satisfies=choice("partial", 0.9), needs_more_info=noul(0.9)),
        facts=_clean_exit(),
    )
    assert d.action == pt.RETRY_NEW_ARGS


def test_a_wide_margin_among_low_values_is_not_a_decision():
    """The floor is what stops this, not the margin: 0.30 leads 0.02 fifteen to one.

    Pinned because deleting the floor used to leave the whole suite green: the comment
    above the constant described a pure margin rule that the code did not implement, and
    no test read either threshold.
    """
    a = tool_answers(
        satisfies=choice("error", 1.0),
        retry_unchanged_helps=noul(0.30),
        needs_reasoning=noul(0.02),
        wrong_tool=noul(0.02),
        needs_different_args=noul(0.02),
    )
    assert 0.30 < THRESHOLDS["signal_floor"], "this case only means something below the floor"
    assert 0.30 - 0.02 >= THRESHOLDS["signal_margin"], "the margin is met; the floor is what blocks"
    assert decide_post_tool(a, facts={"retry_count": 0}).action == pt.ESCALATE


def test_a_leader_inside_the_margin_of_its_rival_is_not_a_decision():
    """Clear of the floor, not clear of the field.

    The rival has to be a *competing diagnosis*: `needs_reasoning` is a separate signal
    (read at its own threshold below), not a member of the ranked set, so naming it as the
    runner-up silently tests nothing about the margin.
    """
    a = tool_answers(
        satisfies=choice("error", 1.0),
        retry_unchanged_helps=noul(0.50),
        wrong_tool=noul(0.45),
        needs_reasoning=noul(0.10),
    )
    assert 0.50 >= THRESHOLDS["signal_floor"], "this case needs a leader clear of the floor"
    assert 0.50 - 0.45 < THRESHOLDS["signal_margin"], "the margin is what blocks this"
    assert 0.10 < THRESHOLDS["needs_reasoning"], "the other route to escalate must stay closed"
    d = decide_post_tool(a, facts={"retry_count": 0})
    assert d.action == pt.ESCALATE
    assert "no diagnosis leads" in " ".join(d.reasons), d.reasons


def test_the_clean_exit_hatch_requires_what_the_host_calls_success():
    """Q16 accepts a clean exit -- not a call the host rejected (F-019).

    `RawResult.ok` is `exit_code in (0, None) and not stderr and status < 400`. The hatch
    checked the first and the third and ignored stderr, so an exit-0 call that wrote
    "fatal: operation failed" to stderr was accepted at diffuse confidence with a reason
    byte-identical to a genuinely clean run's.
    """
    a = tool_answers(satisfies=choice("satisfies", 0.42))
    clean = {"exit_code": 0, "exception_type": None, "http_status": None, "stderr_present": False}
    accepted = decide_post_tool(a, facts=clean)
    assert not accepted.accepted and accepted.action == pt.ESCALATE
    assert 0.42 < THRESHOLDS["accept_min_confidence"], "the hatch is what decides here"

    for label, facts in (
        ("stderr present", {**clean, "stderr_present": True}),
        ("nonzero exit", {**clean, "exit_code": 1}),
        ("exception", {**clean, "exception_type": "RuntimeError"}),
        ("http 500", {**clean, "http_status": 500}),
    ):
        assert decide_post_tool(a, facts=facts).action == pt.ESCALATE, f"{label} slipped through"


class _Recording(AnswerView):
    """An `AnswerView` that remembers which questions were read.

    Every accessor (`choice`, `number`, `probability`) funnels through `raw()`, so recording
    there catches a read however it was made.
    """

    def __init__(self, raw):
        super().__init__(raw)
        self.read = set()

    def raw(self, qid):
        self.read.add(qid)
        return super().raw(qid)


def test_the_gated_failure_answers_are_never_read_on_a_satisfied_result():
    """The read boundary itself, not its consequence (F-017).

    A satisfied result must not touch a failure-gated answer. Asserting the decision (as the
    test above does) cannot see a read that was performed and discarded, so this watches the
    reads.
    """
    from decision_plane import hooks

    battery = hooks.tool_result_policy().questions(
        {"intent": "i", "tool": "t", "args": {}, "result": {}}
    )
    gated = {spec.id for spec in battery if spec.gate is not None}
    assert gated, "no gated questions in the battery — this test would prove nothing"

    a = _Recording(
        tool_answers(
            satisfies=choice("satisfies", 0.95),
            wrong_tool=noul(0.99),
            needs_person=noul(0.99),
            actually_succeeded=noul(0.99),
        ).to_dict()
    )
    assert decide_post_tool(a, facts={}).accepted
    assert not (a.read & gated), f"read a gated answer anyway: {sorted(a.read & gated)}"


def test_a_gated_question_is_read_when_its_premise_holds():
    """The other direction, so the test above cannot pass by reading nothing at all."""
    from decision_plane import hooks

    battery = hooks.tool_result_policy().questions(
        {"intent": "i", "tool": "t", "args": {}, "result": {}}
    )
    gated = {spec.id for spec in battery if spec.gate is not None}
    a = _Recording(tool_answers(satisfies=choice("error", 0.9)).to_dict())
    decide_post_tool(a, facts={"retry_count": 0})
    assert a.read & gated, "a failed result read no gated answer at all"


def test_a_spec_that_carries_a_callable_is_refused_at_construction():
    """A spec is a wire object; a callable must fail here, not at the transport (F-017)."""
    from decision_plane.questions import QuestionSpec

    # a callable where a Gate belongs
    with pytest.raises(ValueError, match="must be a Gate"):
        QuestionSpec("x", "noul", "Did it work?", {"true": "y", "false": "n"},
                     gate=lambda: True)  # type: ignore[arg-type]
    # and a callable anywhere else, caught by the serializability check
    with pytest.raises(ValueError, match="not pure data"):
        QuestionSpec(lambda: "x", "noul", "Did it work?", None)  # type: ignore[arg-type]
