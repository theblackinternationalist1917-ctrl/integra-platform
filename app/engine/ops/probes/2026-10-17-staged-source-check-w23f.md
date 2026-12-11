# Probe — the source check on a plan a *draft* produced (W2.3f, staged/draft half)

**Question.** W2.3e left the app asking the engine's `goals.source_check` about a plan and showing the
goals its sources do not ground. Its own probe then recorded, as *not established*, that "a draft made
with 'Save progress between stages' **is not checked**", on the reasoning that the engine's checkpoint
pipeline (`goals.staged`/`goals.resume`) ignores `check_sources` and so the draft reply carries no
report. Is a drafted plan actually unchecked, and the W2.3b motivating case — a *staged* output — still
invisible?

**Answer.** No. It is checked, and it was already checked by `0de3b76`. The claim was an inference about
the engine's pipeline; the app's call site does not read the draft reply. `goalsWizard.completed()` asks
the engine's `goals.source_check` about **the saved plan**, and every route into a drafted plan reaches
it — the fresh staged submit (`api.goals.draft` → `completed(result)`) and a resume from the drafts list
(`goalsDrafts`' `done` → `completed(result)`). The engine pipeline needing no `check_sources` of its own
is correct, not a gap: the check is asked once, by the host, about the plan that was installed.

## Readings

| reading | value |
| --- | --- |
| `node --test test/goalsGroundingSurface.test.mjs` | **6 pass / 0 fail**, rc 0 (4 before, 2 new) |
| app `npm run check` | rc 0 |
| app `npm test` | **911 passed / 0 failed** rc 0 (909 + 2) — 2026-10-17 ~01:01Z |
| app `npm run smoke` | rc 0 |
| new tests | `test/goalsGroundingSurface.test.mjs` — *a plan written with "Save progress between stages" is checked too*; *resuming a saved draft checks the plan it produces* |
| falsification 1 | `completed()`'s check removed (`const report = api.goals.sourceCheck ? … : null` → `const report = null;`) → **not ok 1, not ok 5, not ok 6** (the plain-plan test and both new ones) |
| falsification 2 | the staged route bypassed (`staged.input.checked ? api.goals.draft : api.goals.plan` → `false ? …`) → **not ok 5** only — the new staged test pins the route, not just the render |
| falsification 3 | the resume result no longer handed to the surface (`await done(await api.goals.resumeDraft(row.id))` → `await api.goals.resumeDraft(row.id)`) → **not ok 6** only |
| restoration | `goalsWizard.js` md5 `eba2e1f3e586484edc44b2e26c034609`, `goalsDrafts.js` md5 `62cfa870cf8fe132427dd6014cbbe401` — each restored from a `/tmp` copy and `cmp`-identical to it (never `git checkout --`) |
| app commit | `0334857` |
| review gate | **could not run** — `REVIEW_RESULT rc=1 … verdict=unknown` after 5 s at 01:00:02Z, Codex usage-limited, resets **03:56Z** (`ops/reviews/review-20261017T010002Z.md`) → lands **UNGATED** |

Three mutations, each taking a named test red, and nothing else — the delivery the surface tests exist
for. Mutation 2 is the one that matters for *this* claim: with the check intact but the staged route
bypassed, only the staged test reddens, so the test is not merely re-covering the plain path.

## Correction of W2.3e's probe

`ops/probes/2026-10-17-source-grounding-surface-w23e.md`, *What this does not show*, third bullet, is
**wrong** and is corrected there: the sentence "A draft made with 'Save progress between stages' is not
checked" does not follow from its own stated mechanism. The mechanism it names is real — the engine's
`goals.staged`/`goals.resume` pipeline ignores `check_sources` — but the conclusion needs a reading of
`goalsWizard.completed()`, which was not taken. `completed()` (in that same commit) calls
`api.goals.sourceCheck(plan.id)` unconditionally, and the plan a draft produces is installed with its
material (`checkpointPlanning.js` saves `input.sources` onto the saved plan before returning), so the
check has something to read.

## What this does not show

- **The rebuilt packaged app is not verified.** The installed engine (`fe023482…`, from `6eae9a3`) still
  predates `cbd57c6` and cannot answer `goals.source_check`, so an install today would show nothing on
  either route. Both routes now have evidence in the app's own tests, and neither has evidence on a built
  binary. Queued as **W2.3g**.
- **No live plan was checked.** The report is injected in the app's tests and the judge in the engine's
  (W2.3d). Whether the entailment model is `ready()` in a packaged engine is answered only by running the
  built binary — the same W2.3g step.
- **The engine pipeline still carries no `check_sources`, deliberately.** A different host driving
  `goals.staged` directly would have to ask `goals.source_check` itself. That is a host contract, not a
  missing engine feature, and it is left as it is rather than duplicated into the checkpoint result the
  app would then ignore.

## Re-run

```sh
cd ~/Documents/Integra\ GUI
node --test test/goalsGroundingSurface.test.mjs
npm run check && npm test && npm run smoke
```
