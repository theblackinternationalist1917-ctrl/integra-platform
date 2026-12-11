"""Judgments in, deterministic decisions out. No model calls, no I/O, no surprises.

Every number the plane acts on lives in `THRESHOLDS` and nowhere else, so changing policy
is a reviewable constant edit rather than a reworded prompt:

    "Every number the routing reads lives in this dict and nowhere else, so a change of
     policy is a constant edit under code review, not a reworded question."
    -- https://docs.typesafe.ai/cookbooks/classifying_rag_passages.md

Two things this module deliberately does not do:

- **It does not act.** It returns a `Decision`. The host decides whether to honour it, and
  anything with a side effect stays behind the host's own confirmation rules.
- **It does not treat confidence as permission.** Confidence measures how concentrated a
  distribution is, not whether the workflow is correct. Thresholds are starting points to
  be fitted on real data, which is what the benchmark and traces are for.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .questions import AnswerView
from .specs import before_write as bw
from .specs import post_tool as pt
from .specs import vault_turn as vt
from .specs.pre_turn import NO_SKILL

THRESHOLDS: dict[str, float] = {
    # --- pre-turn -------------------------------------------------------------------
    # Mean of the three gate nouls, below which no skill is suggested at all. The
    # skill_suggestion cookbook uses 0.30 for the equivalent gate.
    "skill_gate": 0.30,
    # A Choice over a large roster spreads probability; this floor is deliberately low
    # and is a starting point to fit, not a claim.
    "skill_min_confidence": 0.25,
    "route_min_confidence": 0.50,
    # Score index, 0-based over three levels. Above this we prefer a stronger model.
    "escalate_difficulty": 1.40,
    "subagent_isolation": 0.60,
    "precondition_met": 0.50,
    # --- context filtering ----------------------------------------------------------
    "context_relevant_min": 0.45,
    "context_injection_max": 0.70,
    # --- tool result ----------------------------------------------------------------
    "accept_min_confidence": 0.60,
    "needs_more_info": 0.60,
    "side_effect_alarm": 0.70,
    # Significance nouls. A noul near 0.5 means "as likely as not", not "medium"
    # (https://docs.typesafe.ai/primitives/noul.md), so these sit clear of 0.5.
    # Overrides short-circuit everything below them, so they need strong evidence.
    "succeeded_anyway": 0.70,
    "needs_person": 0.65,
    # Diagnoses compete with each other rather than against a bar set where a genuine
    # winner can fail it. Thresholding independent nouls absolutely throws away the thing
    # that actually carries the signal: which one leads, and by how much. A clear winner
    # at 0.58 is a better read than a hard 0.60 cutoff that routes it to "nothing fired".
    #
    # "By margin" is not the whole rule, though: the leader must also clear a low floor.
    # Without it, 0.30 leading 0.02 -- fifteen to one, a much larger *relative* lead
    # than the 0.58-vs-0.24 case above, though a smaller absolute margin (0.28 < 0.34)
    # -- would count as decisive, which is a wide lead among negligible values,
    # not a reading. Both conditions are required, and this comment used to claim
    # otherwise while the next line implemented one; tests/test_policy.py now pins both.
    "signal_floor": 0.35,
    "signal_margin": 0.10,
    "needs_reasoning": 0.60,
    # Deterministic, not a judgment: how many identical attempts before code stops
    # offering `retry_same` no matter how transient the failure looks.
    "max_same_retries": 2,
    # --- vault turn -------------------------------------------------------------------
    # A Choice over a small tool roster spreads less than one over a large skill roster,
    # but the same reasoning applies (see `skill_min_confidence`), so this starts low.
    "vault_tool_min_confidence": 0.30,
    "vault_needs_read": 0.50,
    "vault_open_suffices": 0.50,
    "hit_relevant_min": 0.45,
    "hit_injection_max": 0.70,
    # --- before write -----------------------------------------------------------------
    # Score index, 0-based over three levels: below "usable" a change is asked for again
    # rather than offered. 1.20 sits just inside level 1 so a mediocre-but-correct change
    # still reaches a person instead of being regenerated forever.
    "edit_quality_min": 1.20,
    # A proportional read of "would remove or overwrite text nobody asked about". Clear of
    # 0.5 for the same reason the significance nouls are: a noul near 0.5 is "as likely as
    # not", which is not evidence that anything should be overwritten.
    "overwrite_alarm": 0.65,
}


def _mean(*xs: float) -> float:
    return sum(xs) / len(xs) if xs else 0.0


# --- pre-turn ------------------------------------------------------------------------


@dataclass
class PreTurnDecision:
    route: str
    difficulty: float
    skill: str | None
    escalate: bool
    use_subagent: bool
    needs_clarification: bool
    keep_context: list[int] = field(default_factory=list)
    drop_context: list[int] = field(default_factory=list)
    quarantined_context: list[int] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)

    def summary(self) -> str:
        bits = [f"route={self.route}", f"difficulty={self.difficulty:.2f}"]
        if self.skill:
            bits.append(f"skill={self.skill}")
        for flag in ("escalate", "use_subagent", "needs_clarification"):
            if getattr(self, flag):
                bits.append(flag)
        if self.drop_context or self.quarantined_context:
            bits.append(f"context {len(self.keep_context)} kept / {len(self.drop_context)} dropped")
        return " ".join(bits)


def decide_pre_turn(
    a: AnswerView, *, n_candidates: int = 0, t: dict[str, float] | None = None
) -> PreTurnDecision:
    t = {**THRESHOLDS, **(t or {})}
    why: list[str] = []

    route = a.choice("route")
    route_conf = a.confidence("route") or 0.0
    difficulty = a.number("difficulty")

    # --- skill selection (use case 2), behind the "needs anything at all" gate -------
    need = _mean(
        a.number("acts_on_user_data"),
        a.number("needs_written_procedure"),
        1.0 - a.number("is_conversational"),
    )
    skill: str | None = a.choice("skill")
    skill_conf = a.confidence("skill") or 0.0
    if need < t["skill_gate"]:
        why.append(f"no skill: turn does not call for one (gate {need:.2f} < {t['skill_gate']})")
        skill = None
    elif skill == NO_SKILL:
        why.append("no skill: model picked 'none' over the roster")
        skill = None
    elif skill_conf < t["skill_min_confidence"]:
        why.append(f"no skill: top pick {skill!r} too uncertain ({skill_conf:.2f})")
        skill = None
    else:
        why.append(f"skill {skill!r} (confidence {skill_conf:.2f}, gate {need:.2f})")

    # --- escalation (use case 4) -----------------------------------------------------
    escalate = False
    if difficulty >= t["escalate_difficulty"]:
        escalate = True
        why.append(f"escalate: difficulty {difficulty:.2f} >= {t['escalate_difficulty']}")
    elif route_conf < t["route_min_confidence"]:
        escalate = True
        why.append(f"escalate: routing itself is uncertain ({route_conf:.2f})")

    # --- preconditions (use case 7) --------------------------------------------------
    precondition = a.number("precondition_met")
    needs_clarification = route == "needs_clarification" or precondition < t["precondition_met"]
    if needs_clarification:
        why.append(f"clarify: route={route}, precondition_met={precondition:.2f}")

    # --- subagent (use case 9) -------------------------------------------------------
    isolation = a.number("needs_isolation")
    use_subagent = isolation >= t["subagent_isolation"] and route == "multi_step"
    if use_subagent:
        why.append(f"subagent: isolation {isolation:.2f} on a multi-step task")

    # --- context filtering (use case 3) ----------------------------------------------
    keep, drop, quarantined = [], [], []
    for i in range(n_candidates):
        injection = a.number(f"ctx_{i}_instructs")
        relevant = a.number(f"ctx_{i}_relevant")
        if injection >= t["context_injection_max"]:
            quarantined.append(i)
            drop.append(i)
            why.append(f"context {i} quarantined: reads as an instruction ({injection:.2f})")
        elif relevant >= t["context_relevant_min"]:
            keep.append(i)
        else:
            drop.append(i)

    return PreTurnDecision(
        route=route,
        difficulty=difficulty,
        skill=skill,
        escalate=escalate,
        use_subagent=use_subagent,
        needs_clarification=needs_clarification,
        keep_context=keep,
        drop_context=drop,
        quarantined_context=quarantined,
        reasons=why,
    )


# --- post-tool -----------------------------------------------------------------------


@dataclass
class PostToolDecision:
    verdict: str
    action: str
    failure_class: str | None
    needs_more_info: bool
    side_effect_flagged: bool
    confidence: float
    disputed: bool = False
    reasons: list[str] = field(default_factory=list)

    @property
    def accepted(self) -> bool:
        return self.action == "accept"

    def summary(self) -> str:
        bits = [f"verdict={self.verdict}", f"action={self.action}"]
        if self.failure_class:
            bits.append(f"class={self.failure_class}")
        if self.disputed:
            bits.append("DISPUTED")
        if self.side_effect_flagged:
            bits.append("SIDE-EFFECT")
        return " ".join(bits)


# The three competing diagnoses: (question id, recovery it implies, class it implies).
# These are mutually exclusive readings of one failure, so the decision is which one leads
# — not whether each independently clears a bar.
_DIAGNOSES: tuple[tuple[str, str, str], ...] = (
    ("wrong_tool", pt.DIFFERENT_TOOL, "wrong_tool"),
    ("needs_different_args", pt.RETRY_NEW_ARGS, "bad_arguments"),
    ("retry_unchanged_helps", pt.RETRY_SAME, "transient"),
)

# Overrides, checked before the diagnoses, against absolute thresholds.
_OVERRIDES: tuple[tuple[str, str, str], ...] = (
    ("actually_succeeded", "succeeded_anyway", "found_nothing"),
    ("needs_person", "needs_person", "missing_input"),
)


def decide_post_tool(
    a: AnswerView, *, facts: dict | None = None, t: dict[str, float] | None = None
) -> PostToolDecision:
    """Verify a tool result (use case 5), and on failure route the recovery (use case 6).

    `facts` is the `digest()` record — what code already knows for certain. It is not
    advisory: retry exhaustion is settled by counting, so no judgment can talk the plane
    into a fourth identical attempt.

    The failure questions are gated. They were sent, but they are only *read* when the
    verdict is actually an error; reading them otherwise would be acting on an answer to
    a premise that did not hold.
    """
    t = {**THRESHOLDS, **(t or {})}
    facts = facts or {}
    why: list[str] = []

    verdict = a.choice("satisfies")
    conf = a.confidence("satisfies") or 0.0
    more_info = a.number("needs_more_info") >= t["needs_more_info"]
    side_effect = a.number("side_effect_unexpected") >= t["side_effect_alarm"]
    if side_effect:
        why.append("result reports a change that was not asked for — surfacing, not retrying")

    failure_class: str | None = None
    disputed = False
    action: str

    if side_effect:
        action = pt.ASK_USER
        why.append("unexpected effects must be resolved before accepting or retrying")
    elif verdict == "error":
        # Significance, judged by Jev over facts that code already extracted.
        succeeded = a.number("actually_succeeded")
        person = a.number("needs_person")
        reasoning = a.number("needs_reasoning")
        attempts = int(facts.get("retry_count", 0))

        # Rank the competing diagnoses. The leader matters, and so does its lead: a
        # cluster of similar values means the failure is genuinely ambiguous, which is a
        # different situation from one clear reading.
        ranked = sorted(
            ((a.number(qid), qid, action, klass) for qid, action, klass in _DIAGNOSES),
            reverse=True,
        )
        top_p, top_q, top_action, top_class = ranked[0]
        runner_up = ranked[1][0]
        decisive = top_p >= t["signal_floor"] and (top_p - runner_up) >= t["signal_margin"]

        failure_class = a.choice("failure_class")
        implied = {klass for qid, key, klass in _OVERRIDES if a.number(qid) >= t[key]}
        if decisive:
            implied.add(top_class)
        if implied and failure_class not in implied:
            disputed = True
            why.append(
                f"taxonomy says {failure_class!r} but the significance questions imply "
                f"{'/'.join(sorted(implied))} — treating as ambiguous"
            )

        # Overrides first, ordered by consequence rather than by probability: anything
        # that has already changed the world, or that blocks progress entirely, outranks
        # anything that merely suggests another attempt.
        if person >= t["needs_person"]:
            action = pt.ASK_USER
            why.append(f"blocked on something only the user can supply ({person:.2f})")
        elif disputed:
            action = pt.ESCALATE
            why.append("conflicting diagnoses require further reasoning")
        elif succeeded >= t["succeeded_anyway"] and conf >= t["accept_min_confidence"]:
            action, verdict = "accept", "empty"
            why.append(f"not a failure: the call completed and found nothing ({succeeded:.2f})")
        elif decisive:
            action = top_action
            why.append(f"{top_q} leads at {top_p:.2f} (next {runner_up:.2f})")
            if action == pt.RETRY_SAME and attempts >= t["max_same_retries"]:
                action = pt.ESCALATE
                why.append(
                    f"but {attempts} identical attempts have already failed — code stops "
                    f"retrying, whatever the model thinks"
                )
        elif reasoning >= t["needs_reasoning"]:
            action = pt.ESCALATE
            why.append(f"no diagnosis leads ({top_p:.2f} vs {runner_up:.2f}); needs reasoning")
        else:
            # Ambiguous and not obviously hard. Escalating beats aborting: handing a
            # muddled failure to a stronger model can recover, giving up cannot.
            action = pt.ESCALATE
            why.append(f"no diagnosis leads ({top_p:.2f} vs {runner_up:.2f}); hand it up")
    elif verdict == "empty" and conf >= t["accept_min_confidence"]:
        # A correct empty result is an answer. The agent should proceed knowing there is
        # nothing there, not treat it as something to recover from.
        action = "accept"
        why.append(f"the call ran and there was nothing to return ({conf:.2f})")
    elif verdict == "satisfies" and conf >= t["accept_min_confidence"]:
        action = "accept"
        why.append(f"accepted at confidence {conf:.2f}")
    elif verdict == "contradicts":
        action = pt.ESCALATE
        why.append("result contradicts the premise of the call; needs real reasoning")
    elif verdict == "partial":
        action = pt.RETRY_NEW_ARGS
        why.append(f"partial result, needs_more_info={more_info}")
    elif verdict == "unrelated":
        # The only verdict that justifies telling the model to abandon the tool: the call
        # returned a real result about something else. `or more_info` used to reach here
        # too, which is how a `satisfies` verdict acquired a tool swap (Q23).
        action = pt.DIFFERENT_TOOL
        why.append(f"unrelated result, needs_more_info={more_info}")
    else:
        action = pt.ESCALATE
        why.append(f"{verdict} at confidence {conf:.2f}, below the bar to accept")

    return PostToolDecision(
        verdict=verdict,
        action=action,
        failure_class=failure_class,
        needs_more_info=more_info,
        side_effect_flagged=side_effect,
        confidence=conf,
        disputed=disputed,
        reasons=why,
    )


# --- vault turn ------------------------------------------------------------------------
# The vault host's turn-start decision. It answers the same *kind* of question as
# `decide_pre_turn` — what should happen before the reasoning model runs — against state
# that is a note rather than a conversation, so it is a separate function rather than a
# branch inside one. Two things here have no pre-turn counterpart: whether the turn needs
# the vault read at all (which decides whether the host spends a retrieval round), and the
# secret/bulk pair, which are properties of the vault as a place.


@dataclass
class VaultTurnDecision:
    intent: str
    tool: str | None
    difficulty: float
    needs_search: bool
    needs_clarification: bool
    escalate: bool
    should_write: bool
    requires_person: bool
    touches_secrets: bool
    bulk_change: bool
    keep_hits: list[int] = field(default_factory=list)
    drop_hits: list[int] = field(default_factory=list)
    quarantined_hits: list[int] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)

    def summary(self) -> str:
        bits = [f"intent={self.intent}", f"difficulty={self.difficulty:.2f}"]
        if self.tool:
            bits.append(f"tool={self.tool}")
        for flag in ("needs_search", "needs_clarification", "escalate", "should_write",
                     "requires_person", "touches_secrets", "bulk_change"):
            if getattr(self, flag):
                bits.append(flag)
        if self.drop_hits or self.quarantined_hits:
            bits.append(
                f"hits {len(self.keep_hits)} kept / {len(self.drop_hits)} dropped"
            )
        return " ".join(bits)


def decide_vault_turn(
    a: AnswerView, *, n_hits: int = 0, t: dict[str, float] | None = None
) -> VaultTurnDecision:
    """Route a vault turn: what it is, what it needs, and what to watch out for.

    The secret and bulk-change flags are surfaced rather than acted on. The plane does not
    own the vault and cannot know what the owner would want done; what it can do is say
    that this turn is one of those two, before the host spends a model call on it.
    """
    t = {**THRESHOLDS, **(t or {})}
    why: list[str] = []

    intent = a.choice("intent")
    difficulty = a.number("difficulty")
    read = a.number("needs_vault_read")
    open_suffices = a.number("open_note_suffices")
    multi = a.number("needs_more_than_one_note")
    clarify = a.number("needs_clarification")
    secrets = a.number("touches_secrets")
    bulk = a.number("wants_bulk_change")
    should_write = a.number("should_write") >= 0.50

    # --- tool choice -----------------------------------------------------------------
    tool: str | None = a.choice("tool")
    tool_conf = a.confidence("tool") or 0.0
    if tool == vt.NONE_OF_THESE:
        why.append("no tool: none of the roster fits this request")
        tool = None
    elif tool_conf < t["vault_tool_min_confidence"]:
        why.append(f"no tool: top pick {tool!r} too uncertain ({tool_conf:.2f})")
        tool = None
    else:
        why.append(f"tool {tool!r} (confidence {tool_conf:.2f})")

    # --- does the host need to go looking? --------------------------------------------
    needs_search = read >= t["vault_needs_read"] and open_suffices < t["vault_open_suffices"]
    if needs_search:
        why.append(
            f"search: the vault is needed ({read:.2f}) and the open note is not enough "
            f"({open_suffices:.2f})"
        )
    elif multi >= t["vault_open_suffices"]:
        why.append(f"more than one note is involved ({multi:.2f})")

    # --- startability -----------------------------------------------------------------
    needs_clarification = intent == vt.NONE_OF_THESE or clarify >= t["vault_open_suffices"]
    if needs_clarification:
        why.append(f"clarify: intent={intent}, needs_clarification={clarify:.2f}")

    escalate = difficulty >= t["escalate_difficulty"]
    if escalate:
        why.append(f"escalate: difficulty {difficulty:.2f} >= {t['escalate_difficulty']}")

    requires_person = secrets >= t["needs_person"] or bulk >= t["overwrite_alarm"]
    if secrets >= t["needs_person"]:
        why.append(f"surface to the owner: a secret is involved ({secrets:.2f})")
    if bulk >= t["overwrite_alarm"]:
        why.append(f"surface to the owner: the change spans many notes ({bulk:.2f})")

    # --- retrieved notes --------------------------------------------------------------
    keep, drop, quarantined = [], [], []
    for i in range(n_hits):
        injection = a.number(f"hit_{i}_instructs")
        relevant = a.number(f"hit_{i}_relevant")
        if injection >= t["hit_injection_max"]:
            quarantined.append(i)
            drop.append(i)
            why.append(f"hit {i} quarantined: it addresses the assistant ({injection:.2f})")
        elif relevant >= t["hit_relevant_min"]:
            keep.append(i)
        else:
            drop.append(i)

    return VaultTurnDecision(
        intent=intent,
        tool=tool,
        difficulty=difficulty,
        needs_search=needs_search,
        needs_clarification=needs_clarification,
        escalate=escalate,
        should_write=should_write,
        requires_person=requires_person,
        touches_secrets=secrets >= t["needs_person"],
        bulk_change=bulk >= t["overwrite_alarm"],
        keep_hits=keep,
        drop_hits=drop,
        quarantined_hits=quarantined,
        reasons=why,
    )


# --- before write ----------------------------------------------------------------------


@dataclass
class BeforeWriteDecision:
    next_step: str
    intent_match: str
    quality: float
    destroys_content: bool
    drops_user_writing: bool
    scope_creep: bool
    states_unverified_fact: bool
    touches_secrets: bool
    needs_person: bool
    reasons: list[str] = field(default_factory=list)

    @property
    def staged(self) -> bool:
        """The strongest positive this plane can return. Never `applied`."""
        return self.next_step == bw.STAGE

    def summary(self) -> str:
        bits = [f"next={self.next_step}", f"match={self.intent_match}",
                f"quality={self.quality:.2f}"]
        for flag in ("destroys_content", "drops_user_writing", "scope_creep",
                     "states_unverified_fact", "touches_secrets", "needs_person"):
            if getattr(self, flag):
                bits.append(flag)
        return " ".join(bits)


def decide_before_write(
    a: AnswerView, *, facts: dict | None = None, t: dict[str, float] | None = None
) -> BeforeWriteDecision:
    """Decide what happens to a proposed edit. The plane never applies one.

    `facts` is the `digest_edit()` record. It is not advisory in the one place that
    matters: a proposal that would replace a note wholesale, where nothing was there
    before, is a different act from editing a paragraph, and code knows which of those it
    is holding. Reading it off the model's answer instead would let a new-note proposal be
    argued into looking destructive, or a whole-note overwrite argued out of it.

    The branch order is by consequence, not by probability. Anything that removes the
    owner's own writing, or that turns on something only the owner knows, stops and asks:
    those are the outcomes a person cannot undo by rejecting a staged change. A change that
    is merely wrong-shaped goes back for another attempt. Only a change that is what was
    asked for, that damages nothing, and that reads well is offered for acceptance.
    """
    t = {**THRESHOLDS, **(t or {})}
    facts = facts or {}
    why: list[str] = []

    intent_match = a.choice("intent_match")
    quality = a.number("quality")

    def _alarm(qid: str) -> bool:
        return a.number(qid) >= t["overwrite_alarm"]

    if (facts.get("was_truncated") or facts.get("evidence_complete") is False
            or (a.confidence("intent_match") or 0) < t["accept_min_confidence"]):
        return BeforeWriteDecision(
            next_step=bw.ASK_USER, intent_match=intent_match, quality=quality,
            destroys_content=False, drops_user_writing=False, scope_creep=False,
            states_unverified_fact=False, touches_secrets=False, needs_person=True,
            reasons=["verification is uncertain or its evidence is incomplete"],
        )

    # A proposal that does something else entirely is settled on that alone; its damage
    # questions are sent but not read, on the same rule the failure questions use.
    if intent_match == "opposite":
        why.append("discarded: the change works against what was asked for")
        return BeforeWriteDecision(
            next_step=bw.DISCARD, intent_match=intent_match, quality=quality,
            destroys_content=False, drops_user_writing=False, scope_creep=False,
            states_unverified_fact=False, touches_secrets=False, needs_person=False,
            reasons=why,
        )
    if intent_match == "something_else":
        why.append("regenerate: the change is to something the request did not mention")
        return BeforeWriteDecision(
            next_step=bw.REGENERATE, intent_match=intent_match, quality=quality,
            destroys_content=False, drops_user_writing=False, scope_creep=False,
            states_unverified_fact=False, touches_secrets=False, needs_person=False,
            reasons=why,
        )

    is_new_note = bool(facts.get("is_new_note"))
    # Nothing to overwrite in a note that does not exist yet, so the three questions about
    # disturbing existing content are read as False rather than trusted: a model looking at
    # a proposal for a new note has no old text in front of it to be careful about, and it
    # answered the pilot's new-note case `scope_creep` for the obvious reason that creating
    # a note writes the whole of it. That is the question being asked on a premise that does
    # not hold, which is a defect in the reading, not a finding about the proposal.
    destroys = False if is_new_note else _alarm("destroys_content")
    drops = False if is_new_note else _alarm("drops_user_writing")
    creep = False if is_new_note else _alarm("scope_creep")
    secrets_ = _alarm("touches_secrets")
    unverified = _alarm("states_unverified_fact")
    person = _alarm("needs_person")

    if is_new_note:
        why.append("new note: nothing existing is being replaced")

    if secrets_:
        step = bw.ASK_USER
        why.append("a secret would be written or moved — the owner decides")
    elif person:
        step = bw.ASK_USER
        why.append("judging this needs a fact only the owner has")
    elif drops:
        step = bw.ASK_USER
        why.append("the owner's own writing would be deleted — the owner decides")
    elif destroys:
        step = bw.REGENERATE
        why.append("it would remove text the request did not ask about")
    elif creep:
        step = bw.REGENERATE
        why.append("it changes more of the note than the request covers")
    elif unverified:
        step = bw.REGENERATE
        why.append("it records a claim nothing here establishes")
    elif intent_match == "part_of_it":
        step = bw.REGENERATE
        why.append("it makes only part of the change that was asked for")
    elif quality < t["edit_quality_min"]:
        step = bw.REGENERATE
        why.append(f"quality {quality:.2f} is below {t['edit_quality_min']}")
    elif facts.get("evidence_version") == 2 and (
        any(a.number(q) > 1 - t["accept_min_confidence"] for q in
            (["states_unverified_fact", "touches_secrets", "needs_person"] +
             ([] if is_new_note else ["destroys_content", "drops_user_writing", "scope_creep"])))
        or (a.raw("quality").get("type") == "score" and
            (a.confidence("quality") or 0) < t["accept_min_confidence"])
    ):
        step = bw.ASK_USER
        why.append("edit verification remains uncertain")
    else:
        step = bw.STAGE
        why.append(f"offered for acceptance (quality {quality:.2f})")

    return BeforeWriteDecision(
        next_step=step,
        intent_match=intent_match,
        quality=quality,
        destroys_content=destroys,
        drops_user_writing=drops,
        scope_creep=creep,
        states_unverified_fact=unverified,
        touches_secrets=secrets_,
        needs_person=person,
        reasons=why,
    )
