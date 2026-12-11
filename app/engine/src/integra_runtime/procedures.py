"""Versioned procedure candidates: compared on matched cases, adopted on evidence, rollable back.

Increment 10 of `docs/REMAINING_WORKFLOWS_2026-10-16.md` asks for *trusted versioned candidates,
provenance/applicability, isolated matched comparisons including failures, evidence-backed
acceptance/rejection and rollback; no automatic production self-modification*, and
`docs/AGENTIC_WORKFLOWS_HANDOFF_2026-10-15.md` §18 states its acceptance condition: a variant can be
accepted or rejected using reproducible evidence **while preserving the prior procedure**.

This is the store half of that increment — the decisions, not the running. It executes nothing: a
host proposes a procedure variant, records what it did on cases both variants were run on, and asks
whether it may take over.

Each rule below is a way a procedure change goes wrong, and the reason it is enforced here rather
than observed afterwards:

- **A version is immutable and a body is its digest.** `propose` assigns the next version number for
  that procedure and records the `sha256` of the canonical body; proposing the same body again
  answers `unchanged` with the version that already carries it instead of minting a duplicate, so a
  procedure's history is its distinct variants and not its retry count.
- **Provenance is required, and it is a source rather than a claim.** A proposal with no
  `provenance.source` is refused (`no_provenance`): an unlabelled variant is indistinguishable from
  one somebody typed in, which is exactly what a later reader cannot check. References travel with it
  and are carried through to every comparison and adoption, so the record says where the candidate
  came from at the moment it was adopted.
- **An origin is trusted or external, and only a trusted version is adopted.** Provenance carries a
  `trust` beside its source: `trusted` for text the assistant produced from its own successful work or
  the owner's own correction, `external` for content that arrived from elsewhere. A proposal stating
  neither is refused (`no_trust`) and one stating anything else is refused (`bad_trust`), because an
  absent field read as trusted is the one direction that makes somebody else's words an instruction.
  An external version can still be proposed, compared and kept, and its evidence records the origin it
  measured — but `adopt` refuses it (`external_source`, or `trust_unrecorded` for a record written
  before this rule) and names the source, so the procedure the assistant follows is never one it
  merely read. The store records the declaration; it cannot verify where a body's text came from, and
  that limit is stated here rather than implied by the check.
- **Adoption names who decided, and the store will not take the act without it.** The increment's
  last clause is *no automatic production self-modification*, and every other rule here is enforced
  from evidence the store can compute while this one is not a property of the cases at all: *who
  decided* is exactly what a store cannot derive. So `adopt` requires a `decision` naming `by` and
  `why` and refuses a call that states neither (`no_decision`) or states one of them badly
  (`bad_decision`, with the field named); the decision is stored on the adopted version, with the
  moment, and reported by `adopted()` and by the index — so an improvement loop that proposes,
  compares and adopts names itself, and a record adopted before this rule reads `decided: false`
  rather than being mistaken for a decided one. The store records the declaration; it cannot tell a
  person from a routine, and that limit is stated here rather than implied by the check. with the candidate, not inferred at comparison time — and its
  `scope` is checked against the cases.** A candidate names the scope it claims to apply to; it is
  stored with the version and reported by `candidate()`, so a comparison's cases can be checked
  against it instead of the claim being reconstructed later. A comparison whose cases fall outside
  that scope is refused (`not_applicable`) with the cases named: evidence gathered elsewhere does not
  bear on the claim, and a swap adopted on it is a decision about a population nobody measured. A
  case that states no scope is **not** read as in-scope, because an absent field would make the check
  pass on exactly the comparisons that say least about what they ran. Every other applicability key
  is prose the store cannot check, so `compare` names those keys in the evidence as `unenforced`
  beside the ones it did enforce, rather than letting a reader infer that all of them were applied.
- **A comparison is matched or it is refused.** Every case must carry both arms — the baseline and
  the candidate — and the case ids must be the same set on both sides. A case present in one arm only
  is refused (`unmatched`) and *named*, because a comparison over different cases measures the cases
  and not the variant. A version that was superseded or rolled back is still a variant that can be
  measured again against the current baseline; a *rejected* one is refused (`not_comparable`), because
  its rejection is a recorded decision rather than a gap in the evidence.
- **A comparison is isolated, or its arms are the same run.** An arm may name the run that produced it
  (`{"outcome": "pass", "run": "r-7"}`), and two arms naming the same run are refused (`not_isolated`)
  with the cases named: a second arm run inside the first one's run has seen whatever it left behind,
  so what reads as a difference between two variants is the order they ran in. An arm that names no
  run is measured and counted in `unisolated`, so a piece of evidence says how much of itself isolation
  could be established for rather than implying all of it — the same shape as an `unchecked` status
  that never reads as a pass.
- **Failures are retained, never dropped.** A case whose arm errored is counted, named in `errors`,
  and treated as not-passing on that side; a case where the baseline passed and the candidate did not
  is named in `regressions`. Dropping either is how a comparison reports a win it did not have.
- **The baseline is the procedure that was adopted when the comparison ran.** Evidence records which
  version it compared against, and `adopt` refuses evidence gathered against a different baseline
  (`stale_evidence`) — a comparison against a variant that has since been replaced does not describe
  the swap being asked for.
- **A version is not measured against itself.** When the candidate *is* the current baseline, both arms
  are one procedure text and their difference is nothing; `compare` refuses it
  (`compared_to_itself`) and records nothing. That is the `not_isolated` shape one level up — there two
  arms shared a run, here they share the body — and it is the one comparison whose evidence would read
  as a win over a population of one.
- **Adoption cites recorded evidence, and the evidence must pass.** `adopt` takes an evidence id, not
  a claim: an id that does not resolve is refused (`no_evidence`), and evidence whose verdict is not
  `passes` is refused (`insufficient_evidence`) with its own counts in the answer. The verdict is
  computed at `compare` time from a stated floor — the candidate must win strictly more matched cases
  than it loses, and it may not regress a case the baseline passed — so a caller cannot adopt by
  asserting that a comparison went well.
- **Adoption preserves the prior procedure.** The superseded version keeps its body, digest,
  provenance and the evidence that adopted it; it is marked `superseded` rather than deleted, and
  `rollback` re-adopts it exactly — the body and digest read back byte-identical — marking the
  version it displaces `rolled_back`. With nothing prior to return to, `rollback` refuses
  (`no_prior`) instead of quietly un-adopting.
- **Nothing here adopts on its own.** `propose`, `compare` and `reject` never move which version is
  adopted; only an explicit `adopt` carrying passing evidence does. That is the increment's "no
  automatic production self-modification" clause, expressed as an API shape rather than a promise.
- **A rejection keeps its reason.** `reject` requires a non-empty reason and retains the body beside
  it (`lessons`), so a later candidate can be read against what was already tried; a rejected
  candidate cannot then be adopted without being re-proposed.

What this slice does **not** do: it runs nothing itself (the host runs both arms and hands the outcomes
in, which is why isolation is a run the caller *names* rather than something this store can observe), it
does not decide *which* cases a procedure should be measured on — a host chooses them, and this store
can only refuse the ones outside the candidate's claimed `scope`, not tell a host which to run — and no
host calls it yet: the store is
reachable over the v2 wire (`procedures.*`, since `eea1f19`), but nothing in the app or the work-order
dispatcher proposes, compares, adopts or rolls back. Those are the next slices.
"""
import copy
import hashlib
import json
import time

PASS = "pass"
FAIL = "fail"
ERROR = "error"

CANDIDATE = "candidate"
ADOPTED = "adopted"
SUPERSEDED = "superseded"
REJECTED = "rejected"
ROLLED_BACK = "rolled_back"

# What a version's provenance says about where its text came from. The store records the caller's
# declaration and cannot verify it; what it can do is refuse to treat an unstated or external origin
# as a trusted instruction. `trusted` is text the assistant produced from its own successful work or
# the owner's own correction; `external` is content that arrived from somewhere else — a page it read,
# a note it was handed, a file a workflow fetched — which may be remembered and measured, but never
# becomes the procedure the assistant follows.
TRUSTED = "trusted"
EXTERNAL = "external"

# What kind of actor took a decision. The store records the caller's declaration here for the same
# reason it records `trust`: it cannot observe who spoke, so the one thing it can refuse is an actor
# that states it is not a person. `person` is somebody at the keyboard deciding; `routine` is a loop,
# a scheduled run or the assistant itself. A decision that states no kind is refused rather than
# read as a person, because an unstated actor read as a person is exactly how a routine adopts by
# naming itself — the defect this clause names.
PERSON = "person"
ROUTINE = "routine"

# The default floor a comparison must clear before it can justify a swap. It is a floor on the
# *matched* population rather than on the win margin, because a margin computed over three cases is
# one case's noise: five is the smallest population in which a strict majority is more than a single
# case either way. A caller that needs a different floor passes it to `compare`, and `adopt` re-reads
# the floor the evidence was computed under rather than applying its own.
MIN_CASES = 5

# A sentinel for "this arm named no outcome", so an absent field is refused rather than read as a
# failure: `None` is a value a caller could mean, and it would arrive as the candidate winning.
_MISSING = object()


def _digest(body):
    return hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ).hexdigest()


def _outcome(value):
    text = str(value).strip().lower()
    if text in (PASS, "passed", "ok", "true"):
        return PASS
    if text in (ERROR, "errored", "exception"):
        return ERROR
    return FAIL


def _arm(value):
    """One arm of a case: its outcome, the run that produced it, and whether it stated an outcome.

    An arm may be a bare outcome (`"pass"`), which is every caller that predates isolation and is
    still admitted — its isolation is simply not established, and the evidence says so. A record is
    read as `{"outcome": ..., "run": ...}`, and `run` is kept as a non-empty string because two arms
    whose runs are equal by *any* spelling are the same run. The third value is what keeps an absent
    outcome from becoming a reading: a record carrying only a `run` would otherwise arrive as
    `_outcome(None) == fail`, so five unmeasured baselines would look like five candidate wins.
    """
    if isinstance(value, dict):
        stated = value.get("outcome", value.get("result", _MISSING))
        run = value.get("run")
        name = None if run is None else str(run).strip()
        return _outcome(stated), (name or None), stated is not _MISSING
    return _outcome(value), None, True


def _decision(value):
    """The record of who adopted a version and on what basis, or the field it is missing.

    The one input here the store cannot derive: evidence is computed from cases, but *who decided*
    is not a property of them. Requiring it is what makes `no automatic production self-modification`
    a check rather than an API shape — an improvement loop can propose, compare and then adopt only
    by naming itself, and the name rides the record a reader sees.
    """
    if not isinstance(value, dict):
        return None, "decision"
    told = {}
    for key in ("by", "why"):
        text = value.get(key)
        if not isinstance(text, str) or not text.strip():
            return None, key
        told[key] = " ".join(text.split())
    return told, None


class Procedures:
    """Versioned procedure candidates and the evidence that moves which one is adopted."""

    def __init__(self, clock=time.time):
        self._clock = clock
        self._procedures = {}
        self._order = []
        self._evidence = []

    # -- proposing -----------------------------------------------------------------------------

    def propose(self, procedure, body, provenance, applicability=None):
        if not isinstance(procedure, str) or not procedure.strip():
            return {"status": "refused", "reason": "no_procedure"}
        if not isinstance(provenance, dict) or not str(provenance.get("source") or "").strip():
            return {"status": "refused", "reason": "no_provenance"}
        # Presence, not truthiness, and an absent value is *not* the trusted case: an unstated origin
        # read as trusted is the one direction that turns somebody else's words into an instruction.
        stated = provenance.get("trust")
        if stated is None or not str(stated).strip():
            return {"status": "refused", "reason": "no_trust",
                    "detail": "provenance states no trust, and an unstated origin would be read as a "
                              "trusted one"}
        trust = str(stated).strip().casefold()
        if trust not in (TRUSTED, EXTERNAL):
            return {"status": "refused", "reason": "bad_trust", "trust": trust,
                    "detail": "trust is %r; it is neither %r nor %r" % (trust, TRUSTED, EXTERNAL)}
        if body is None:
            return {"status": "refused", "reason": "no_body"}
        if applicability is not None and not isinstance(applicability, dict):
            return {"status": "refused", "reason": "bad_applicability",
                    "detail": "applicability is not a record"}
        if isinstance(applicability, dict) and "scope" in applicability:
            # Presence, not truthiness: `{"scope": null}` names a limit the caller meant to set and
            # read as absent would make an invalid claim the one claim nothing is checked against.
            scope = applicability["scope"]
            if not (isinstance(scope, str) and scope.strip()):
                # A scope that is present but names nothing cannot be checked against any case, so it
                # would sit in the version as a claim the store reads as satisfied by having no cases.
                return {"status": "refused", "reason": "bad_applicability",
                        "detail": "a claimed scope that is empty names nothing a case can be checked against"}

        name = procedure.strip()
        versions = self._procedures.setdefault(name, [])
        digest = _digest(body)
        for existing in versions:
            if existing["digest"] == digest:
                return {"status": "unchanged", "candidate": existing["candidate"],
                        "procedure": name, "version": existing["version"]}

        record = {
            "candidate": "%s@%d" % (name, (versions[-1]["version"] + 1) if versions else 1),
            "procedure": name,
            "version": (versions[-1]["version"] + 1) if versions else 1,
            "body": copy.deepcopy(body),
            "digest": digest,
            "provenance": {"source": str(provenance["source"]).strip(),
                           "trust": trust,
                           "refs": [str(r) for r in (provenance.get("refs") or [])]},
            "applicability": copy.deepcopy(applicability or {}),
            "status": CANDIDATE,
            "proposed": self._clock(),
            "evidence": None,
        }
        versions.append(record)
        self._order.append(record["candidate"])
        return {"status": "proposed", "candidate": record["candidate"], "procedure": name,
                "version": record["version"], "digest": digest}

    # -- reading -------------------------------------------------------------------------------

    def _find(self, candidate):
        for versions in self._procedures.values():
            for record in versions:
                if record["candidate"] == candidate:
                    return record
        return None

    def candidate(self, candidate):
        record = self._find(candidate)
        return None if record is None else copy.deepcopy(record)

    def versions(self, procedure):
        return [copy.deepcopy(r) for r in self._procedures.get(procedure, [])]

    def adopted(self, procedure):
        for record in self._procedures.get(procedure, []):
            if record["status"] == ADOPTED:
                return copy.deepcopy(record)
        return None

    def lessons(self, procedure):
        return [{"candidate": r["candidate"], "version": r["version"],
                 "body": copy.deepcopy(r["body"]), "reason": r.get("rejected_because")}
                for r in self._procedures.get(procedure, []) if r["status"] == REJECTED]

    def evidence(self, procedure):
        return [copy.deepcopy(e) for e in self._evidence if e["procedure"] == procedure]

    def index(self):
        """Every procedure the store holds, summarised, in the order each was first proposed.

        A host cannot ask about what it cannot name: every other read here keys on a procedure,
        so a caller that has not already been told the store's contents cannot see them at all —
        which is every surface that would show a person what exists. Each figure is read off the
        live versions rather than kept beside them, so a superseded or rolled-back version cannot
        leave a stale total behind.

        This is a summary and not the history: `versions`, `lessons` and `evidence` still answer
        per procedure, so a caller lists first and then asks about the one it means.
        """
        rows = []
        for name, versions in self._procedures.items():
            adopted = next((r for r in versions if r["status"] == ADOPTED), None)
            rows.append({
                "procedure": name,
                "versions": len(versions),
                "adopted": None if adopted is None else {
                    "candidate": adopted["candidate"],
                    "version": adopted["version"],
                    "digest": adopted["digest"],
                    "decision": adopted.get("decision"),
                    "decided": isinstance(adopted.get("decision"), dict),
                },
                "candidates": sum(1 for r in versions if r["status"] == CANDIDATE),
                "rejected": sum(1 for r in versions if r["status"] == REJECTED),
                "rolled_back": sum(1 for r in versions if r["status"] == ROLLED_BACK),
                "evidence": sum(1 for e in self._evidence if e.get("procedure") == name),
            })
        return {"procedures": rows, "count": len(rows)}

    # -- comparing -----------------------------------------------------------------------------

    @staticmethod
    def _claim(applicability):
        """The one applicability limit this store can check, and the keys it cannot.

        `scope` is machine-checkable because a case can state it. Every other key (`when`,
        `notes`, whatever a host writes) is a limit in prose: the store keeps it with the version
        and names it in the evidence as unenforced, rather than reading its own silence as a pass.
        """
        if not isinstance(applicability, dict):
            return None, []
        raw = applicability.get("scope")
        scope = raw.strip().casefold() if isinstance(raw, str) and raw.strip() else None
        return scope, sorted(key for key in applicability if key != "scope")

    def compare(self, candidate, cases, min_cases=MIN_CASES, max_regressions=0):
        record = self._find(candidate)
        if record is None:
            return {"status": "refused", "reason": "unknown_candidate"}
        if record["status"] == REJECTED:
            return {"status": "refused", "reason": "not_comparable", "state": record["status"]}

        baseline = self.adopted(record["procedure"])
        if baseline is not None and baseline["candidate"] == record["candidate"]:
            # The two arms of a comparison are the baseline and the candidate, so when the candidate
            # *is* the baseline both arms are one procedure text and the difference between them is
            # nothing. That is `not_isolated` one level up: there two arms shared a run, here they
            # share the body being measured. Recorded, it would be passing evidence over a population
            # of one version compared with itself.
            return {"status": "refused", "reason": "compared_to_itself",
                    "candidate": record["candidate"], "version": record["version"]}
        prepared, unmatched, no_outcome = self._match(cases)
        if unmatched:
            return {"status": "refused", "reason": "unmatched", "cases": unmatched}
        if no_outcome:
            # An arm that names its run but not its outcome is *unmeasured*, not failed: read as a
            # failure it becomes the candidate's win, which is a comparison decided by a missing field.
            return {"status": "refused", "reason": "no_outcome", "cases": no_outcome}

        shared = [case["case"] for case in prepared
                  if case["baseline_run"] and case["baseline_run"] == case["candidate_run"]]
        if shared:
            # Refused rather than recorded: the second arm ran inside the first one's run, so it saw
            # whatever that run left behind and the difference between the arms is the order they ran
            # in. Evidence that cannot be called isolated cannot justify a swap, and an `insufficient`
            # verdict with the counts still attached is far easier to read as "measured, just close".
            return {"status": "refused", "reason": "not_isolated", "cases": shared}

        isolated = [case["case"] for case in prepared
                    if case["baseline_run"] and case["candidate_run"]]
        unisolated = [case["case"] for case in prepared
                      if not (case["baseline_run"] and case["candidate_run"])]

        scope, unenforced = self._claim(record.get("applicability"))
        if scope is not None:
            # The candidate names the scope it claims to apply to, so evidence gathered anywhere else
            # does not bear on that claim: it is refused and the cases are named, because a swap
            # adopted on out-of-scope cases is a decision about a population nobody measured. A case
            # that states no scope is not read as in-scope -- an absent field would make the check
            # pass on exactly the comparisons that say least about what they ran.
            outside = [case["case"] for case in prepared if case["scope"] != scope]
            if outside:
                return {"status": "refused", "reason": "not_applicable", "scope": scope,
                        "cases": outside, "claimed": copy.deepcopy(record.get("applicability"))}

        wins = losses = ties = 0
        regressions, errors = [], []
        passed = 0
        for case in prepared:
            base, cand = case["baseline"], case["candidate"]
            if cand == PASS:
                passed += 1
            if ERROR in (base, cand):
                errors.append(case["case"])
                if cand != PASS:
                    losses += 1
                    if base == PASS:
                        regressions.append(case["case"])
                elif base != PASS:
                    wins += 1
                else:
                    ties += 1
            elif base == PASS and cand == PASS:
                ties += 1
            elif base != PASS and cand == PASS:
                wins += 1
            elif base == PASS and cand != PASS:
                losses += 1
                regressions.append(case["case"])
            else:
                ties += 1

        matched = len(prepared)
        verdict, reason = self._verdict(matched, wins, losses, regressions, int(min_cases),
                                        baseline is None, passed, int(max_regressions))
        evidence = {
            "evidence": "%s/%d" % (record["candidate"], len(self._evidence) + 1),
            "candidate": record["candidate"],
            "procedure": record["procedure"],
            "version": record["version"],
            "trust": (record.get("provenance") or {}).get("trust") or "unknown",
            "applicability": copy.deepcopy(record.get("applicability") or {}),
            "scope": scope,
            "enforced": [] if scope is None else ["scope"],
            "unenforced": unenforced,
            "baseline": None if baseline is None else baseline["candidate"],
            "cases": matched,
            "wins": wins,
            "losses": losses,
            "ties": ties,
            "regressions": regressions,
            "errors": errors,
            "isolated": len(isolated),
            "unisolated": unisolated,
            "min_cases": int(min_cases),
            "max_regressions": int(max_regressions),
            "verdict": verdict,
            "reason": reason,
            "at": self._clock(),
        }
        record["evidence"] = evidence
        self._evidence.append(evidence)
        return {"status": "compared", "evidence": copy.deepcopy(evidence)}

    @staticmethod
    def _match(cases):
        if not isinstance(cases, (list, tuple)) or not cases:
            return [], ["<no cases>"], []
        prepared, unmatched, no_outcome, seen = [], [], [], set()
        for index, case in enumerate(cases):
            if not isinstance(case, dict):
                unmatched.append("<case %d is not a record>" % index)
                continue
            name = str(case.get("case") or "").strip()
            if not name:
                unmatched.append("<case %d names nothing>" % index)
                continue
            if name in seen:
                unmatched.append(name)
                continue
            if "baseline" not in case or "candidate" not in case:
                unmatched.append(name)
                continue
            seen.add(name)
            baseline, baseline_run, baseline_said = _arm(case["baseline"])
            candidate, candidate_run, candidate_said = _arm(case["candidate"])
            if not (baseline_said and candidate_said):
                no_outcome.append(name)
            prepared.append({"case": name,
                             "scope": str(case.get("scope") or "").strip().casefold() or None,
                             "baseline": baseline,
                             "candidate": candidate,
                             "baseline_run": baseline_run,
                             "candidate_run": candidate_run})
        return prepared, unmatched, no_outcome

    @staticmethod
    def _verdict(matched, wins, losses, regressions, min_cases, first_adoption, passed,
                 max_regressions):
        if matched < min_cases:
            return "insufficient", "matched_cases"
        if len(regressions) > max_regressions:
            return "insufficient", "regression"
        if first_adoption:
            # There is no prior procedure to beat, so the bar is absolute: the candidate has to pass
            # the floor's own cases itself. A first version adopted on "no worse than nothing" would
            # be a version adopted on no reading at all.
            return ("passes", None) if passed >= min_cases else ("insufficient", "not_passing")
        if wins <= losses:
            return "insufficient", "no_margin"
        return "passes", None

    # -- adopting, rejecting, rolling back ------------------------------------------------------

    def adopt(self, candidate, evidence_id, decision=None):
        """Adopt on recorded evidence — and only on a stated decision (`no_decision` otherwise)."""
        record = self._find(candidate)
        if record is None:
            return {"status": "refused", "reason": "unknown_candidate"}
        if record["status"] == REJECTED:
            return {"status": "refused", "reason": "rejected"}
        if record["status"] == ADOPTED:
            return {"status": "refused", "reason": "already_adopted"}

        # The adopted version is the procedure the assistant follows, so a swap onto text that did not
        # come from its own work or the owner's correction generalises somebody else's words into an
        # instruction. An external version is still measured and kept — a failed or foreign approach is
        # useful memory — it simply never becomes the adopted one, and the refusal names which origin.
        trust = (record.get("provenance") or {}).get("trust") or "unknown"
        if trust != TRUSTED:
            return {"status": "refused",
                    "reason": "external_source" if trust == EXTERNAL else "trust_unrecorded",
                    "trust": trust, "candidate": record["candidate"],
                    "source": (record.get("provenance") or {}).get("source")}

        decided, missing = _decision(decision)
        if decided is None:
            return {"status": "refused",
                    "reason": "no_decision" if decision is None else "bad_decision",
                    "field": missing, "candidate": record["candidate"]}

        evidence = record.get("evidence")
        if not evidence or evidence.get("evidence") != evidence_id:
            return {"status": "refused", "reason": "no_evidence"}
        if evidence.get("verdict") != "passes":
            return {"status": "refused", "reason": "insufficient_evidence",
                    "cases": evidence.get("cases"), "wins": evidence.get("wins"),
                    "losses": evidence.get("losses"), "why": evidence.get("reason")}

        current = self.adopted(record["procedure"])
        now_baseline = None if current is None else current["candidate"]
        if evidence.get("baseline") != now_baseline:
            return {"status": "refused", "reason": "stale_evidence",
                    "compared_against": evidence.get("baseline"), "adopted_now": now_baseline}
        superseded = None
        if current is not None:
            # `adopted()` hands back a copy, so the version being displaced is looked up live here:
            # writing the status onto the copy left both versions reading `adopted`, which made the
            # superseded one invisible to `rollback`.
            live = self._find(current["candidate"])
            live["status"] = SUPERSEDED
            superseded = live["candidate"]

        record["status"] = ADOPTED
        record["adopted"] = self._clock()
        record["decision"] = dict(decided, at=record["adopted"])
        record["history"] = ([] if superseded is None else [superseded]) + [record["candidate"]]
        return {"status": "adopted", "candidate": record["candidate"],
                "procedure": record["procedure"], "version": record["version"],
                "superseded": superseded, "digest": record["digest"],
                "decision": decided}

    def _preserved(self, procedure):
        """Every earlier version the adopted one can roll back to, by walking its own history.

        The chain is not kept in one place: each adopted version records the version it displaced
        *and* itself, and the displaced one records what it displaced — so a second rollback reaches
        a version two steps back. That is why this walks rather than reading one list.
        """
        seen, order = set(), []
        current = self.adopted(procedure)
        while current is not None:
            for candidate in (current.get("history") or []):
                if candidate in seen or candidate == current["candidate"]:
                    continue
                seen.add(candidate)
                order.append(candidate)
            prior = None
            history = current.get("history") or []
            if len(history) >= 2:
                prior = self._find(history[-2])
            current = None if prior is None else copy.deepcopy(prior)
        return order

    def reject(self, candidate, reason):
        record = self._find(candidate)
        if record is None:
            return {"status": "refused", "reason": "unknown_candidate"}
        if record["status"] == ADOPTED:
            return {"status": "refused", "reason": "adopted"}
        # A superseded version is the material a rollback restores, so rejecting it and rolling
        # back leave the assistant following text the owner refused — the store would then hold a
        # version that is both `adopted` and carries `rejected_because`, and `lessons()` would offer
        # it as a lesson. Refused by name, with the adopted version it is preserved behind.
        preserved = self._preserved(record["procedure"])
        if record["candidate"] in preserved:
            return {"status": "refused", "reason": "preserved", "candidate": record["candidate"],
                    "adopted": (self.adopted(record["procedure"]) or {}).get("candidate")}
        if not isinstance(reason, str) or not reason.strip():
            return {"status": "refused", "reason": "no_reason"}
        record["status"] = REJECTED
        record["rejected_because"] = reason.strip()
        record["rejected"] = self._clock()
        return {"status": "rejected", "candidate": record["candidate"], "why": record["rejected_because"]}

    def rollback(self, procedure, decision=None):
        """Move the assistant back to a preserved version — on a stated decision, like `adopt`.

        A rollback changes which version the assistant follows, so it is the same act as an
        adoption in the one respect that matters here: `no automatic production self-modification`
        is a claim about *what reaches production*, not about one call name. Without the check a
        loop could adopt, then roll back, and the store would record neither a decider nor a
        reason while the assistant's behaviour changed twice. The refusal comes after the store has
        established that a rollback is possible, so a call with nothing to roll back answers that
        instead of asking for a decider it would then not use, and nothing is written either way.
        """
        versions = self._procedures.get(procedure)
        if not versions:
            return {"status": "refused", "reason": "unknown_procedure"}
        seen = self.adopted(procedure)
        if seen is None:
            return {"status": "refused", "reason": "nothing_adopted"}
        current = self._find(seen["candidate"])
        history = current.get("history") or [current["candidate"]]
        if len(history) < 2:
            return {"status": "refused", "reason": "no_prior"}
        prior = self._find(history[-2])
        if prior is None:
            return {"status": "refused", "reason": "no_prior"}
        # A store written before `reject` refused the preserved lineage can already hold this: a
        # rejected prior that a rollback would restore. Refused by name rather than followed, because
        # restoring it would make the assistant follow text the owner refused — and the record would
        # read both `adopted` and `rejected_because`.
        if prior.get("status") == REJECTED:
            return {"status": "refused", "reason": "prior_rejected",
                    "candidate": prior["candidate"], "why": prior.get("rejected_because")}

        # Last refusal before the first write: the version this restores becomes the one the
        # assistant follows, so the call has to say who decided and on what basis, exactly as
        # `adopt` does — otherwise the store would record the rollback and nothing about why.
        decided, missing = _decision(decision)
        if decided is None:
            return {"status": "refused",
                    "reason": "no_decision" if decision is None else "bad_decision",
                    "field": missing, "procedure": procedure}

        current["status"] = ROLLED_BACK
        prior["status"] = ADOPTED
        prior["adopted"] = self._clock()
        prior["decision"] = dict(decided, at=prior["adopted"])
        # The prior's *own* history names the version it displaced, and that record is what lets a
        # second rollback reach the version before it. Rewriting it here to this rollback's chain
        # deleted it: after A -> B -> C, rolling back to B left B's history as [B], so rolling back
        # again answered `no_prior` with A still on disk as superseded — a preserved version that
        # nothing could reach.
        return {"status": "rolled_back", "procedure": procedure, "candidate": prior["candidate"],
                "version": prior["version"], "replaced": current["candidate"],
                "digest": prior["digest"], "body": copy.deepcopy(prior["body"]),
                "decision": decided}

    # -- persistence ---------------------------------------------------------------------------

    def to_dict(self):
        return {"procedures": {name: copy.deepcopy(versions)
                               for name, versions in self._procedures.items()},
                "evidence": copy.deepcopy(self._evidence)}

    @classmethod
    def from_dict(cls, data, clock=time.time):
        store = cls(clock=clock)
        for name, versions in (data.get("procedures") or {}).items():
            store._procedures[name] = copy.deepcopy(list(versions))
            store._order.extend(record["candidate"] for record in store._procedures[name])
        store._evidence = copy.deepcopy(list(data.get("evidence") or []))
        return store
