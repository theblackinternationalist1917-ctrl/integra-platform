# W11.3 — increment 10: a comparison whose two arms share a run is refused, not recorded

**Question.** Increment 10 asks for *isolated* matched comparisons. The store landed in `bbd7e21`
with versioned candidates, provenance, applicability, matched comparison, evidenced adoption and
rollback — and it took the outcomes a host handed it with no way to say whether the two arms were
measured apart. Does the store enforce the isolation the requirement names, and what does its evidence
say about a comparison whose isolation cannot be established?

**Answer.** It enforces the one thing it can observe from what a caller supplies, and it reports the
rest instead of implying it. An arm may name the run that produced it; two arms naming the same run are
refused by name; an arm that names no run is measured and counted in `unisolated`, so a piece of
evidence states how much of itself isolation was shown for. The verdict rule is unchanged — the floor
stays on the matched population — because moving it would re-title comparisons already recorded.

## What changed

`src/integra_runtime/procedures.py`:

| rule | mechanism | reading that proves it |
| --- | --- | --- |
| an arm may name its run | `_arm()` reads `{"outcome"/"result": ..., "run": ...}`; a bare outcome is still admitted | `test_arms_from_distinct_runs_are_compared_and_the_evidence_counts_them` |
| two arms in one run are refused | `compare` returns `reason: not_isolated` with the case ids, before any scoring, recording nothing | `test_two_arms_produced_by_one_run_are_refused_and_the_cases_are_named` |
| isolation that could not be established is named | evidence carries `isolated` (count) and `unisolated` (case ids) | `test_evidence_names_the_cases_whose_isolation_could_not_be_established` |
| an arm with no outcome is unmeasured, not failed | `_MISSING` sentinel; `compare` returns `reason: no_outcome` with the case ids | `test_an_arm_naming_its_run_but_not_its_outcome_is_refused_not_read_as_a_failure` |
| a decision reaches a host | the wire carries the arm records unchanged and the durable evidence holds the counts | `test_isolation_survives_the_wire_in_both_directions` |

The last row is the gate's blocking finding on `5ee349f`, not this tick's original design: a record
arm carrying only `run` defaulted its outcome to `None`, `_outcome(None)` is `fail`, so five unmeasured
baselines read as five candidate wins and `adopt` took them. Reproduced as the reviewer wrote it, fixed
in `aed6a8e`, and pinned by the test named above.

## Measured

- Targeted: `tests/test_runtime_procedures.py` + `tests/test_runtime_procedures_wire.py` — **rc=0,
  38 passed** (20 + 5 new before the gate round; +1 for the gate's finding).
- Full engine suite: **rc=0, 1404 collected** — and the four `tests/test_docs.py` suite-size pins agree
  for the first time in three ticks (they read 1371 against 1384/1386/1399 in W11.2 and W9.2/W9.3).
- Falsifications, each red on its own named tests, `procedures.py` restored md5-identical:

| mutation | red |
| --- | --- |
| the shared-run refusal removed (`if False:`) | 2 — the engine test and the wire test |
| `isolated` blanked | 3 |
| `unisolated` emptied | 1 |
| arms read without their run (`_outcome(...), None`) | 4 |
| the `no_outcome` refusal removed | 2 |
| `None` restored in place of the `_MISSING` sentinel | 2 |

  Restores: `76a21b00575f34a9fa7496b598f5a891` (first sweep) and `b949a709cfd0bec0284e2a28b37055bd`
  (second), `cmp`-identical, both files green afterwards.
- Gate: **NEEDS_WORK** on `5ee349f` (`ops/reviews/review-20261022T104138Z.md`, 57 s, one blocking
  finding, no non-blocking) → fixed in `aed6a8e` → **READY** on `aed6a8e`
  (`ops/reviews/review-20261022T104645Z.md`, 70 s). The gate's own suite reading is UNVERIFIED
  (`security create-keychain` kills its sandbox at `tests/conftest.py:23`); its two targeted runs were
  green (37 passed, and the procedure tests alone).

## What this does not show

- **No host calls the store.** Nothing in the app or the work-order dispatcher proposes, compares,
  adopts or rolls back, so no packaged behaviour moved, nothing was rebuilt, packaged or installed, and
  no evidence here comes from the installed app.
- **Isolation is a name the caller supplies, not an observation.** The store cannot see a run; it can
  only refuse two arms that name the *same* run. A host that runs both arms in one run and names them
  differently is indistinguishable from an honest one — this is a record that can be checked, not a
  sandbox.
- The floor, the regression allowance and the verdict rule are untouched, so a comparison that admitted
  only bare outcomes still passes on its counts with `unisolated` naming every case. Whether adoption
  should also require a minimum *isolated* population is a policy decision the owner has not made, and
  it is not taken here.
- spend=$0 (no model call).

Re-run:

```
PYTHONPYCACHEPREFIX=/tmp/pyc .venv/bin/python -m pytest -q tests/test_runtime_procedures.py tests/test_runtime_procedures_wire.py
.venv/bin/python -m pytest -q            # 1404 collected, rc=0
bash ops/codex_review.sh aed6a8e
```
