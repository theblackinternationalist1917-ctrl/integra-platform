# Probe — a branch revision against a plan that changed under it (F3, F4, F5 + the gate's two)

**Tick:** cron lane `7495221d3dcf` (*Integra — Remaining Workflows Tick*), tick `W-F345`.
Start `2026-10-16 13:18:44Z` (lease claim, `date -u`); lease token `lane-1792156724-13248`.
Working tree at the start: engine `fac48bd`, app `6097ff1`.

**Question.** After the fixes, does revising one branch of a plan (a) keep an edit the person made while
the engine was thinking, (b) keep what the person put on a goal the model retained, (c) keep every
retained goal's own id, and (d) refuse rather than overwrite a change to the branch being rewritten —
and does each new test actually detect the old behaviour when the fix is mutated away?

## Answer — the reviewer's own reproductions, before → after

Both scripts are the reviewer's, transcribed with absolute `require`s so they run from anywhere. Neither
writes anything but its own temp directory (the second is memory-backed and writes no file at all).

`node /tmp/wf-repro-f345.js` — from `ops/reviews/review-20261016T131335Z.md` (F3/F4/F5):

| reading | before | after |
| --- | --- | --- |
| other branch + canvas edit made while the reply was pending | `{"other":"Other","position":{"x":1,"y":2},…}` (both edits gone) | `{"other":"Edited","position":{"x":99,"y":88},…}` |
| a retained goal's personal data | `"status":"open","note":"","materials":[]` | `"status":"done","note":"Note","materials":[{"path":"note.md","name":"note.md","vault":"/fixture"}]` |
| two retained goals with the same title | `[ 'old1', 'old1' ]` | `[ 'old1', 'old2' ]` |

`node /tmp/wf-repro-b1b2.js` — from `ops/reviews/review-20261016T132259Z.md` (the gate's two blocking
findings against the first attempt at this fix):

| reading | before | after |
| --- | --- | --- |
| identity, reply listing `new1:Boxes` then `old1:Boxes and tape` | `[{"id":"old1","title":"Boxes","status":"done","note":"mine"},{"title":"Boxes and tape","status":"open","note":""}]` — the explicit `old1` lost its id and data | `[{"id":"new1","title":"Boxes","status":"open","note":""},{"id":"old1","title":"Boxes and tape","status":"done","note":"mine"}]` |
| two revisions of the same branch answered together | `concurrent ["fulfilled","fulfilled"]`, `saved reply 1` | `concurrent ["fulfilled","rejected"]`, `saved reply 0` |

## Falsification — every mutation takes its named test red

Each mutation was applied by string replacement, the test file run with `node --test
test/goalsBranch.test.js`, and the file restored from the copy taken before the first mutation
(`/tmp/bp.orig.js`); the md5 of the restored file equals the original's (`d158682f7aa365e3e6c8eac320a3e12d`)
after every cycle, and `git status` shows no residue.

| finding | mutation | rc | tests reddened |
| --- | --- | --- | --- |
| F4 | drop the `PERSONAL` copy in `goalToStored` | 1 | 5, 6, 9 |
| F5 | `free.length === 1` → `>= 1` (an ambiguous title reuses its first match) | 1 | 8 |
| F3a | `structuredClone(latest)` → `structuredClone(plan)` (merge the pre-request copy) | 1 | 11 |
| F3b | the branch conflict check → `if (false)` | 1 | 10, 12 |
| gate 1 | the id-reservation pass over the whole reply removed | 1 | 9, 10 |
| gate 2 | `tail` runs the work unchained (`Promise.resolve().then(work, work)`) | 1 | 10 |

**A gate defect found and closed in this tick, kept here because it is the part a reader can check.**
The first version of the F5 test (`two goals with the same title keep their own ids`, reply naming
`old1`/`old2`) stayed **green** under the `free.length >= 1` mutation — the reply's ids were claimed
before the title fallback ever ran, so the test never reached the line it was meant to guard. The case
that does reach it (a reply that names neither stored id, so the ambiguous title decides nothing — test
8) was added, and it is the one that goes red. **A test that stays green under its own mutation is the
finding**, and the fix here was a second test, not a search for another cause.

A second, smaller self-inflicted defect: the first mutation written for gate 2 was
`await tail(planId, async () => {` → `await (async () => {` — which awaits the arrow function *without
calling it*, so the body never ran and nine tests went red for a deleted save rather than for lost
serialization. Replaced with the mutation above (one line, `(tails.get(planId) || Promise.resolve())` →
`Promise.resolve()`), which reddens exactly test 10.

## What the suite and the gates read

- `node --test test/goalsBranch.test.js` — **12 passed, 0 failed**, rc 0 (was 4; eight added).
- App `npm run check && npm test` — **887 passed / 0 failed**, rc 0 (was 879; eight added). `npm run
  smoke` rc 0.
- Engine `.venv/bin/python -m pytest -q` — rc 0, **1058 collected, 3 skipped**. No engine source was
  touched, so the four doc counts (`README.md` ×2, `docs/PLAN.md` ×2) are unmoved.
- Review gate, one round: `REVIEW_RESULT rc=0 … verdict=NEEDS_WORK seconds=231`,
  `ops/reviews/review-20261016T132259Z.md`, model `gpt-6.1-sol`. Both blocking findings are fixed
  before the commit; per the lane's rule the round is not re-run.
- `spend=$0` — no live model call. The review is on the operator's ChatGPT window, not the Go one.

## What this does not show

- **The packaged app.** Nothing here was rebuilt or installed; every reading above is the working tree
  and a temp-dir plan. The app-level sign-off for this path (W1.2/W1.3) is still what would settle it.
- **A real model.** The replies are scripted. Whether an engine reply in practice retains a goal by id,
  renames one, or returns two goals with one title is a question for a live turn on a provider key; a
  demo run cannot choose those calls.
- **The window between the revision's read and the store's write.** The per-plan tail makes two
  revisions sequential and the check compares against the copy that was sent, but the compare and the
  `store.save` that follows are still separated by the store's own async path (microtask hops only — no
  I/O yield — which is why no second event-loop task is expected in between). That expectation is
  **reasoned, not measured**; a page save landing inside that window would not be detected. Queue row
  **W1.4** carries it.
