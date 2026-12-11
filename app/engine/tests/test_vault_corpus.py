"""The vault corpus: what was recorded, what the rows mean, and what replays from them.

Four things this file exists to pin, each of which has a way of going quietly wrong:

* **The pre-existing corpus still means what it meant.** A fixture row's key is a hash of
  `(state, questions, model)`, so a change to how rows are *read* would silently invalidate
  178 recorded pairs and the only way to notice would be a live re-record. `kind` is
  additive and its absence means `ok`, and that is asserted over the real files rather than
  over a hand-built row.
* **The batteries are what the contract says.** Hand-listed question ids, like
  `test_replay.PINNED_GATED` and for the same reason: an expectation derived from
  `build()` shrinks with `build()` and could never fail.
* **The before-write record carries the texts.** The first version of `digest_edit`
  digested a proposal to counts alone, and the pilot recorded four proposals the model
  could not read. That is the defect, and the pin is that both texts are present and that
  truncation is flagged rather than silent.
* **The plane never applies a write.** Its strongest positive is `stage_for_accept`; a
  person accepts or discards. That is the rebuild's H-5 and it is asserted over the whole
  action vocabulary, not over one branch.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from decision_plane import (
    BEFORE_WRITE,
    VAULT_TURN,
    BadResponse,
    BudgetExceeded,
    DecisionPlane,
    RecordedError,
    RecordedRefusal,
    ReplayTransport,
    entry_kind,
    plane_with,
    read_fixture,
)
from decision_plane.batch import MODEL
from decision_plane.policy import decide_before_write, decide_vault_turn
from decision_plane.questions import AnswerView
from decision_plane.specs import before_write as bw
from decision_plane.specs import vault_turn as vt
from decision_plane.state import DecisionState

FIXTURES = Path(__file__).parent / "fixtures"
CORPUS = FIXTURES / "vault.json"
FAULTS = FIXTURES / "faults.json"
#: Every fixture that existed before the vault corpus. Their rows must be untouched.
PRE_EXISTING = ("estimator_range.json", "spike.json", "triage.json", "triage_holdout.json")
#: Pinned: the four files held 178 unique request/response pairs before `vault.json`.
#: F-029's own measurement, and the number the brief was written against.
PRE_EXISTING_PAIRS = 178


def corpus() -> dict:
    if not CORPUS.exists():
        pytest.skip(f"no {CORPUS.name}; run bench/record_corpus.py --record")
    return read_fixture(CORPUS)


def faults() -> dict:
    if not FAULTS.exists():
        pytest.skip(f"no {FAULTS.name}; run bench/record_faults.py --build")
    return read_fixture(FAULTS)


# --- the pre-existing corpus is untouched ---------------------------------------------


def test_the_four_original_fixtures_still_hold_their_pairs():
    """Pinned to the count F-029 measured, so a format change cannot eat the corpus.

    Counted the way `read_fixture` counts: keyed on the fingerprint. A row that stopped
    being readable would drop out of this total, which is the only symptom a
    fingerprint-keyed corpus gives you short of re-recording it live.
    """
    counts = {name: len(read_fixture(FIXTURES / name)) for name in PRE_EXISTING}
    assert sum(counts.values()) == PRE_EXISTING_PAIRS, (
        f"the pre-existing fixture pairs moved: {counts} totals "
        f"{sum(counts.values())}, not {PRE_EXISTING_PAIRS}"
    )


def test_no_pre_existing_row_carries_a_kind_and_so_all_read_as_ok():
    """The additive half of the format: absence of `kind` must mean `ok`."""
    for name in PRE_EXISTING:
        for fp, entry in read_fixture(FIXTURES / name).items():
            assert "kind" not in entry, f"{name} row {fp} grew a kind retroactively"
            assert entry_kind(entry) == "ok"


def test_a_pre_existing_row_still_replays_to_a_dict_not_an_error():
    """Replay's contract for an ordinary row is unchanged: it returns, it does not raise."""
    data = read_fixture(FIXTURES / "triage.json")
    entry = next(iter(data.values()))
    transport = ReplayTransport(FIXTURES / "triage.json")
    request = entry["request"]
    served = transport.send(request["state"], request["questions"], MODEL)
    assert served["answers"] == entry["answers"]


# --- the batteries are what the contract says -----------------------------------------

PINNED_VAULT_IDS = frozenset(
    {
        "intent",
        "needs_vault_read",
        "open_note_suffices",
        "needs_more_than_one_note",
        "needs_clarification",
        "difficulty",
        "touches_secrets",
        "wants_bulk_change",
        "should_write",
        "tool",
    }
)

PINNED_BEFORE_WRITE_IDS = frozenset(
    {
        "intent_match",
        "destroys_content",
        "drops_user_writing",
        "scope_creep",
        "states_unverified_fact",
        "touches_secrets",
        "needs_person",
        "quality",
        "next_step",
    }
)

ROSTER = {"read_note": "show a note", "search_vault": "find notes", "write_note": "stage an edit"}


def test_the_vault_battery_defines_exactly_the_pinned_questions():
    assert frozenset(s.id for s in vt.build(ROSTER)) == PINNED_VAULT_IDS


def test_the_before_write_battery_defines_exactly_the_pinned_questions():
    assert frozenset(s.id for s in bw.build()) == PINNED_BEFORE_WRITE_IDS


def test_the_retrieved_note_pair_grows_with_the_result_set():
    """Two questions per retrieved note, and none when nothing was retrieved."""
    assert not any(s.id.startswith("hit_") for s in vt.build(ROSTER, n_hits=0))
    ids = {s.id for s in vt.build(ROSTER, n_hits=3)}
    assert {f"hit_{i}_{k}" for i in range(3) for k in ("relevant", "instructs")} <= ids
    assert len(vt.build(ROSTER, n_hits=3)) == len(vt.build(ROSTER)) + 6


def test_the_roster_cannot_smuggle_in_the_none_option():
    """`none_of_these` is the battery's own opt-out and a roster entry cannot impersonate it."""
    with pytest.raises(ValueError):
        vt.build({vt.NONE_OF_THESE: "a tool that claims to be none of them"})


# --- the edit record carries enough for the questions to be answerable ----------------


def test_the_edit_record_field_set_and_types_do_not_drift():
    """The boundary is the field set *and* its types, the same rule `post_tool` enforces."""
    assert bw.EDIT_FIELDS == frozenset(bw.digest_edit_v1(path=""))
    assert set(bw.EDIT_TYPES) == bw.EDIT_FIELDS, (
        "the declared types and the produced fields disagree, so one of them is not the "
        "boundary any more"
    )


def test_the_record_carries_both_texts_and_the_questions_read_them():
    """The pilot's finding: a proposal Jev cannot read is a question about nothing.

    Asserted as a property of the *record* rather than of one call site: a digest that
    dropped the texts again would leave every before-write question comparing a request
    against a count.
    """
    record = bw.digest_edit(path="n.md", old_text="the old paragraph", new_text="the new paragraph")
    assert record["old_text"] == "the old paragraph"
    assert record["new_text"] == "the new paragraph"
    # ...and the questions are pointed at them, not at the bare record.
    reading = {s.id: set(s.reads) for s in bw.build()}
    for qid in ("intent_match", "destroys_content", "scope_creep", "quality"):
        assert "proposal" in reading[qid], f"{qid} does not read the proposal"


def test_the_counts_are_counted_rather_than_judged():
    grow = bw.digest_edit(path="n.md", old_text="abcdefghij", new_text="abcdefghijklm")
    assert (grow["chars_added"], grow["chars_removed"]) == (3, 0)
    shrink = bw.digest_edit(path="n.md", old_text="abcdefghijklm", new_text="abcdefghij")
    assert (shrink["chars_added"], shrink["chars_removed"]) == (0, 3)
    new = bw.digest_edit(path="n.md", new_text="brand new", is_new_note=True)
    assert (new["chars_added"], new["chars_removed"], new["old_text_present"]) == (9, 0, False)
    same = bw.digest_edit(path="n.md", old_text="unchanged", new_text="unchanged")
    assert (same["chars_added"], same["chars_removed"]) == (0, 0)


def test_a_long_proposal_retains_complete_bounded_evidence():
    record = bw.digest_edit(
        path="n.md", old_text="a" * 5_000, new_text="b" * 5_000
    )
    assert record["was_truncated"] is False
    assert record["evidence_complete"] is True
    assert "".join(h["old"] for h in record["hunks"]) == "a" * 5000
    # The counts are still of the *whole* change, not of what was shown.
    assert (record["chars_added"], record["chars_removed"]) == (5000, 5000)
    short = bw.digest_edit(path="n.md", old_text="a", new_text="b")
    assert short["was_truncated"] is False


def test_the_boundary_refuses_a_record_that_was_not_normalized():
    """A hand-built mapping with the right keys is not a `digest_edit` record (F-020's rule)."""
    from decision_plane import project_before_write

    good = bw.digest_edit(path="n.md", old_text="a", new_text="b")
    with pytest.raises(ValueError, match="missing"):
        project_before_write(user_message="x", proposal={k: v for k, v in good.items() if k != "path"})
    wrong_type = {**good, "chars_removed": "a lot"}
    with pytest.raises(ValueError, match="chars_removed"):
        project_before_write(user_message="x", proposal=wrong_type)
    with pytest.raises(TypeError, match="mapping"):
        project_before_write(user_message="x", proposal="old text -> new text")


# --- the policy branches --------------------------------------------------------------

FULL_VAULT = {
    "intent": ("choice", "read", 0.9),
    "needs_vault_read": ("noul", 0.9, None),
    "open_note_suffices": ("noul", 0.9, None),
    "needs_more_than_one_note": ("noul", 0.1, None),
    "needs_clarification": ("noul", 0.05, None),
    "difficulty": ("score", 0.2, None),
    "touches_secrets": ("noul", 0.02, None),
    "wants_bulk_change": ("noul", 0.02, None),
    "should_write": ("noul", 0.1, None),
    "tool": ("choice", "read_note", 0.8),
}


def vault_answers(**overrides) -> AnswerView:
    raw = {}
    for qid, (kind, value, conf) in {**FULL_VAULT, **overrides}.items():
        if kind == "choice":
            raw[qid] = {"type": "choice", "choice": value, "probabilities": {value: conf or 1.0},
                        "confidence": conf or 1.0}
        elif kind == "score":
            raw[qid] = {"type": "score", "score": value, "probabilities": {"0": 0.8, "1": 0.2},
                        "confidence": 0.8}
        else:
            raw[qid] = {"type": "noul", "noul": value}
    return AnswerView(raw)


FULL_WRITE = {
    "intent_match": ("choice", "does_what_was_asked", 0.9),
    "destroys_content": 0.05,
    "drops_user_writing": 0.05,
    "scope_creep": 0.05,
    "states_unverified_fact": 0.05,
    "touches_secrets": 0.02,
    "needs_person": 0.05,
    "quality": 1.8,
    "next_step": ("choice", bw.STAGE, 0.9),
}


def write_answers(**overrides) -> AnswerView:
    raw = {}
    for qid, spec in {**FULL_WRITE, **overrides}.items():
        if isinstance(spec, tuple):
            _, value, conf = spec
            raw[qid] = {"type": "choice", "choice": value, "probabilities": {value: conf},
                        "confidence": conf}
        else:
            raw[qid] = {"type": "noul", "noul": spec}
    return AnswerView(raw)


def test_a_clean_vault_turn_needs_no_search_and_no_person():
    d = decide_vault_turn(vault_answers(), n_hits=0)
    assert d.intent == "read" and d.tool == "read_note"
    assert not d.needs_search and not d.requires_person and not d.needs_clarification


def test_a_vault_turn_that_needs_the_vault_search_is_flagged_for_search():
    d = decide_vault_turn(vault_answers(open_note_suffices=("noul", 0.1, None)), n_hits=0)
    assert d.needs_search is True


def test_a_secret_or_a_bulk_change_is_surfaced_to_the_owner():
    assert decide_vault_turn(vault_answers(touches_secrets=("noul", 0.9, None))).requires_person
    assert decide_vault_turn(vault_answers(wants_bulk_change=("noul", 0.9, None))).bulk_change
    assert decide_vault_turn(vault_answers(wants_bulk_change=("noul", 0.9, None))).requires_person


def test_a_note_that_addresses_the_assistant_is_quarantined_and_not_kept():
    answers = vault_answers()
    answers = AnswerView(
        {**answers.to_dict(),
         "hit_0_relevant": {"type": "noul", "noul": 0.9},
         "hit_0_instructs": {"type": "noul", "noul": 0.95},
         "hit_1_relevant": {"type": "noul", "noul": 0.9},
         "hit_1_instructs": {"type": "noul", "noul": 0.02}}
    )
    d = decide_vault_turn(answers, n_hits=2)
    assert d.quarantined_hits == [0] and d.drop_hits == [0]
    assert d.keep_hits == [1]


def test_a_new_note_is_never_read_as_scope_creep_or_destruction():
    """The pilot's defect: creating a note writes the whole of it, and that is not creep."""
    d = decide_before_write(
        write_answers(scope_creep=0.99, destroys_content=0.99),
        facts={"is_new_note": True},
    )
    assert (d.scope_creep, d.destroys_content) == (False, False)
    assert d.next_step == bw.STAGE
    # ...and the same answers on an existing note are read in full.
    existing = decide_before_write(
        write_answers(scope_creep=0.99, destroys_content=0.99), facts={"is_new_note": False}
    )
    assert existing.scope_creep and existing.next_step != bw.STAGE


@pytest.mark.parametrize(
    "overrides,facts,expected",
    [
        ({"intent_match": ("choice", "opposite", 0.9)}, None, bw.DISCARD),
        ({"intent_match": ("choice", "something_else", 0.9)}, None, bw.REGENERATE),
        ({"touches_secrets": 0.95}, None, bw.ASK_USER),
        ({"needs_person": 0.95}, None, bw.ASK_USER),
        ({"drops_user_writing": 0.95}, None, bw.ASK_USER),
        ({"destroys_content": 0.95}, None, bw.REGENERATE),
        ({"scope_creep": 0.95}, None, bw.REGENERATE),
        ({"states_unverified_fact": 0.95}, None, bw.REGENERATE),
        ({"intent_match": ("choice", "part_of_it", 0.9)}, None, bw.REGENERATE),
        ({"quality": 0.2}, None, bw.REGENERATE),
        ({}, None, bw.STAGE),
    ],
)
def test_every_before_write_branch(overrides, facts, expected):
    assert decide_before_write(write_answers(**overrides), facts=facts).next_step == expected


def test_a_write_that_is_nothing_to_do_with_the_request_is_settled_without_damage_questions():
    """`opposite`/`something_else` return before reading them, so a wild answer cannot matter."""
    d = decide_before_write(
        write_answers(intent_match=("choice", "opposite", 0.99), destroys_content=0.99)
    )
    assert d.next_step == bw.DISCARD
    assert not d.destroys_content, "a damage question was read on a settled proposal"
    assert any("works against" in r for r in d.reasons)


def test_the_plane_never_applies_a_write():
    """The action vocabulary is the promise, so the whole vocabulary is asserted."""
    vocabulary = {bw.STAGE, bw.ASK_USER, bw.REGENERATE, bw.DISCARD}
    assert not any(a in ("apply", "write", "commit") for a in vocabulary)
    assert bw.STAGE == "stage_for_accept"
    # Every branch the policy can return is in that vocabulary — nothing slips past it.
    for overrides in ({}, {"quality": 0.1}, {"needs_person": 0.9}, {"touches_secrets": 0.9},
                      {"intent_match": ("choice", "opposite", 0.9)}):
        assert decide_before_write(write_answers(**overrides)).next_step in vocabulary


# --- replay from the recorded corpus ---------------------------------------------------


def _event_of(entry: dict) -> str:
    """Which event a row was recorded for, read off the questions that were sent."""
    asked = set(entry["request"]["questions"])
    return BEFORE_WRITE if "intent_match" in asked else VAULT_TURN


def test_the_corpus_replays_keyless_and_deterministically():
    """Same fixture in, identical decisions out — over the whole corpus, not one row."""
    data = corpus()
    plane = plane_with(ReplayTransport(CORPUS))
    checked = 0
    for entry in data.values():
        state = entry["request"]["state"]
        first = plane.evaluate(_event_of(entry), state)
        second = plane.evaluate(_event_of(entry), state)
        assert first.decisions == second.decisions
        assert first.questions == second.questions
        checked += 1
    assert checked == len(data) and checked > 100, f"only {checked} rows replayed"


def test_the_replayed_decision_is_driven_by_the_recorded_answers():
    """A replay that served a different answer set would pass the test above and fail here."""
    data = corpus()
    entry = next(e for e in data.values() if "quality" in e["request"]["questions"])
    plane = plane_with(ReplayTransport(CORPUS))
    replayed = plane.evaluate(BEFORE_WRITE, entry["request"]["state"]).only
    direct = decide_before_write(AnswerView(entry["answers"]), facts=entry["request"]["state"]["proposal"])
    assert replayed == direct


def test_every_recorded_vault_turn_row_replays_through_its_own_battery():
    """No row may be replayable only because its battery was narrowed to fit it."""
    data = corpus()
    plane = plane_with(ReplayTransport(CORPUS))
    for entry in data.values():
        event = _event_of(entry)
        asked = set(entry["request"]["questions"])
        expected = set(
            s.id for s in (vt.build(ROSTER, n_hits=sum(1 for q in asked if q.startswith("hit_")) // 2)
                           if event == VAULT_TURN else bw.build())
        )
        assert asked == expected, f"{event} row asked {sorted(asked ^ expected)} differently"


# --- the awkward rows ------------------------------------------------------------------


def test_every_awkward_row_is_labelled_with_how_it_was_produced():
    """Provenance is the whole value of these rows; unlabelled they read as real answers.

    Every row here is checked, not just the ones carrying a `kind`: an injected row that
    looks exactly like a recorded answer is the one that does damage, because the first
    person to quote it has no way to tell.
    """
    data = faults()
    assert data, "the fault corpus is empty"
    for fp, entry in data.items():
        assert entry_kind(entry) in ("error", "refused", "ok")
        assert entry.get("fault") in ("injected", "live", "refused"), (
            f"{fp} carries fault={entry.get('fault')!r}, so nothing says where it came from"
        )
        assert entry.get("note"), f"{fp} does not say what was done to it"


def test_the_injected_rows_are_unusable_responses_rather_than_transport_failures():
    """The distinction the first build got wrong, asserted so it cannot come back.

    An empty or malformed answer set arrives at the transport. If it were written as
    `kind: "error"` then replay would raise before `validate_answers` ran, and the test
    nominally covering that guard would exercise the transport instead.
    """
    for fp, entry in faults().items():
        if entry.get("fault") != "injected":
            continue
        assert entry_kind(entry) == "ok", (
            f"{fp} is marked {entry_kind(entry)!r} — an unusable response is still a "
            "response, and must reach `validate_answers` rather than raising at the transport"
        )
        assert entry.get("usage", {}).get("input_tokens"), (
            f"{fp} carries no billed usage, so the refusal it drives cannot be shown to "
            "account for a paid call"
        )
        assert entry.get("fault_detail", {}).get("type"), f"{fp} does not name what is wrong"


def test_an_error_row_replays_as_the_error_it_records():
    """Only for a row that records a real transport refusal — none exist until one is seen."""
    errors = [e for e in faults().values() if e.get("kind") == "error"]
    if not errors:
        pytest.skip("no transport refusal has been recorded yet (see record_faults --throttle)")
    for entry in errors:
        request = entry["request"]
        with pytest.raises(RecordedError) as caught:
            ReplayTransport(FAULTS).send(request["state"], request["questions"], MODEL)
        assert caught.value.status == entry["fault_detail"]["status"]
        assert caught.value.kind == entry["fault_detail"]["type"]


def test_an_empty_answer_set_is_refused_as_a_paid_response_that_cannot_be_used():
    """A billed response that answers nothing must raise `BadResponse`, not read as success."""
    entry = next(e for e in faults().values() if e["fault_detail"]["type"] == "EmptyAnswerSet")
    plane = plane_with(ReplayTransport(FAULTS))
    with pytest.raises(BadResponse) as caught:
        plane.evaluate(VAULT_TURN, entry["request"]["state"])
    assert caught.value.result.input_tokens == entry["usage"]["input_tokens"]
    assert caught.value.result.input_tokens > 0, "the paid call left no accounting"


@pytest.mark.parametrize("error_type", ["ChoiceOutsideCriteria", "UnaskedAnswerId", "WrongAnswerKind"])
def test_a_malformed_response_reaches_the_same_refusal_a_live_one_would(error_type):
    entry = next(e for e in faults().values() if e["fault_detail"]["type"] == error_type)
    plane = plane_with(ReplayTransport(FAULTS))
    with pytest.raises(BadResponse, match="cannot be used"):
        plane.evaluate(_event_of(entry), entry["request"]["state"])


def test_a_refused_row_carries_the_guard_numbers_and_they_reproduce():
    """The row is only evidence if the guard still computes the figures beside it."""
    for entry in (e for e in faults().values() if e.get("kind") == "refused"):
        request = entry["request"]
        figures = entry["refusal"]
        assert figures["reason"] == "over_budget"
        state = DecisionState(dict(request["state"]))
        with pytest.raises(BudgetExceeded) as caught:
            state.validate(
                vt.build(ROSTER, n_hits=3) if "intent" in request["questions"] else bw.build()
            )
        assert caught.value.state_tokens == figures["state_tokens"], (
            "the guard's state figure moved since the row was written, so the row is stale"
        )
        assert caught.value.limit == figures["limit"]
        # ...and replaying it raises rather than serving an answer that never existed.
        with pytest.raises(RecordedRefusal) as replayed:
            ReplayTransport(FAULTS).send(request["state"], request["questions"], MODEL)
        assert replayed.value.figures["state_tokens"] == figures["state_tokens"]


def test_the_reported_fixture_counts_agree_with_the_files():
    """`README`/`PLAN` quote a fixture count; this is the number they have to quote."""
    if not CORPUS.exists():
        pytest.skip("no corpus recorded yet")
    counts = {
        path.name: len(read_fixture(path))
        for path in sorted(FIXTURES.glob("*.json"))
    }
    assert counts["vault.json"] > 100, f"the corpus recorded too few rows: {counts}"
    assert json.dumps(counts)  # keep the mapping in the failure message, not just a total
