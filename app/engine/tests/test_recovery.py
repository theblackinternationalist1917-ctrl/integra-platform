"""M3: the loop acts on a tool result — the policy chooses, and *code* executes.

`docs/PLAN.md` §Part 3, M3, and its acceptance test: "a scripted flaky tool produces the
recovery the policy chose, for each branch". So there is one test per branch of the action
set in `specs/post_tool`, and each one drives a *real registry tool* through a *real loop*
with the *shipped* `tool_result_policy` deciding.

What is scripted is the judgment — the answers a model would give — and nothing else. The
request that carries them, the state projection, the decision rule, the action's execution
and the record are all shipped code. `ScriptedTransport` subclasses `FakeTransport` for that
reason: `FakeTransport` fills in every battery this file does not care about, so nothing here
invents a value the plane would otherwise compute.

No network, no key, no model: `StubProvider` scripts the host, `ScriptedTransport` scripts
Jev (`README.md` honesty rule 3).
"""

from __future__ import annotations

import copy

import pytest

from decision_plane import (
    TOOL_RESULT,
    DecisionPlane,
    FakeTransport,
    Policy,
    tool_result_policy,
    turn_start_policy,
)
from decision_plane.policy import PostToolDecision
from decision_plane.specs import post_tool as pt
from demo_agent.loop import (
    CONFIRMATION_REASON,
    DIRECTIVES,
    RETRY_IN_CODE,
    AgentLoop,
    Recovery,
)
from demo_agent.providers import Response, StubProvider, ToolCall
from demo_agent.tools import RawResult, demo_registry


# --- the scripted judgment -------------------------------------------------------------


def noul(p: float) -> dict:
    return {"type": "noul", "noul": p}


def choice(pick: str, conf: float = 0.9, others: tuple[str, ...] = ()) -> dict:
    rest = {o: round((1 - conf) / max(len(others), 1), 4) for o in others}
    return {
        "type": "choice", "choice": pick, "probabilities": {pick: conf, **rest},
        "confidence": conf,
    }


def judgments(**over: dict) -> dict[str, dict]:
    """A complete, explicit answer set. Nothing is left to `FakeTransport`'s hash.

    `side_effect_unexpected` in particular has to be pinned: it is an unsupervised noul at
    0.70 in `THRESHOLDS`, it outranks the diagnoses in `decide_post_tool`, and a synthetic
    value above it would make every branch below land on `ask_user` for the wrong reason.
    """
    base: dict[str, dict] = {
        "satisfies": choice("error", 0.9, ("satisfies",)),
        "needs_more_info": noul(0.05),
        "side_effect_unexpected": noul(0.05),
        "actually_succeeded": noul(0.05),
        "needs_person": noul(0.05),
        "wrong_tool": noul(0.05),
        "needs_different_args": noul(0.05),
        "retry_unchanged_helps": noul(0.05),
        "needs_reasoning": noul(0.05),
        "failure_class": choice("transient", 0.8, ("bad_arguments",)),
    }
    return {**base, **over}


class ScriptedTransport(FakeTransport):
    """Synthetic everywhere, scripted for the tool-result battery, one entry per inspection."""

    def __init__(self, *inspections: dict[str, dict]) -> None:
        super().__init__(seed="m3")
        self.inspections = list(inspections)
        self.judged = 0

    def send(self, state: dict, questions: dict, model: str) -> dict:
        raw = super().send(state, questions, model)
        if "satisfies" in questions:  # the tool_result battery, and only it
            over = self.inspections[min(self.judged, len(self.inspections) - 1)]
            self.judged += 1
            raw["answers"].update({k: v for k, v in over.items() if k in questions})
        return raw


# --- driving the loop -------------------------------------------------------------------


def call(name: str, **args) -> ToolCall:
    return ToolCall(id=f"c-{name}", name=name, arguments=args)


def plane_over(transport, *extra: Policy) -> DecisionPlane:
    """The shipped plane, plus anything the test adds — one request per event either way."""
    p = DecisionPlane(transport).register(turn_start_policy()).register(tool_result_policy())
    for policy in extra:
        p.register(policy)
    return p


def run(*responses: Response, transport, task: str, registry=None, **kw) -> tuple:
    provider = StubProvider(*responses)
    loop = AgentLoop(provider, registry or demo_registry(), plane=plane_over(transport), **kw)
    return loop.run(task), provider


def tool_messages(provider: StubProvider) -> list[dict]:
    return [m for m in provider.calls[-1]["messages"] if m.get("role") == "tool"]


# --- branch 1: retry_same, re-run here, in code ----------------------------------------


def test_retry_same_is_re_run_in_code_and_costs_no_model_turn():
    """The flaky tool fails once and succeeds unchanged. Code recovers it, not the model."""
    transport = ScriptedTransport(
        judgments(retry_unchanged_helps=noul(0.95)),                    # attempt 1: transient
        judgments(satisfies=choice("satisfies", 0.9, ("error",))),      # attempt 2: recovered
    )
    record, provider = run(
        Response(tool_calls=[call("fetch", url="https://example.test/x")]),
        Response(text="fetched on the retry"),
        transport=transport,
        task="fetch the dashboard",
    )

    assert record.tool_sequence == ["fetch", "fetch"], "the flaky tool must be retried"
    assert [c.ok for c in record.tool_calls] == [False, True], "the retry must succeed"
    first = record.recoveries[0]
    assert isinstance(first, Recovery)
    assert (first.action, first.tool, first.attempt, first.executed) == (
        RETRY_IN_CODE, "fetch", 1, True
    ), "the first judgment is a retry_same the loop executed"
    assert first.line is None, "retry_same needs no directive: the loop already acted"
    assert [r.attempt for r in record.recoveries] == [1, 2], "one judgment per attempt"
    assert len(provider.calls) == 2, "the retry cost zero extra model turns"
    assert transport.calls[-1]["state"]["result"]["retry_count"] == 1, (
        "the retry_count the policy grades on is the registry's real count, not a constant"
    )
    # The model sees the recovery's outcome, so it does not call `fetch` a third time.
    assert "200 OK" in tool_messages(provider)[-1]["content"]
    assert record.finished and record.error is None


# --- branches 2-3: actions that need something code cannot invent -----------------------


def test_retry_new_args_is_handed_back_as_an_explicit_directive():
    transport = ScriptedTransport(judgments(
        needs_different_args=noul(0.95),
        failure_class=choice("bad_arguments", 0.8, ("transient",)),
    ))
    record, provider = run(
        Response(tool_calls=[call("open_doc", path="/nope/report.md")]),
        Response(text="I will try the path the error names."),
        transport=transport,
        task="open the quarterly report",
    )

    assert record.tool_sequence == ["open_doc"], "code cannot invent arguments, so no re-run"
    recovery = record.recoveries[0]
    assert recovery.action == pt.RETRY_NEW_ARGS and recovery.executed is True
    assert recovery.directive == DIRECTIVES[pt.RETRY_NEW_ARGS]
    assert recovery.line in tool_messages(provider)[-1]["content"]
    assert record.stopped is None and record.finished


def test_wrong_tool_is_handed_back_as_a_directive_naming_a_different_tool():
    transport = ScriptedTransport(judgments(
        wrong_tool=noul(0.95),
        failure_class=choice("wrong_tool", 0.8, ("transient",)),
    ))
    record, provider = run(
        Response(tool_calls=[call("run_migration", service="billing")]),
        Response(text="That tool cannot do this."),
        transport=transport,
        task="check whether the billing schema is current",
    )

    assert record.tool_sequence == ["run_migration"]
    assert record.recoveries[0].action == pt.DIFFERENT_TOOL
    assert "different tool" in tool_messages(provider)[-1]["content"]
    assert record.finished


def test_a_failure_needing_reasoning_is_handed_back_with_its_directive():
    """No diagnosis leads and the case is judged hard: escalate, and say why."""
    transport = ScriptedTransport(judgments(needs_reasoning=noul(0.9)))
    record, provider = run(
        Response(tool_calls=[call("fetch_api", endpoint="/v1/orders")]),
        Response(text="This needs a decision, not a retry."),
        transport=transport,
        task="list the orders",
    )

    assert record.recoveries[0].action == pt.ESCALATE
    assert record.recoveries[0].directive == DIRECTIVES[pt.ESCALATE]
    assert "[recovery=escalate_model]" in tool_messages(provider)[-1]["content"]
    assert len(provider.calls) == 2, "the run continues: escalation is not a stop"
    assert record.stopped is None and record.finished


# --- branches 4-5: the plane stops the run ---------------------------------------------


def test_ask_user_stops_the_run_instead_of_asking_the_model_again():
    """A 401 needs a person. The loop must stop, not hand the same failure back."""
    transport = ScriptedTransport(judgments(
        needs_person=noul(0.95),
        failure_class=choice("missing_input", 0.8, ("transient",)),
    ))
    record, provider = run(
        Response(tool_calls=[call("list_repos", service="github")]),
        Response(text="this response must never be requested"),
        transport=transport,
        task="list the repositories",
    )

    assert record.stopped == pt.ASK_USER
    assert not record.finished, "the run did not finish; only a person can unblock it"
    assert len(provider.calls) == 1, "the loop stopped rather than asking the model again"
    assert record.turns == 1
    assert record.tool_calls[0].recovery == pt.ASK_USER
    assert "only the user can supply" in " ".join(record.recoveries[-1].reasons)
    assert record.error is None


# --- branch 6: accept, and the seam that stays intact ----------------------------------


def test_an_accepted_result_leaves_the_tool_message_byte_identical_to_plane_off():
    """`accept` executes nothing, so a plane that accepts must not change what the model reads."""
    class Capturing(StubProvider):
        def __init__(self, *responses: Response) -> None:
            super().__init__(*responses)
            self.seen: list[list[dict]] = []

        def complete(self, messages, tools=None):
            self.seen.append(copy.deepcopy(list(messages)))
            return super().complete(messages, tools)

    scripted = (
        Response(tool_calls=[call("search", query="widget")], input_tokens=10, output_tokens=4),
        Response(text="No widgets found.", input_tokens=12, output_tokens=5),
    )
    transport = ScriptedTransport(judgments(satisfies=choice("empty", 0.9, ("error",))))
    on, provider = run(*copy.deepcopy(scripted), transport=transport, task="find the widget")

    assert on.recoveries[0].action == "accept"
    assert on.recoveries[0].executed is False, "accept has nothing to execute"
    assert on.recoveries[0].line is None
    assert "[recovery=" not in tool_messages(provider)[-1]["content"]

    off_provider = Capturing(*copy.deepcopy(scripted))
    off = AgentLoop(off_provider, demo_registry()).run("find the widget")
    assert off.tool_sequence == on.tool_sequence == ["search"]

    # Compared on the tool message only: plane-on adds exactly one line to the *system*
    # prompt by design (`decision_plane.adapters.inline`), so the system prompt differs and
    # the tool result must not.
    off_tool = [m for m in off_provider.seen[-1] if m.get("role") == "tool"][-1]
    assert off_tool["content"] == tool_messages(provider)[-1]["content"]


def test_a_plane_without_a_tool_result_policy_leaves_the_loop_alone():
    """The A/B seam: a plane that does not answer this event must not change the run."""
    transport = ScriptedTransport(judgments())
    provider = StubProvider(
        Response(tool_calls=[call("fetch_api", endpoint="/v1")]),
        Response(text="rate limited"),
    )
    plane = DecisionPlane(transport).register(turn_start_policy())  # turn start only
    record = AgentLoop(provider, demo_registry(), plane=plane).run("call the api")

    assert record.recoveries == [] and record.stopped is None
    assert transport.judged == 0, "the plane was never asked about a tool result"
    assert record.finished and record.error is None
    assert record.tool_sequence == ["fetch_api"]


def test_one_request_answers_every_policy_on_the_tool_event():
    """Two policies on one event still cost one request — and the loop routes on its own."""
    seen: list[str] = []

    def note(answers, state):  # noqa: ARG001
        seen.append("audit")
        return "noted"

    second = Policy(name="audit", event=TOOL_RESULT, questions=lambda state: [], decide=note)
    transport = ScriptedTransport(
        judgments(retry_unchanged_helps=noul(0.95)),
        judgments(satisfies=choice("satisfies", 0.9, ("error",))),
    )
    provider = StubProvider(
        Response(tool_calls=[call("fetch", url="https://example.test/x")]),
        Response(text="done"),
    )
    loop = AgentLoop(provider, demo_registry(), plane=plane_over(transport, second))
    record = loop.run("fetch it")

    assert transport.judged == len(record.recoveries) == 2, "one request per event, per attempt"
    assert seen == ["audit", "audit"], "the second policy ran without its own request"
    assert record.tool_sequence == ["fetch", "fetch"]


# --- the loop's own bounds and containment ---------------------------------------------


def test_a_side_effecting_tool_is_never_re_run_automatically():
    """The plane may *suggest* a retry; the host confirms one that could repeat a write.

    `specs/post_tool.py` states the rule — "anything that re-runs a tool with side effects
    stays behind the host's own confirmation rules" — and this is where the host holds it.
    A migration that timed out may already have run.
    """
    transport = ScriptedTransport(judgments(retry_unchanged_helps=noul(0.95)))
    record, provider = run(
        Response(tool_calls=[call("run_migration", service="billing")]),
        Response(text="must never be requested"),
        transport=transport,
        task="run the billing migration",
    )

    assert record.tool_sequence == ["run_migration"], "the write must not be repeated"
    recovery = record.recoveries[0]
    assert recovery.action == RETRY_IN_CODE, "the policy did ask for a retry"
    assert recovery.executed is False, "and the host refused it"
    assert "side effects, so a person confirms first" in recovery.detail
    assert CONFIRMATION_REASON in recovery.reasons
    assert record.stopped == pt.ASK_USER, "refusal routes to confirmation, not to silence"
    assert len(provider.calls) == 1


def test_a_tool_that_reports_an_undeclared_side_effect_is_not_re_run_either():
    """A tool that does not *declare* a side effect can still report one. Both are host facts."""
    registry = demo_registry()
    registry.add(
        "purge", lambda: RawResult(stdout="purged 40 keys", side_effect="purged the cache"),
        "Purge a cache",
    )
    transport = ScriptedTransport(judgments(retry_unchanged_helps=noul(0.95)))
    record, _ = run(
        Response(tool_calls=[call("purge")]),
        Response(text="must never be requested"),
        transport=transport,
        task="purge the cache",
        registry=registry,
    )

    assert record.tool_sequence == ["purge"]
    assert record.tool_calls[0].side_effect == "purged the cache"
    assert record.recoveries[0].executed is False
    assert record.stopped == pt.ASK_USER


def test_a_stop_ends_the_rest_of_the_tool_call_batch():
    """Two calls in one response, a stop on the first: the second must not execute at all."""
    transport = ScriptedTransport(judgments(
        needs_person=noul(0.95),
        failure_class=choice("missing_input", 0.8, ("transient",)),
    ))
    record, provider = run(
        Response(tool_calls=[
            call("list_repos", service="github"),
            call("run_migration", service="billing"),
        ]),
        Response(text="must never be requested"),
        transport=transport,
        task="list the repos, then migrate",
    )

    assert record.stopped == pt.ASK_USER
    assert record.tool_sequence == ["list_repos"], "the second call never ran"
    assert len(record.tool_calls) == 1
    assert transport.judged == 1, "and it was never judged either"
    assert len(provider.calls) == 1


def test_abort_from_the_plane_stops_the_run_too():
    """`abort` is the other stop action. The shipped policy never emits it yet; a host may."""
    stopper = Policy(
        name="tool_result",
        event=TOOL_RESULT,
        questions=lambda state: list(pt.build()),  # noqa: ARG005
        decide=lambda answers, state: PostToolDecision(  # noqa: ARG005
            verdict="error", action=pt.ABORT, failure_class="upstream_broken",
            needs_more_info=False, side_effect_flagged=False, confidence=0.9,
            reasons=["this cannot be recovered here"],
        ),
    )
    plane = DecisionPlane(FakeTransport(seed="m3")).register(stopper)
    provider = StubProvider(
        Response(tool_calls=[call("search", query="a"), call("search", query="b")]),
        Response(text="must never be requested"),
    )
    record = AgentLoop(provider, demo_registry(), plane=plane).run("search twice")

    assert record.stopped == pt.ABORT
    assert not record.finished
    assert record.tool_sequence == ["search"], "the batch stopped at the first call"
    assert "this cannot be recovered here" in record.recoveries[-1].reasons
    assert len(provider.calls) == 1


def test_the_loop_bounds_a_policy_that_would_retry_forever():
    """`retry_same` is executed here, so the loop — not the policy — owns the backstop."""
    always_retry = Policy(
        name="tool_result",
        event=TOOL_RESULT,
        questions=lambda state: list(pt.build()),  # noqa: ARG005
        decide=lambda answers, state: PostToolDecision(  # noqa: ARG005
            verdict="error", action=pt.RETRY_SAME, failure_class=None, needs_more_info=False,
            side_effect_flagged=False, confidence=0.9, reasons=["always retry"],
        ),
    )
    plane = DecisionPlane(FakeTransport(seed="m3")).register(always_retry)

    def bound(max_same_retries: int) -> int:
        provider = StubProvider(
            Response(tool_calls=[call("open_doc", path="/nope")]),
            Response(text="giving up"),
        )
        record = AgentLoop(
            provider, demo_registry(), plane=plane, max_same_retries=max_same_retries,
            recovery_policy="tool_result",
        ).run("open it")
        assert record.finished, "the bound must end the retries, not the run"
        if max_same_retries:
            assert record.recoveries[-1].executed is False
            assert "loop backstop" in record.recoveries[-1].detail
        return len(record.tool_calls)

    assert bound(2) == 3, "two code retries, then the loop stops re-running it"
    assert bound(0) == 1, "a zero bound never re-runs at all"


def test_a_tool_with_no_digest_record_is_never_sent_to_jev():
    """An unknown tool has no normalized record, so there are no facts to judge (F-002)."""
    transport = ScriptedTransport(judgments())
    record, provider = run(
        Response(tool_calls=[call("no_such_tool", x=1)]),
        Response(text="I could not do that."),
        transport=transport,
        task="do the impossible",
    )

    assert record.recoveries == []
    assert transport.judged == 0
    assert "KeyError" in (record.tool_calls[0].error or "")
    assert record.finished


def test_a_plane_that_raises_on_a_tool_result_does_not_fail_the_run():
    class Exploding(DecisionPlane):
        def evaluate(self, event, state):  # noqa: ARG002
            raise RuntimeError("transport is down")

    provider = StubProvider(
        Response(tool_calls=[call("fetch_api", endpoint="/v1")]),
        Response(text="the host kept going"),
    )
    record = AgentLoop(provider, demo_registry(), plane=Exploding(FakeTransport())).run("call it")

    assert record.error and "transport is down" in record.error
    assert record.recoveries == []
    assert len(provider.calls) == 2 and record.finished, "a plane is not a dependency"


@pytest.mark.parametrize("action", [pt.RETRY_NEW_ARGS, pt.DIFFERENT_TOOL, pt.ESCALATE])
def test_every_handed_back_action_has_a_directive(action):
    """A handed-back action with no line would be indistinguishable from no recovery."""
    assert action in DIRECTIVES
    assert DIRECTIVES[action] and "\n" not in DIRECTIVES[action]


def test_the_loop_calls_the_plane_once_per_event_and_no_more():
    """The plane's own call count, pinned (F-021).

    M4's plane-on arm is charged for the plane's calls, so the count is part of what is being
    measured. Firing `evaluate()` twice at turn start left the whole suite green: `record.decisions`
    takes one summary whichever call won, and nothing counted the plane's requests. The A/B would
    have doubled the plane's cost with no test saying so.
    """
    transport = ScriptedTransport(
        judgments(retry_unchanged_helps=noul(0.95)),                 # attempt 1 -> retry_same
        judgments(satisfies=choice("satisfies", 0.9, ("error",))),   # attempt 2 -> recovered
    )
    record, provider = run(
        Response(tool_calls=[call("fetch", url="https://example.test/x")]),
        Response(text="fetched on the retry"),
        transport=transport,
        task="fetch the dashboard",
    )

    events = ["turn_start" if "roster" in c["state"] else "post_tool" for c in transport.calls]
    assert events == ["turn_start", "post_tool", "post_tool"], (
        "one evaluate() at turn start and one post_tool() per tool attempt, and nothing else: "
        f"{events}"
    )
    assert len(provider.calls) == 2, "the retry still costs no model turn"


def test_a_directive_is_exactly_one_line():
    """The number of added lines, pinned (F-024).

    `loop.py` claims the actions code cannot invent are "executed by adding *one*
    `[recovery=<action>]` directive line to the message the model reads next". Nothing pinned the
    count: making the directive two lines left the whole suite green, because the existing tests
    assert the line is *present*, never how many lines were added — the same shape as F-021, one
    layer down.
    """
    transport = ScriptedTransport(judgments(
        needs_different_args=noul(0.95),
        failure_class=choice("bad_arguments", 0.8, ("transient",)),
    ))
    record, provider = run(
        Response(tool_calls=[call("open_doc", path="/nope/report.md")]),
        Response(text="I will try the path the error names."),
        transport=transport,
        task="open the quarterly report",
    )

    content = tool_messages(provider)[-1]["content"]
    directives = [ln for ln in content.splitlines() if ln.startswith("[recovery=")]
    assert len(directives) == 1, f"exactly one directive line, saw {directives}"
    assert directives[0] == record.recoveries[0].line
