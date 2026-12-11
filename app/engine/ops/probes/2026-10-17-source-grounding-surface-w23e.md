# Probe — the source-grounding report surfaced in the app (W2.3e)

**Question.** W2.3d left the engine able to say which of a plan's goals its sources do not ground
(`goals.source_check`, `integra_runtime/grounding.py`), but nothing the person sees had changed. Does
the app ask for that report, and does it put it on screen — for a new plan, and after a branch is
rewritten — without dressing a pass as a finding, or a check that could not run as one that passed?

**Answer.** Yes, for a plan made without staging, and for a branch rewrite. The app asks the engine
for the report and shows the goals as a question; a quiet report shows nothing at all.

## What was built, and where

| half | file | what it does |
| --- | --- | --- |
| main | `src/main/goals/branchPlanning.js` → `sourceCheck(planId)` | asks `goals.source_check` with the plan in the engine's own shape (`toEngine`) and the stored material; returns the report, or `null` **without asking** when the plan has no material |
| bridge | `src/main/goalsIpc.js`, `src/main/preload.js` | `goals:sourceCheck` — read-only, so no `after` and no reminder sweep |
| renderer | `src/renderer/js/goalsGrounding.js` | the report as a one-line flash (`groundingLine`) and as notice nodes (`groundingNotice`); `no_unsupported_found` → nothing, `unchecked` → the engine's own words |
| renderer | `src/renderer/js/goalsWizard.js` `completed()` | awaits the check and shows the goals in the "Plan saved" card beside the missing-milestone notice; a quiet check still opens the plan directly |
| renderer | `src/renderer/js/goalsBranchAi.js` | a branch rewrite names the finding in the canvas flash |

## Readings

| reading | value |
| --- | --- |
| app `npm run check` | rc 0 |
| app `npm test` | **909 passed / 0 failed** (897 + 12 new), rc 0 — 2026-10-17 ~00:53Z |
| app `npm run smoke` | rc 0 |
| new tests | `test/goalsSourceCheck.test.js` (3), `test/goalsGrounding.test.mjs` (5), `test/goalsGroundingSurface.test.mjs` (4) |
| falsification 1 | `card.append(...notice)` → `card.append()` in `goalsWizard.js` → `not ok 1` (the wizard test went red); file restored to md5 `eba2e1f3e586484edc44b2e26c034609` |
| falsification 2 | the `if (api.goals.sourceCheck) { … }` block deleted in `goalsBranchAi.js` → `not ok 3` (the branch test went red); file restored to md5 `f8ca1b1b70d6ef6386149b2d6438bddf` |
| review gate | **could not run** — rc=1, verdict=unknown after 3 s, Codex usage-limited, resets **03:56Z** (`ops/reviews/review-20261017T005132Z.md`) → this lands **UNGATED** |
| app commit | `0de3b76` |

The two falsifications are the point of the surface test: a helper that returns nodes proves nothing
about whether the surface calls it. Dropping the call at either surface reddens the assertion that
names the surface, and nothing else.

## What this does not show

- **The rebuilt packaged app is not verified.** The installed engine (`fe023482…`, from `6eae9a3`)
  predates `cbd57c6` and has no `goals.source_check`, so an install today would run the check against
  an engine that cannot answer it — `sourceCheck` catches nothing because `engine.request` would
  reject with an unknown-operation error, and the wizard's `.catch(() => null)` would show nothing.
  Confirming the surface end-to-end needs the engine rebuilt with `cbd57c6`, repackaged and installed.
  Queued as W2.3f.
- **No live model was exercised.** `goals.source_check` is keyless — it reads the plan with the local
  entailment model (`nli.py`) and calls no provider — but no *plan* was checked here: the app's tests
  inject the report, and the engine's own 12 tests (W2.3d) inject the judge. Whether the entailment
  model, bundled in the packaged engine, is `ready()` on a given install is answered only by running
  the built binary, which is the same W2.3f step.
- **A draft made with "Save progress between stages" ~~is not checked~~ — CORRECTED 2026-10-17 (W2.3f):
  it *is* checked.** The staged path runs `goals.staged`/`goals.resume`, whose pipeline ignores
  `check_sources` — that much is true, and `checkpointPlanning`'s reply does carry no report — but the
  conclusion drawn from it here was wrong: the wizard's check does not read the draft reply. It calls
  `api.goals.sourceCheck(plan.id)`, unconditionally, on the saved plan (which `checkpointPlanning.js`
  installs with its material), so **both** routes into a drafted plan are checked — the fresh staged
  submit and a resume from the drafts list. Measured with two tests and three mutations in
  `test/goalsGroundingSurface.test.mjs`; see `ops/probes/2026-10-17-staged-source-check-w23f.md`. What
  remains genuinely open is the packaged proof, queue row **W2.3g**.
- **The branch path reports the count, not the list.** A rewrite flashes "N goals the sources do not
  ground"; the goals themselves are named only on the plan-creation card, because the canvas has no
  notice surface. A detail-drawer listing on the goal the model doubted would be its own change.

## Re-run

```sh
cd ~/Documents/Integra\ GUI
node --test test/goalsSourceCheck.test.js test/goalsGrounding.test.mjs test/goalsGroundingSurface.test.mjs
npm run check && npm test && npm run smoke
```
