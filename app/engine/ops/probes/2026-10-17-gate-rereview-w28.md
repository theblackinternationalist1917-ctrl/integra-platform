# The re-review of the ungated commits (W2.8) — what the gate found, and what closed it

**Question.** The lane's Next line made this the next action once Codex's 5-hour window reopened:
re-review the commits that landed **UNGATED** on 2026-10-17 — engine `cbd57c6` (W2.3d) and `7a17a07`
(W2.4), app `0de3b76` (W2.3e) and `0334857` (W2.3f) — under the pattern of L0, which re-reviewed the
six ungated landing commits in two runs (one per tree, different `--base`).

**Answer.** The gate ran four times. Two of the runs *are* the re-review (a third is the gate over this
tick's own change, and one is recorded below for completeness). It raised **two blocking findings — one
per half — and one non-blocking**; both blocking ones are fixed and landed in this tick, and the
non-blocking one is queued as W2.9.

| run | scope | report | rc | s | verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | engine `d19410c..HEAD` | `ops/reviews/review-20261017T035854Z.md` | 0 | 82 | **NEEDS_WORK** |
| 2 | app `f8d996a..HEAD` | `ops/reviews/review-20261017T040053Z.md` | 0 | 91 | **NEEDS_WORK** |
| 3 | working tree, both trees (this tick's change) | `ops/reviews/review-20261017T040833Z.md` | 0 | 106 | **READY** |
| — | engine `d19410c..HEAD` at 03:40:29Z (the first attempt, after the reset time) | `ops/reviews/review-20261017T034029Z.md` | — | — | see below |

The 03:40:29Z attempt is not in the table's sequence: it is an earlier call made at the moment the window
reopened and it produced no `REVIEW_RESULT` line in this tick's capture, so only its report file is
cited. It is named here rather than dropped, because a gate attempt that produced something is part of
the record.

## The findings

**E1 (blocking) — an unexamined goal received a favourable status.** `grounding.py:107`: a plan whose
goals carry no `detail` walked every node, skipped each, and fell through to
`status: no_unsupported_found` with `checked: 0`. The note then said *"All 0 goals read were found
consistent with the sources"* and attributed the unread goal to the **bound** it had never reached.
Reproduced with the reviewer's own command before accepting it:

```
status: no_unsupported_found | checked: 0 | unreadable: —
note: All 0 goals read were found consistent with the sources; this is not a claim that the plan is
correct. 1 goal(s) past the 16-goal bound were not examined.
```

Fixed in engine `24529d1`: `check()` now reports `unchecked` when nothing was read, counts
`unreadable` (no detail text) and `past_bound` apart, and `_unexamined()` names which of the two left a
goal unread. After the fix the same reproduction reads:

```
status: unchecked | checked: 0 | unreadable: 1
note: No goal was read against the sources, so nothing was examined. This is not a pass.
1 goal(s) with no text to read were not examined.
```

**E2 (blocking) — a failed source check read as a quiet one**, at both call sites the reviewer named:
`goalsWizard.js:108` and `goalsBranchAi.js:41` both swallowed the request with `.catch(() => null)`, so
an engine failure, an unsupported op or a timeout presented a plan nobody had read as one whose sources
raise nothing. Reproduced at the branch: a rejecting `sourceCheck` returned the flash
`["Writing this branch…","Branch written"]`; reproduced at the wizard (this is the same finding's other
call site, not a separate one): `{"hidden":true,"visibleText":[]}` — no card at all. Fixed in app
`50ea761` via `uncheckedReport(error)` in `goalsGrounding.js` — `null` keeps its distinct meaning of
"not asked" (a plan with no material), and a failure surfaces in the card and the flash, and the plan
still opens.

**N1 (non-blocking) — W2.4's named timeout is unreachable when the queue stays empty.**
`tests/test_runtime_shutdown.py:53`: `rows.get(timeout=…)` raises `queue.Empty` before execution reaches
`waiting.message(...)`, so an expired ceiling still leaks a symptom (`Empty ''`, reproduced here) rather
than naming the ceiling. This is a **hole in W2.4's own sweep** — W2.4 greped for
`^E +(StopIteration|IndexError)` and the 0-second falsification skipped this loop entirely, which is why
its "0 StopIteration/IndexError leaked" reading was true and incomplete. Queued as **W2.9** in the
reviewer's own words rather than fixed in this tick (one item per tick, rule 3).

## Falsifications

Every fix was mutated and required to fail on its own assertion, with the file restored from a `/tmp`
copy (never `git checkout --`) and compared by `md5`/`cmp`:

| mutation | expected red | observed |
| --- | --- | --- |
| `grounding.py`: the `checked == 0` guard reverted to the old expression | `test_a_plan_with_nothing_to_read_is_unchecked_not_a_pass` | **rc=1**, that test only |
| `grounding.py`: the tail attributed wholly to the bound (`total` as if all were past it) | `test_a_goal_with_no_detail_is_not_reported_as_past_the_bound` | **rc=1**, that test only |
| app: `goalsWizard.js` back to `.catch(() => null)` | `a wizard whose source check fails says so…` | **rc=1**, 13/14 pass, that test only |
| app: `goalsBranchAi.js` back to `.catch(() => null)` | `a branch rewrite whose source check fails names that…` | **rc=1**, 13/14 pass, that test only |

`grounding.py` restored byte-for-byte (md5 `0e85bdb4624272b29b317692fdbf819a` in every phase);
`goalsWizard.js` md5 `50820474fe705bcbe4c639638af313e4`, `goalsBranchAi.js` md5
`95375c32ee07b7351df75071e5b566b4`. The gate's own run 3 independently reports that both engine
regressions "fail against the pre-change implementation loaded in memory".

## Readings

- Engine `pytest -q` **rc=0, 1097 collected / 3 skipped** (count re-derived with `--collect-only`: the
  per-file counts sum to 1097 and the four `tests/test_docs.py` pins were moved 1095 → 1097 in the same
  commit).
- App `npm run check` rc 0; `npm test` **914 passed / 0 failed** (911 + 3); `npm run smoke` rc 0.
- Gate on this change (working tree, both trees): **READY**, 106 s, no blocking and no non-blocking
  findings.
- B5/B6 were set aside before run 3 so the reviewer saw this tick's change and not another session's,
  and restored afterwards: `cmp` identical **5 of 5**, both stashes dropped, `git status` back to the
  same two/three dirty paths.
- spend=$0 — no provider call; the four Codex runs ride the operator's ChatGPT window.
- Re-run lines: `bash ops/codex_review.sh --base d19410c` (engine half);
  `CODEX_REVIEW_REPO="$HOME/Documents/Integra GUI" CODEX_REVIEW_BRIEF="$HOME/Documents/Experimental
  Harness/ops/REVIEW_CHARTER.md" CODEX_REVIEW_SUITE="npm run check && npm test" bash ops/codex_review.sh
  --base f8d996a` (app half; its report is written inside the app repo and moved here — blocker B8);
  `CODEX_REVIEW_REPOS="$HOME/Documents/Experimental Harness:$HOME/Documents/Integra GUI" bash
  ops/codex_review.sh` (this change).

## What this does not show

- **No live model ran.** The engine's judge is injected in every test and the app's report is injected in
  every test, so what is established is the *shape* of the report and its surface, not a real plan read
  against real material. That link needs a provider key.
- **The app suite was not verified by the reviewer.** Its `npm run check && npm test` reported "All
  checks passed" for the structural half and then stalled without a summary, which it interrupted
  (`exit 1`, **UNVERIFIED**) — the same stall its earlier app-half runs hit, and not this diff's defect;
  this lane ran the same suite to completion (`914 passed / 0 failed`, rc 0) and the reviewer's
  targeted grounding files were `17 passed / 0 failed`.
- **The engine suite under the reviewer's sandbox** dies at `tests/conftest.py`'s
  `security create-keychain` (exit 206) and is reported UNVERIFIED by the gate every round; the lane's
  own full-suite run is the reading above.
- **No packaged-app proof.** This tick changed the renderer and the engine source; no runtime was
  rebuilt and no app was installed, so the installed `0.1.9` still carries the pre-fix engine
  (md5 `66907a23…`) and the pre-fix renderer. The next packaged sign-off inherits that.
- **The `unchecked` render for a failed check was not driven on screen** — it is exercised at the unit
  and surface level only (the same class of gap W2.3h closed for the *report*, not for the failure path).

## A tooling note for the next tick

`grep -rn "1095" .` in this repo dumps megabytes: `.claude/worktrees/…` holds **tracked** copies of the
engine whose numeric tables contain the literal, so a literal hunt must name its files (or `git grep`
with an explicit path) or it burns the context on one search. This cost two calls here. The lane's
`.venv`/`node_modules` exclusions were not enough; `.claude/` is the new one.
