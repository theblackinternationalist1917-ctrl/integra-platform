"""Increment 10's procedure store: versioned candidates, matched comparisons, evidenced adoption."""
import pytest

from integra_runtime import procedures


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        self.now += 1.0
        return self.now


DECISION = {"by": "owner", "why": "matched comparison, no regressions"}


def store():
    return procedures.Procedures(clock=Clock())


def propose(store, name="triage", body=None, source="ops/probes/example.md", applicability=None,
            trust="trusted"):
    return store.propose(name, body if body is not None else {"steps": ["read", "judge"]},
                         {"source": source, "trust": trust, "refs": ["case-1"]},
                         applicability or {"scope": "triage"})


def cases(wins=0, losses=0, ties=0, errors=0, prefix="c"):
    """A matched comparison: `wins` baseline-fails/candidate-passes, and so on."""
    out = []
    for index in range(wins):
        out.append({"case": "%s-w%d" % (prefix, index), "scope": "triage", "baseline": "fail", "candidate": "pass"})
    for index in range(losses):
        out.append({"case": "%s-l%d" % (prefix, index), "scope": "triage", "baseline": "pass", "candidate": "fail"})
    for index in range(ties):
        out.append({"case": "%s-t%d" % (prefix, index), "scope": "triage", "baseline": "pass", "candidate": "pass"})
    for index in range(errors):
        out.append({"case": "%s-e%d" % (prefix, index), "scope": "triage", "baseline": "pass", "candidate": "error"})
    return out


def adopt_first(store, name="triage"):
    """Adopt a first version so later comparisons have a baseline to be measured against."""
    first = propose(store, name=name, body={"steps": ["read"]})
    compared = store.compare(first["candidate"], cases(ties=5))
    adopted = store.adopt(first["candidate"], compared["evidence"]["evidence"], DECISION)
    assert adopted["status"] == "adopted"
    return adopted


# -- proposing ----------------------------------------------------------------------------------


def test_a_body_is_a_version_and_the_same_body_is_not_a_second_one():
    s = store()
    first = propose(s)
    assert first["status"] == "proposed" and first["version"] == 1
    again = propose(s)
    assert again["status"] == "unchanged" and again["candidate"] == first["candidate"]
    assert len(s.versions("triage")) == 1

    second = propose(s, body={"steps": ["read", "judge", "explain"]})
    assert second["version"] == 2 and second["digest"] != first["digest"]


def test_a_candidate_without_a_source_is_refused():
    s = store()
    refused = s.propose("triage", {"steps": ["read"]}, {"refs": ["x"]})
    assert refused == {"status": "refused", "reason": "no_provenance"}
    blank = s.propose("triage", {"steps": ["read"]}, {"source": "   "})
    assert blank["reason"] == "no_provenance"
    assert s.versions("triage") == []


def test_provenance_and_applicability_travel_with_the_version():
    s = store()
    proposed = propose(s, applicability={"scope": "triage", "when": "goal text present"})
    record = s.candidate(proposed["candidate"])
    assert record["provenance"] == {"source": "ops/probes/example.md", "trust": "trusted",
                                    "refs": ["case-1"]}
    assert record["applicability"] == {"scope": "triage", "when": "goal text present"}
    assert record["status"] == "candidate"


# -- comparing ----------------------------------------------------------------------------------


def test_a_case_present_in_one_arm_only_is_refused_and_named():
    s = store()
    adopted = adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    unmatched = s.compare(candidate["candidate"], [
        {"case": "only-baseline", "scope": "triage", "baseline": "pass"},
        {"case": "both", "scope": "triage", "baseline": "fail", "candidate": "pass"},
    ])
    assert unmatched["status"] == "refused"
    assert unmatched["reason"] == "unmatched"
    assert unmatched["cases"] == ["only-baseline"]
    assert s.candidate(candidate["candidate"])["evidence"] is None
    assert adopted["status"] == "adopted"


def test_a_duplicate_case_id_is_refused_rather_than_counted_twice():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    refused = s.compare(candidate["candidate"], [
        {"case": "same", "scope": "triage", "baseline": "fail", "candidate": "pass"},
        {"case": "same", "scope": "triage", "baseline": "fail", "candidate": "pass"},
    ])
    assert refused["reason"] == "unmatched" and refused["cases"] == ["same"]


def test_failures_are_retained_and_a_regression_blocks_the_verdict():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=4, losses=1, ties=2, errors=1))
    evidence = compared["evidence"]
    assert evidence["cases"] == 8
    assert evidence["wins"] == 4
    assert evidence["losses"] == 2          # the regression plus the errored arm
    assert evidence["regressions"] == ["c-l0", "c-e0"]
    assert evidence["errors"] == ["c-e0"]
    assert evidence["verdict"] == "insufficient"
    assert evidence["reason"] == "regression"

    # The allowance is the caller's, and it is recorded with the evidence that used it.
    allowed = s.compare(candidate["candidate"], cases(wins=4, losses=1, ties=2, errors=1),
                        max_regressions=2)
    assert allowed["evidence"]["max_regressions"] == 2
    assert allowed["evidence"]["verdict"] == "passes"


def test_a_margin_over_a_population_under_the_floor_is_not_evidence():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=3, losses=0))
    assert compared["evidence"]["verdict"] == "insufficient"
    assert compared["evidence"]["reason"] == "matched_cases"
    assert compared["evidence"]["min_cases"] == procedures.MIN_CASES

    wide = s.compare(candidate["candidate"], cases(wins=3, losses=0), min_cases=3)
    assert wide["evidence"]["verdict"] == "passes"


def test_a_flat_comparison_does_not_pass():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=2, losses=2, ties=2),
                         max_regressions=2)
    assert compared["evidence"]["wins"] == compared["evidence"]["losses"] == 2
    assert compared["evidence"]["verdict"] == "insufficient"
    assert compared["evidence"]["reason"] == "no_margin"


def test_a_first_version_is_held_to_an_absolute_bar_rather_than_a_comparison():
    s = store()
    candidate = propose(s)
    flat_failures = [{"case": "f%d" % i, "scope": "triage", "baseline": "fail", "candidate": "fail"}
                     for i in range(5)]
    failing = s.compare(candidate["candidate"], flat_failures)
    assert failing["evidence"]["baseline"] is None
    assert failing["evidence"]["verdict"] == "insufficient"
    assert failing["evidence"]["reason"] == "not_passing"

    passing = s.compare(candidate["candidate"], cases(ties=5))
    assert passing["evidence"]["verdict"] == "passes"
    assert s.adopt(candidate["candidate"], passing["evidence"]["evidence"], DECISION)["status"] == "adopted"


# -- adopting -----------------------------------------------------------------------------------


def test_adoption_needs_recorded_evidence_not_an_assertion():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    missing = s.adopt(candidate["candidate"], "invented/1", DECISION)
    assert missing == {"status": "refused", "reason": "no_evidence"}
    assert s.adopted("triage")["candidate"] == "triage@1"


def test_adoption_refuses_evidence_that_did_not_pass_and_names_its_counts():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=3, losses=0))
    refused = s.adopt(candidate["candidate"], compared["evidence"]["evidence"], DECISION)
    assert refused["status"] == "refused"
    assert refused["reason"] == "insufficient_evidence"
    assert (refused["cases"], refused["wins"], refused["losses"], refused["why"]) == (3, 3, 0, "matched_cases")
    assert s.adopted("triage")["candidate"] == "triage@1"


def test_evidence_gathered_against_another_baseline_is_stale():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=6))
    assert compared["evidence"]["verdict"] == "passes"
    assert compared["evidence"]["baseline"] == "triage@1"

    # A different version takes over before the evidence is used.
    rival = propose(s, body={"steps": ["read", "judge", "explain"]})
    rival_evidence = s.compare(rival["candidate"], cases(wins=6, prefix="r"))
    assert s.adopt(rival["candidate"], rival_evidence["evidence"]["evidence"], DECISION)["status"] == "adopted"

    stale = s.adopt(candidate["candidate"], compared["evidence"]["evidence"], DECISION)
    assert stale["status"] == "refused" and stale["reason"] == "stale_evidence"
    assert stale["compared_against"] == "triage@1" and stale["adopted_now"] == "triage@3"


def test_adoption_supersedes_but_preserves_the_prior_version_byte_for_byte():
    s = store()
    adopt_first(s)
    before = s.candidate("triage@1")
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=6))
    adopted = s.adopt(candidate["candidate"], compared["evidence"]["evidence"], DECISION)

    assert adopted["status"] == "adopted" and adopted["superseded"] == "triage@1"
    after = s.candidate("triage@1")
    assert after["status"] == "superseded"
    assert after["body"] == before["body"] and after["digest"] == before["digest"]
    assert after["provenance"] == before["provenance"]
    assert s.adopted("triage")["candidate"] == candidate["candidate"]


def test_nothing_adopts_without_an_explicit_call():
    s = store()
    first = propose(s)
    s.compare(first["candidate"], cases(wins=6))
    assert s.adopted("triage") is None
    rejected = propose(s, body={"steps": ["other"]})
    s.reject(rejected["candidate"], "slower with no gain")
    assert s.adopted("triage") is None


# -- rolling back and rejecting -----------------------------------------------------------------


def test_rollback_restores_the_prior_procedure_exactly():
    s = store()
    adopt_first(s)
    before = s.candidate("triage@1")
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=6))
    s.adopt(candidate["candidate"], compared["evidence"]["evidence"], DECISION)

    rolled = s.rollback("triage", DECISION)
    assert rolled["status"] == "rolled_back"
    assert rolled["candidate"] == "triage@1" and rolled["replaced"] == candidate["candidate"]
    assert rolled["digest"] == before["digest"] and rolled["body"] == before["body"]
    assert s.adopted("triage")["candidate"] == "triage@1"
    assert s.candidate(candidate["candidate"])["status"] == "rolled_back"


def test_rollback_with_nothing_prior_refuses_rather_than_unadopting():
    s = store()
    adopt_first(s)
    refused = s.rollback("triage", DECISION)
    assert refused == {"status": "refused", "reason": "no_prior"}
    assert s.adopted("triage")["candidate"] == "triage@1"
    assert s.rollback("never-heard-of-it")["reason"] == "unknown_procedure"


def test_rollback_walks_back_through_every_version_it_preserved():
    """A preserved prior version is reachable: two rollbacks reach the version before the last one."""
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    s.adopt(second["candidate"],
            s.compare(second["candidate"], cases(wins=6))["evidence"]["evidence"], DECISION)
    third = propose(s, body={"steps": ["read", "judge", "cite"]})
    compared = s.compare(third["candidate"], cases(wins=6, prefix="c3"))
    assert compared["evidence"]["verdict"] == "passes"
    assert s.adopt(third["candidate"], compared["evidence"]["evidence"], DECISION)["status"] == "adopted"

    first_back = s.rollback("triage", DECISION)
    assert first_back["candidate"] == "triage@2"
    # The version rolled back *to* keeps the record of what it displaced; truncating it here is
    # what made the second rollback answer `no_prior` with triage@1 still on disk.
    assert s.candidate("triage@2")["history"] == ["triage@1", "triage@2"]

    second_back = s.rollback("triage", DECISION)
    assert second_back["status"] == "rolled_back" and second_back["candidate"] == "triage@1"
    assert s.adopted("triage")["candidate"] == "triage@1"
    assert s.candidate("triage@2")["status"] == "rolled_back"
    assert s.candidate("triage@1")["history"] == ["triage@1"]
    assert s.rollback("triage", DECISION) == {"status": "refused", "reason": "no_prior"}


def test_a_rollback_without_a_decision_is_refused_and_changes_nothing():
    """The second call that changes what the assistant follows takes a decider, like adoption."""
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    s.adopt(second["candidate"],
            s.compare(second["candidate"], cases(wins=6))["evidence"]["evidence"], DECISION)
    before = s.index()

    refused = s.rollback("triage")
    assert refused["status"] == "refused" and refused["reason"] == "no_decision"
    assert refused["procedure"] == "triage"

    # Nothing moved: the second version is still the one the assistant follows, and the first is
    # still the superseded version a rollback would have restored.
    assert s.adopted("triage")["candidate"] == "triage@2"
    assert s.candidate("triage@1")["status"] == "superseded"
    assert s.index() == before


def test_a_rollback_decision_that_cannot_be_read_names_its_field():
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    s.adopt(second["candidate"],
            s.compare(second["candidate"], cases(wins=6))["evidence"]["evidence"], DECISION)

    partial = s.rollback("triage", {"by": "owner"})
    assert partial["status"] == "refused" and partial["reason"] == "bad_decision"
    assert partial["field"] == "why"

    not_a_record = s.rollback("triage", "owner")
    assert not_a_record["reason"] == "bad_decision" and not_a_record["field"] == "decision"

    blank = s.rollback("triage", {"by": "  ", "why": "matched comparison"})
    assert blank["reason"] == "bad_decision" and blank["field"] == "by"
    assert s.adopted("triage")["candidate"] == "triage@2"


def test_a_rollback_records_who_decided_on_the_version_it_restores():
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    s.adopt(second["candidate"],
            s.compare(second["candidate"], cases(wins=6))["evidence"]["evidence"], DECISION)

    rolled = s.rollback("triage", {"by": "owner", "why": "the second version reads slower in review"})
    assert rolled["status"] == "rolled_back" and rolled["candidate"] == "triage@1"
    assert rolled["decision"] == {"by": "owner", "why": "the second version reads slower in review"}

    # The record rides the version a reader asks about, and the index reports it as decided — so a
    # rollback is not the one way a version reaches production with no decider attached.
    adopted = s.adopted("triage")
    assert adopted["candidate"] == "triage@1"
    assert adopted["decision"]["by"] == "owner"
    assert adopted["decision"]["why"].startswith("the second version")
    assert adopted["decision"]["at"] == adopted["adopted"]
    row = s.index()["procedures"][0]
    assert row["adopted"]["candidate"] == "triage@1" and row["adopted"]["decided"] is True
    assert row["adopted"]["decision"]["by"] == "owner"


def test_the_rollback_chain_survives_a_reload():
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    s.adopt(second["candidate"],
            s.compare(second["candidate"], cases(wins=6))["evidence"]["evidence"], DECISION)
    third = propose(s, body={"steps": ["read", "judge", "cite"]})
    compared = s.compare(third["candidate"], cases(wins=6, prefix="c3"))
    s.adopt(third["candidate"], compared["evidence"]["evidence"], DECISION)
    assert s.rollback("triage", DECISION)["candidate"] == "triage@2"

    restored = procedures.Procedures.from_dict(s.to_dict(), clock=Clock())
    assert restored.rollback("triage", DECISION)["candidate"] == "triage@1"
    assert restored.adopted("triage")["candidate"] == "triage@1"


def test_a_rejection_keeps_its_reason_and_cannot_be_adopted():
    s = store()
    candidate = propose(s)
    assert s.reject(candidate["candidate"], "  ") == {"status": "refused", "reason": "no_reason"}
    rejected = s.reject(candidate["candidate"], "no gain on the matched set")
    assert rejected["status"] == "rejected"

    lessons = s.lessons("triage")
    assert len(lessons) == 1
    assert lessons[0]["reason"] == "no gain on the matched set"
    assert lessons[0]["body"] == {"steps": ["read", "judge"]}
    assert s.adopt(candidate["candidate"], "triage@1/1", DECISION) == {"status": "refused", "reason": "rejected"}


def test_a_rolled_back_version_can_be_compared_again_but_a_rejected_one_cannot():
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(second["candidate"], cases(wins=6))
    s.adopt(second["candidate"], compared["evidence"]["evidence"], DECISION)
    s.rollback("triage", DECISION)
    again = s.compare(second["candidate"], cases(wins=6, prefix="again"))
    assert again["status"] == "compared"
    assert again["evidence"]["baseline"] == "triage@1"

    rejected = propose(s, body={"steps": ["read", "judge", "lecture"]})
    s.reject(rejected["candidate"], "too slow")
    refused = s.compare(rejected["candidate"], cases(wins=6, prefix="rej"))
    assert refused["status"] == "refused" and refused["reason"] == "not_comparable"


def test_two_arms_produced_by_one_run_are_refused_and_the_cases_are_named():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    mixed = [
        {"case": "same", "scope": "triage", "baseline": {"outcome": "fail", "run": "r-1"},
         "candidate": {"outcome": "pass", "run": "r-1"}},
        {"case": "apart", "scope": "triage", "baseline": {"outcome": "fail", "run": "r-2"},
         "candidate": {"outcome": "pass", "run": "r-3"}},
    ]
    refused = s.compare(candidate["candidate"], mixed)
    assert refused["status"] == "refused" and refused["reason"] == "not_isolated"
    # Named, and only the case that shares its run: the isolated case beside it is not blamed.
    assert refused["cases"] == ["same"]
    # A refusal records nothing, so the candidate carries no evidence to adopt by (the store's one
    # piece of evidence is the first version's adoption, from `adopt_first`).
    assert s.candidate(candidate["candidate"])["evidence"] is None
    assert len(s.evidence("triage")) == 1


def test_a_version_is_not_measured_against_itself():
    s = store()
    adopted = adopt_first(s)
    before = s.candidate(adopted["candidate"])["evidence"]
    # The adopted version *is* the baseline, so both arms would be one procedure text.
    refused = s.compare(adopted["candidate"], cases(wins=5, prefix="self"))
    assert refused["status"] == "refused" and refused["reason"] == "compared_to_itself"
    assert refused["candidate"] == adopted["candidate"] and refused["version"] == 1
    # A refusal records nothing: the version still carries the evidence it was adopted on, and the
    # store gains no further piece.
    assert s.candidate(adopted["candidate"])["evidence"] == before
    assert len(s.evidence("triage")) == 1
    # A different version is still measured against that same baseline — the guard is about the
    # candidate being the baseline, not about the baseline existing.
    other = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(other["candidate"], cases(wins=5, prefix="other"))
    assert compared["status"] == "compared"
    assert compared["evidence"]["baseline"] == adopted["candidate"]
    assert compared["evidence"]["verdict"] == "passes"


def test_arms_from_distinct_runs_are_compared_and_the_evidence_counts_them():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    apart = [{"case": "c%d" % index, "scope": "triage", "baseline": {"outcome": "fail", "run": "base-%d" % index},
              "candidate": {"outcome": "pass", "run": "cand-%d" % index}} for index in range(5)]
    compared = s.compare(candidate["candidate"], apart)
    assert compared["status"] == "compared", compared
    evidence = compared["evidence"]
    assert (evidence["isolated"], evidence["unisolated"]) == (5, [])
    assert evidence["verdict"] == "passes" and evidence["wins"] == 5
    assert s.adopt(candidate["candidate"], evidence["evidence"], DECISION)["status"] == "adopted"


def test_evidence_names_the_cases_whose_isolation_could_not_be_established():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    # Three arms name their runs, two do not: the comparison is admitted — a bare outcome is every
    # caller that predates isolation — and the evidence says which cases it could not place rather
    # than counting them as isolated.
    mixed = [
        {"case": "named-0", "scope": "triage", "baseline": {"outcome": "fail", "run": "b0"},
         "candidate": {"outcome": "pass", "run": "c0"}},
        {"case": "named-1", "scope": "triage", "baseline": {"outcome": "fail", "run": "b1"},
         "candidate": {"outcome": "pass", "run": "c1"}},
        {"case": "half-named", "scope": "triage", "baseline": {"outcome": "fail", "run": "b2"},
         "candidate": {"outcome": "pass"}},
        {"case": "bare-0", "scope": "triage", "baseline": "fail", "candidate": "pass"},
        {"case": "bare-1", "scope": "triage", "baseline": "fail", "candidate": "pass"},
    ]
    compared = s.compare(candidate["candidate"], mixed)
    assert compared["status"] == "compared", compared
    evidence = compared["evidence"]
    assert evidence["isolated"] == 2
    assert evidence["unisolated"] == ["half-named", "bare-0", "bare-1"]
    assert evidence["verdict"] == "passes"            # the floor is still the matched population
    assert evidence["cases"] == 5


def test_an_arm_naming_its_run_but_not_its_outcome_is_refused_not_read_as_a_failure():
    """The gate's blocking finding, as a test: a missing baseline outcome used to be five wins."""
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    unmeasured = [{"case": "c%d" % index, "scope": "triage", 
                   "baseline": {"run": "base-%d" % index},          # names a run, states no outcome
                   "candidate": {"outcome": "pass", "run": "cand-%d" % index}}
                  for index in range(5)]
    refused = s.compare(candidate["candidate"], unmeasured)
    assert refused["status"] == "refused" and refused["reason"] == "no_outcome"
    assert refused["cases"] == ["c%d" % index for index in range(5)]
    assert s.candidate(candidate["candidate"])["evidence"] is None
    assert len(s.evidence("triage")) == 1               # only `adopt_first`'s own comparison
    # The other direction is admitted: a stated outcome on both arms is a measurement.
    measured = [{"case": "m%d" % index, "scope": "triage", 
                 "baseline": {"outcome": "fail", "run": "b-%d" % index},
                 "candidate": {"outcome": "pass", "run": "c-%d" % index}} for index in range(5)]
    assert s.compare(candidate["candidate"], measured)["status"] == "compared"


def test_a_reader_cannot_move_the_store_by_mutating_what_it_was_handed():
    s = store()
    proposed = propose(s)
    record = s.candidate(proposed["candidate"])
    record["body"]["steps"].append("injected")
    record["status"] = procedures.ADOPTED
    assert s.candidate(proposed["candidate"])["body"] == {"steps": ["read", "judge"]}
    assert s.candidate(proposed["candidate"])["status"] == procedures.CANDIDATE


def test_the_store_round_trips_through_its_own_record():
    s = store()
    adopt_first(s)
    candidate = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(candidate["candidate"], cases(wins=6))
    restored = procedures.Procedures.from_dict(s.to_dict(), clock=Clock())

    assert restored.adopted("triage")["candidate"] == "triage@1"
    assert len(restored.evidence("triage")) == len(s.evidence("triage")) == 2
    adopted = restored.adopt(candidate["candidate"], compared["evidence"]["evidence"], DECISION)
    assert adopted["status"] == "adopted"
    assert restored.rollback("triage", DECISION)["candidate"] == "triage@1"


# -- applicability enforced against the cases ----------------------------------------------------


def scoped(store, applicability, body=None):
    """A candidate that claims `applicability` rather than the helper's default triage scope."""
    return propose(store, body=body if body is not None else {"steps": ["read", "judge"]},
                   applicability=applicability)


def test_cases_outside_the_claimed_scope_are_refused_by_name_and_record_nothing():
    s = store()
    adopt_first(s)
    candidate = scoped(s, {"scope": "triage"})
    outside = [{"case": "inbox-0", "scope": "inbox", "baseline": "fail", "candidate": "pass"},
               {"case": "inbox-1", "scope": "", "baseline": "fail", "candidate": "pass"}]
    compared = s.compare(candidate["candidate"], cases(wins=3) + outside)

    assert compared["status"] == "refused", compared
    assert compared["reason"] == "not_applicable"
    assert compared["scope"] == "triage"
    assert compared["cases"] == ["inbox-0", "inbox-1"]
    assert compared["claimed"] == {"scope": "triage"}
    # Nothing was recorded: evidence gathered elsewhere must not become the record a swap cites.
    assert len(s.evidence("triage")) == 1, [e["candidate"] for e in s.evidence("triage")]
    assert s.candidate(candidate["candidate"])["evidence"] is None


def test_a_case_that_states_no_scope_is_not_read_as_in_scope():
    s = store()
    adopt_first(s)
    candidate = scoped(s, {"scope": "triage"})
    silent = [{"case": "c%d" % index, "baseline": "fail", "candidate": "pass"} for index in range(5)]
    refused = s.compare(candidate["candidate"], silent)
    assert refused["status"] == "refused" and refused["reason"] == "not_applicable"
    assert refused["cases"] == ["c0", "c1", "c2", "c3", "c4"]

    stated = s.compare(candidate["candidate"], cases(wins=5))
    assert stated["status"] == "compared" and stated["evidence"]["verdict"] == "passes"


def test_the_evidence_says_which_applicability_it_enforced_and_which_it_could_not():
    s = store()
    adopt_first(s)
    candidate = scoped(s, {"scope": "triage", "when": "goal text present"})
    compared = s.compare(candidate["candidate"], cases(wins=5))["evidence"]
    assert compared["applicability"] == {"scope": "triage", "when": "goal text present"}
    assert compared["scope"] == "triage"
    assert compared["enforced"] == ["scope"]
    assert compared["unenforced"] == ["when"], "a prose limit must be named, not implied to be applied"

    # A candidate that claims nothing can be measured on anything, and its evidence says so rather
    # than borrowing the previous comparison's apparent rigour.
    open_ended = s.propose("triage", {"steps": ["read", "anywhere"]}, {"source": "x.md", "trust": "trusted"}, {})
    everywhere = [{"case": "x%d" % index, "baseline": "fail", "candidate": "pass"} for index in range(5)]
    bare = s.compare(open_ended["candidate"], everywhere)["evidence"]
    assert bare["applicability"] == {}
    assert bare["scope"] is None
    assert bare["enforced"] == [] and bare["unenforced"] == []


def test_a_scope_that_names_nothing_is_refused_when_the_candidate_is_proposed():
    s = store()
    blank = s.propose("triage", {"steps": ["read"]}, {"source": "x.md", "trust": "trusted"}, {"scope": "   "})
    assert blank["status"] == "refused" and blank["reason"] == "bad_applicability"
    numbered = s.propose("triage", {"steps": ["read"]}, {"source": "x.md", "trust": "trusted"}, {"scope": 3})
    assert numbered["reason"] == "bad_applicability"
    # Present-but-null is a claim the caller set, not an absent one: read as absent it becomes the
    # one claim nothing is checked against, and a candidate the store treats as unrestricted.
    nothing = s.propose("triage", {"steps": ["read"]}, {"source": "x.md", "trust": "trusted"}, {"scope": None})
    assert nothing["status"] == "refused" and nothing["reason"] == "bad_applicability", nothing
    listed = s.propose("triage", {"steps": ["read"]}, {"source": "x.md", "trust": "trusted"}, ["scope"])
    assert listed["reason"] == "bad_applicability"
    assert s.versions("triage") == [], "a refused claim must not become a version"


# -- trust: an externally supplied procedure is not a trusted one --------------------------------


def test_a_proposal_stating_no_trust_is_refused():
    s = store()
    unstated = s.propose("triage", {"steps": ["read"]}, {"source": "x.md"})
    assert unstated["status"] == "refused" and unstated["reason"] == "no_trust"
    explicit = s.propose("triage", {"steps": ["read"]}, {"source": "x.md", "trust": None})
    assert explicit["reason"] == "no_trust"
    assert s.versions("triage") == []


def test_a_trust_that_is_neither_value_is_refused():
    s = store()
    refused = s.propose("triage", {"steps": ["read"]}, {"source": "x.md", "trust": "probably"})
    assert refused["status"] == "refused" and refused["reason"] == "bad_trust"
    assert refused["trust"] == "probably"
    assert s.versions("triage") == []


def test_the_trust_travels_with_the_version_normalised():
    s = store()
    proposed = propose(s, trust=" Trusted ")
    assert s.candidate(proposed["candidate"])["provenance"]["trust"] == "trusted"


def test_an_external_candidate_is_measured_and_kept_but_never_adopted():
    s = store()
    adopt_first(s)  # a trusted baseline exists, so what refuses this is the origin and not the floor
    external = propose(s, body={"steps": ["read", "fetch"]}, trust="external")
    compared = s.compare(external["candidate"], cases(wins=5))
    assert compared["evidence"]["verdict"] == "passes"
    assert compared["evidence"]["trust"] == "external"
    refused = s.adopt(external["candidate"], compared["evidence"]["evidence"], DECISION)
    assert refused["status"] == "refused" and refused["reason"] == "external_source"
    assert refused["trust"] == "external" and refused["source"] == "ops/probes/example.md"
    # The trusted procedure is still the adopted one, and the external version keeps body and evidence.
    assert s.adopted("triage")["candidate"] != external["candidate"]
    kept = s.candidate(external["candidate"])
    assert kept["status"] == "candidate" and kept["evidence"]["evidence"] == compared["evidence"]["evidence"]


def test_a_record_written_before_the_rule_is_not_read_as_trusted():
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "judge"]})
    compared = s.compare(second["candidate"], cases(wins=5))
    assert compared["evidence"]["verdict"] == "passes"
    legacy = s.to_dict()
    for versions in legacy["procedures"].values():
        for record in versions:
            if record["candidate"] == second["candidate"]:
                record["provenance"].pop("trust", None)
    restored = procedures.Procedures.from_dict(legacy, clock=Clock())
    refused = restored.adopt(second["candidate"], compared["evidence"]["evidence"], DECISION)
    assert refused["status"] == "refused" and refused["reason"] == "trust_unrecorded"
    assert refused["trust"] == "unknown"


def test_the_index_names_what_the_store_holds_rather_than_needing_to_be_told():
    """A host cannot ask about a procedure it cannot name, so the store has to list its own."""
    s = store()
    assert s.index() == {"procedures": [], "count": 0}
    adopt_first(s)                                              # triage@1 adopted
    second = propose(s, body={"steps": ["read", "name what is unresolved"]})
    other = propose(s, name="digest", body={"steps": ["collect"]})
    s.reject(other["candidate"], "too thin to be worth measuring")

    index = s.index()
    assert [row["procedure"] for row in index["procedures"]] == ["triage", "digest"]
    assert index["count"] == 2
    triage = index["procedures"][0]
    assert triage["versions"] == 2 and triage["candidates"] == 1
    assert triage["adopted"]["candidate"] == "triage@1"
    # The summary has to agree with the detailed read it summarises, not with a counter beside it.
    assert triage["adopted"]["digest"] == s.adopted("triage")["digest"]
    assert triage["evidence"] == len(s.evidence("triage")) == 1
    assert second["candidate"] == "triage@2"
    assert index["procedures"][1]["adopted"] is None
    assert index["procedures"][1]["rejected"] == 1


def test_the_index_figures_follow_a_rollback_rather_than_a_running_total():
    s = store()
    adopt_first(s)
    second = propose(s, body={"steps": ["read", "summarise"]})
    compared = s.compare(second["candidate"], cases(wins=5))
    assert s.adopt(second["candidate"], compared["evidence"]["evidence"], DECISION)["status"] == "adopted"
    assert s.index()["procedures"][0]["adopted"]["candidate"] == "triage@2"

    assert s.rollback("triage", DECISION)["status"] == "rolled_back"
    triage = s.index()["procedures"][0]
    assert triage["adopted"]["candidate"] == "triage@1"
    assert triage["rolled_back"] == 1
    assert triage["adopted"]["digest"] == s.candidate("triage@1")["digest"]


# -- the decision that changes what is followed ---------------------------------------------------

#: The increment's last clause, `no automatic production self-modification`, is the one rule here the
#: evidence cannot carry: *who decided* is not a property of the cases. These three readings are the
#: check, and each one mutates a different half of it.

def test_an_adoption_that_names_no_decider_is_refused():
    s = store()
    first = propose(s, body={"steps": ["read"]})
    evidence_id = s.compare(first["candidate"], cases(ties=5))["evidence"]["evidence"]
    refused = s.adopt(first["candidate"], evidence_id)
    assert (refused["status"], refused["reason"]) == ("refused", "no_decision")
    assert refused["candidate"] == first["candidate"]
    assert s.adopted("triage") is None
    assert [v["status"] for v in s.versions("triage")] == ["candidate"]


def test_a_decision_has_to_name_who_decided_and_on_what_basis():
    s = store()
    first = propose(s, body={"steps": ["read"]})
    evidence_id = s.compare(first["candidate"], cases(ties=5))["evidence"]["evidence"]
    half = s.adopt(first["candidate"], evidence_id, {"by": "owner"})
    assert (half["status"], half["reason"], half["field"]) == ("refused", "bad_decision", "why")
    blank = s.adopt(first["candidate"], evidence_id, {"by": "   ", "why": "looked right"})
    assert (blank["status"], blank["field"]) == ("refused", "by")
    prose = s.adopt(first["candidate"], evidence_id, "the owner said so")
    assert (prose["status"], prose["field"]) == ("refused", "decision")
    assert s.adopted("triage") is None


def test_an_adoption_records_its_decision_and_the_index_says_it_was_decided():
    s = store()
    first = propose(s, body={"steps": ["read"]})
    evidence_id = s.compare(first["candidate"], cases(ties=5))["evidence"]["evidence"]
    took = s.adopt(first["candidate"], evidence_id, {"by": "  owner ", "why": " matched  cases "})
    assert took["status"] == "adopted"
    assert took["decision"] == {"by": "owner", "why": "matched cases"}
    record = s.adopted("triage")
    assert record["decision"]["by"] == "owner" and record["decision"]["at"] == record["adopted"]
    row = s.index()["procedures"][0]["adopted"]
    assert row["decided"] is True and row["decision"]["why"] == "matched cases"

    # A record adopted before this rule is named undecided rather than mistaken for a decided one.
    legacy = s.to_dict()
    del legacy["procedures"]["triage"][0]["decision"]
    old = procedures.Procedures.from_dict(legacy)
    told = old.index()["procedures"][0]["adopted"]
    assert told["candidate"] == "triage@1" and told["decided"] is False and told["decision"] is None


def adopt_next(store, steps, prefix="n"):
    """A second (or third) version adopted over the one the store already follows."""
    candidate = propose(store, body={"steps": steps})
    compared = store.compare(candidate["candidate"], cases(wins=6, prefix=prefix))
    adopted = store.adopt(candidate["candidate"], compared["evidence"]["evidence"], DECISION)
    assert adopted["status"] == "adopted"
    return candidate["candidate"]


def test_a_preserved_prior_cannot_be_rejected_out_from_under_a_rollback():
    """Rejecting the version a rollback restores leaves the assistant following refused text.

    Measured before this rule: `reject('triage@1', '…')` answered `rejected` on the superseded
    version, and a rollback then restored it — `adopted()` reported `triage@1` carrying
    `rejected_because`, and `lessons()` offered the version the assistant was following as a lesson.
    """
    s = store()
    adopt_first(s)
    second = adopt_next(s, ["read", "judge"])

    refused = s.reject("triage@1", "we do not want the one-step wording")
    assert refused == {"status": "refused", "reason": "preserved",
                       "candidate": "triage@1", "adopted": second}
    assert s.candidate("triage@1")["status"] == "superseded"
    assert s.adopted("triage")["candidate"] == second

    # The prior the refusal names is still the one a rollback restores, and it carries no refusal.
    rolled = s.rollback("triage", DECISION)
    assert rolled["status"] == "rolled_back" and rolled["candidate"] == "triage@1"
    restored = s.candidate("triage@1")
    assert restored["status"] == "adopted" and "rejected_because" not in restored
    assert [lesson["candidate"] for lesson in s.lessons("triage")] == []


def test_the_chain_two_steps_back_is_preserved_too():
    """`history` holds only the immediately displaced version, so the guard has to walk it.

    A guard that read the adopted record's own `history` would leave `triage@1` rejectable behind
    A -> B -> C, and the second rollback reaches exactly that version.
    """
    s = store()
    adopt_first(s)
    adopt_next(s, ["read", "judge"], prefix="b")
    third = adopt_next(s, ["read", "judge", "explain"], prefix="c")

    refused = s.reject("triage@1", "stale wording")
    assert refused["status"] == "refused" and refused["reason"] == "preserved"
    assert refused["adopted"] == third
    assert s.candidate("triage@1")["status"] == "superseded"


def test_a_rejected_prior_already_on_disk_is_refused_rather_than_restored():
    """A store written before the rule can hold the contradiction; rollback names it, never follows it."""
    s = store()
    adopt_first(s)
    second = adopt_next(s, ["read", "judge"])

    # What an older store can contain: the superseded prior marked rejected by the pre-fix `reject`.
    poisoned = s.to_dict()
    poisoned["procedures"]["triage"][0]["status"] = procedures.REJECTED
    poisoned["procedures"]["triage"][0]["rejected_because"] = "refused while it was the prior"
    old = procedures.Procedures.from_dict(poisoned)

    refused = old.rollback("triage", DECISION)
    assert refused == {"status": "refused", "reason": "prior_rejected", "candidate": "triage@1",
                       "why": "refused while it was the prior"}
    assert old.adopted("triage")["candidate"] == second
    assert old.candidate("triage@1")["status"] == procedures.REJECTED


def test_a_version_never_adopted_is_still_rejectable():
    """The guard is the rollback lineage, not "anything beside an adopted version"."""
    s = store()
    adopt_first(s)
    aside = propose(s, body={"steps": ["read", "summarise"]})

    took = s.reject(aside["candidate"], "wrong shape for this step")
    assert took["status"] == "rejected" and took["why"] == "wrong shape for this step"
    assert [lesson["candidate"] for lesson in s.lessons("triage")] == [aside["candidate"]]
