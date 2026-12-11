"""The policies the MVP ships, and the state projections they read.

Two events, because two is what it takes to demonstrate the thesis — not because the
abstraction has two. Adding a third is `plane.register(Policy(...))` and costs no extra
round trip if it binds to an event that already fires.

State projection lives here rather than in the plane: what a compact, relevant state
looks like is a property of the host's data, and it is the single most important defence
against the context rot that jev-1.13 is documented to suffer from.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .plane import BEFORE_WRITE, TOOL_RESULT, TURN_START, VAULT_TURN, DecisionPlane, Evaluation, Policy
from .policy import decide_before_write, decide_post_tool, decide_pre_turn, decide_vault_turn
from .questions import QuestionSpec
from .specs import before_write as before_write_spec
from .specs import post_tool as tool_result_spec
from .specs import pre_turn as turn_start_spec
from .specs import vault_turn as vault_turn_spec
from .state import DecisionState

# --- state projections ---------------------------------------------------------------


def project_turn_start(
    *,
    user_message: str,
    roster: dict[str, str],
    recent: list[str] | None = None,
    environment: dict[str, Any] | None = None,
    candidates: list[dict[str, Any]] | None = None,
) -> DecisionState:
    """Everything the turn-start policies read, and nothing else.

    `roster` maps a skill/tool id to a one-line description — the same index the host
    already shows its agent. `candidates` is whatever retrieval returned, each with a
    `text` field.
    """
    state = DecisionState()
    state.set("turn", {"user_message": user_message, "recent": recent or []})
    state.set("roster", roster)
    state.set("environment", environment or {})
    if candidates:
        state.set("candidates", candidates)
    return state


def project_tool_result(
    *, intent: str, tool: str, args: dict[str, Any], result: Mapping[str, Any]
) -> DecisionState:
    """`result` must be the complete `specs.post_tool.digest(...)` record.

    Passing raw output here is the mistake the whole module is designed to prevent:
    code extracts the facts first, then Jev judges what they mean. So the check is a
    **field-set *and* field-type** check against `digest()`, not a membership test — the one-liner
    `if "text" not in result` is satisfied by a plain string (substring) and by a bare
    `{"text": ...}` (which carries the prose but none of the facts that make it readable),
    and either way Jev ends up with a wall of text and no exit code, exception type,
    HTTP status, retry count or argument-change flag to reason from.
    """
    if not isinstance(result, Mapping):
        raise TypeError(
            f"`result` must be a specs.post_tool.digest() record (a mapping), not "
            f"{type(result).__name__}. Normalize the raw output first — Jev is asked "
            "what a failure means, never asked to parse one."
        )
    missing = sorted(tool_result_spec.DIGEST_FIELDS - result.keys())
    if missing:
        raise ValueError(
            "`result` is not a complete specs.post_tool.digest() record: missing "
            f"{', '.join(missing)}. Normalize the raw output first — Jev is asked what a "
            "failure means, never asked to parse one."
        )
    # Presence is half the boundary; type is the other half (F-020). `check_digest` only
    # inspects the fields it knows, so a caller may still carry extras.
    tool_result_spec.check_digest(dict(result))
    state = DecisionState()
    state.set("call", {"intent": intent, "tool": tool, "args": args})
    # Copied to a plain dict so a Mapping proxy or a custom mapping cannot smuggle a
    # non-serializable payload past the boundary the check above just enforced.
    state.set("result", dict(result))
    return state


def project_vault_turn(
    *,
    user_message: str,
    roster: dict[str, str],
    active_note: dict[str, Any] | None = None,
    hits: list[dict[str, Any]] | None = None,
    recent: list[str] | None = None,
    environment: dict[str, Any] | None = None,
) -> DecisionState:
    """A vault turn, projected to what the vault battery reads and nothing else.

    `active_note` is the note open in the editor — `path`, and whatever else the host
    wants judged, such as its title or the heading under the cursor. `hits` is whatever
    search returned, each with a `text` field, and is omitted entirely when empty: the
    per-hit questions are only built when there are hits, and a state key that no question
    reads is distractor weight.

    Deliberately **not** handed the whole note body. A vault note is exactly the
    long-and-mostly-irrelevant input the jaggedness doc warns about, so the caller passes
    the section under discussion, not the file.
    """
    note = dict(active_note) if active_note else {}
    note.setdefault("path", None)
    # Set explicitly even when the caller omits it: `open_note_suffices` reads the title as
    # well as the path, and a question asked about a key that is silently absent is a
    # question answered about nothing.
    note.setdefault("title", None)
    state = (
        DecisionState()
        .set("turn", {"user_message": user_message, "recent": recent or []})
        .set("vault", {"active_note": note})
        .set("roster", roster)
        .set("environment", environment or {})
    )
    if hits:
        state.set("hits", hits)
    return state


def project_before_write(
    *, user_message: str, proposal: Mapping[str, Any], note: dict[str, Any] | None = None
) -> DecisionState:
    """`proposal` must be the complete `specs.before_write.digest_edit(...)` record.

    The same boundary `project_tool_result` enforces, for the same reason and against a
    higher cost: this is the one judgment whose output can end up overwriting something a
    person wrote. A caller who hands over the raw old/new text and lets Jev work out how
    many characters changed has handed it arithmetic, which is the thing the boundary
    exists to prevent — and `chars_added` is a number a policy compares against, so a
    string in that field is a comparison that either crashes or is quietly wrong.
    """
    if not isinstance(proposal, Mapping):
        raise TypeError(
            f"`proposal` must be a specs.before_write.digest_edit() record (a mapping), not "
            f"{type(proposal).__name__}. Count the change first — Jev is asked what it "
            "means, never asked to measure it."
        )
    missing = sorted(before_write_spec.EDIT_FIELDS - proposal.keys())
    if missing:
        raise ValueError(
            "`proposal` is not a complete specs.before_write.digest_edit() record: missing "
            f"{', '.join(missing)}. Count the change first — Jev is asked what it means, "
            "never asked to measure it."
        )
    before_write_spec.check_edit(dict(proposal))
    state = DecisionState()
    state.set("turn", {"user_message": user_message, "recent": []})
    state.set("proposal", dict(proposal))
    state.set("note", dict(note or {"path": proposal.get("path")}))
    return state


# --- the four policies ----------------------------------------------------------------


def turn_start_policy(thresholds: dict[str, float] | None = None) -> Policy:
    def questions(state: dict) -> list[QuestionSpec]:
        battery = turn_start_spec.build(
            state["roster"], n_candidates=len(state.get("candidates", []))
        )
        return list(battery)

    def decide(answers, state: dict):
        return decide_pre_turn(
            answers, n_candidates=len(state.get("candidates", [])), t=thresholds
        )

    return Policy(name="pre_turn", event=TURN_START, questions=questions, decide=decide)


def tool_result_policy(thresholds: dict[str, float] | None = None) -> Policy:
    def questions(_state: dict) -> list[QuestionSpec]:
        return list(tool_result_spec.build())

    def decide(answers, state: dict):
        return decide_post_tool(answers, facts=state.get("result", {}), t=thresholds)

    return Policy(name="tool_result", event=TOOL_RESULT, questions=questions, decide=decide)


def vault_turn_policy(thresholds: dict[str, float] | None = None) -> Policy:
    def questions(state: dict) -> list[QuestionSpec]:
        battery = vault_turn_spec.build(
            state["roster"], n_hits=len(state.get("hits", []))
        )
        return list(battery)

    def decide(answers, state: dict):
        return decide_vault_turn(answers, n_hits=len(state.get("hits", [])), t=thresholds)

    return Policy(name="vault_turn", event=VAULT_TURN, questions=questions, decide=decide)


def before_write_policy(thresholds: dict[str, float] | None = None) -> Policy:
    def questions(_state: dict) -> list[QuestionSpec]:
        return list(before_write_spec.build_v2() if _state.get("proposal", {}).get("evidence_version") == 2 else before_write_spec.build())

    def decide(answers, state: dict):
        return decide_before_write(answers, facts=state.get("proposal", {}), t=thresholds)

    return Policy(name="before_write", event=BEFORE_WRITE, questions=questions, decide=decide)


#: Every policy this package ships, in event order. The stdio server registers from this
#: one list, so a battery added here is reachable over the contract without a second edit
#: — and `serve.py` and `DecisionPlane.evaluate` cannot drift into serving different
#: question sets, which is what the conformance test checks.
POLICY_FACTORIES = {
    TURN_START: turn_start_policy,
    TOOL_RESULT: tool_result_policy,
    VAULT_TURN: vault_turn_policy,
    BEFORE_WRITE: before_write_policy,
}


def plane_with(
    transport,
    *,
    events: list[str] | None = None,
    thresholds: dict[str, float] | None = None,
    strict_unread: bool = False,
    on_trace=None,
) -> DecisionPlane:
    """A plane carrying the shipped policies, optionally only for the events named.

    `events=None` registers all of them. A host that only ever fires two events registers
    two: an unregistered event raises `LookupError` rather than quietly being answered by
    a battery the host never asked for.
    """
    wanted = list(POLICY_FACTORIES) if events is None else events
    plane = DecisionPlane(transport, strict_unread=strict_unread, on_trace=on_trace)
    for event in wanted:
        try:
            factory = POLICY_FACTORIES[event]
        except KeyError:
            raise LookupError(
                f"no shipped policy for event {event!r}; known events: "
                f"{', '.join(sorted(POLICY_FACTORIES))}"
            ) from None
        plane.register(factory(thresholds))
    return plane


def default_plane(
    transport, *, thresholds: dict[str, float] | None = None, strict_unread: bool = False, on_trace=None
) -> DecisionPlane:
    """A plane with the MVP's two policies registered.

    Kept at two on purpose. `turn_start`'s battery is quoted by the README quick start and
    recorded in `tests/fixtures/`, so a third policy bound to the same event would change
    both the judgment count the README states and the fingerprint of every recorded
    pre-turn request. The vault's batteries are `plane_with`'s business.
    """
    return (
        DecisionPlane(transport, strict_unread=strict_unread, on_trace=on_trace)
        .register(turn_start_policy(thresholds))
        .register(tool_result_policy(thresholds))
    )


# --- convenience ---------------------------------------------------------------------
# Thin wrappers for callers with one policy per event. Anything richer should build a
# plane and call `evaluate` directly.


def pre_turn(transport, *, thresholds: dict[str, float] | None = None, **projection) -> Evaluation:
    plane = DecisionPlane(transport).register(turn_start_policy(thresholds))
    return plane.evaluate(TURN_START, project_turn_start(**projection))


def post_tool(transport, *, thresholds: dict[str, float] | None = None, **projection) -> Evaluation:
    plane = DecisionPlane(transport).register(tool_result_policy(thresholds))
    return plane.evaluate(TOOL_RESULT, project_tool_result(**projection))


def vault_turn(transport, *, thresholds: dict[str, float] | None = None, **projection) -> Evaluation:
    plane = DecisionPlane(transport).register(vault_turn_policy(thresholds))
    return plane.evaluate(VAULT_TURN, project_vault_turn(**projection))


def before_write(transport, *, thresholds: dict[str, float] | None = None, **projection) -> Evaluation:
    plane = DecisionPlane(transport).register(before_write_policy(thresholds))
    return plane.evaluate(BEFORE_WRITE, project_before_write(**projection))
