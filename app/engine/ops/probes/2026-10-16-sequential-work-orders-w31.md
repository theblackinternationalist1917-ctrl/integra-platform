# W3.1 — increment 4: sequential research work orders (engine + app)

Pickup of a dead Codex session's tree, on the isolated branch `codex/sequential-work-orders`
(`/Users/anonymous/.codex/worktrees/sequential-work-orders/{Experimental Harness,Integra GUI}`).
Hermes session, first measured clock **2026-10-17 00:52:02Z**. No live model calls: `spend=$0`.

## Whose tree this was, and how it was established

- **The author** is the interactive Codex session in
  `~/.codex/sessions/2026/10/16/rollout-2026-10-16T04-00-54-01a143ba-70b6-7ef0-93b3-6a236a1d8808.jsonl`
  (first event 08:00:58Z, resumed through the evening). Its `FileChange` records name every new path in
  both worktrees, and it wrote the two worktrees itself at 00:22–00:24Z (`git worktree list` shows both
  on `codex/sequential-work-orders`, harness at `f20f9f3`, GUI at `f8d996a`).
- **It died mid-turn at 00:39:29Z** on `task_complete` → `codex_error_info=usage_limit_exceeded`,
  "try again at 11:56 PM" (2026-10-17 **03:56Z**). Nothing in either worktree was written after
  00:39:47Z, so the tree was frozen, not in flight.
- **Its own last measured state** (from `/tmp/workorders-*.log`, all still on disk): GUI `npm run check`
  clean and `npm test` **900 passed / 0 failed** at 00:35Z — *before* its final three edits
  (`workorders_state.py`'s completion-criteria requirement, the panel's request-limit control,
  `workflowIpc.js`'s reset handling) — and `bench/gui_workorders.js` passing at 00:39Z.
- **The gate ran and produced no report:** `REVIEW_RESULT rc=1 scope=working tree head=Experimental
  Harness@f20f9f3 Integra GUI@f8d996a seconds=134 bound=420 timed_out=no verdict=unknown`, report
  `ops/reviews/review-20261017T003733Z.md` ("NO REPORT PRODUCED") — the same exhausted ChatGPT window,
  which is why the review session itself ended on `usage_limit_exceeded`. **Landed UNGATED**, with
  rule 5's reason and reset time.
- Before it died the reviewer had **reproduced two gaps** and printed them in its own session:
  `{'budget': {'max_tokens': 1}, 'state': 'completed', 'calls': 1, 'tokens': 15}` and
  `second_started_before_first_released= True / first_still_in_flight= True`.

## What was re-measured here (never quoted from the dead session)

| reading | value |
| --- | --- |
| engine `.venv/bin/python -m pytest -q` | **rc=0, 1096 collected / 3 skipped** (1095 before the case added below) |
| app `npm run check` | clean (`All checks passed.`) |
| app `npm test` | **900 passed / 0 failed**, rc 0 |
| app `npm run smoke` | rc 0 — renderer loads, editor mounts |
| `bench/gui_workorders.js` (rerun 2026-10-17 01:03:16Z) | **exit 0** — see below |

The bench drives the worktrees' own Electron with a source engine shim
(`INTEGRA_ENGINE` → `runtime.py`) against a scripted HTTP model and a throwaway vault: 3 assignments
over 2 notes, engine `SIGKILL`ed mid-request, app restarted, **only the unfinished assignment rerun**
(calls `['extract','assess','assess','draft','extract','assess','draft']`), the finished draft
byte-identical after the restart, `usage.requests` **4** with **3** receipted requests (240/120 tokens)
and `cost_complete: false` — the unreceipted crash request is unknown, never free; the
request-capped workflow goes `budget exhausted`, the person raises the limit to 3 in the panel and it
completes in **exactly 3** requests; no canonical note changed and the vault still holds 3 files.

## The repair: a stopped request must not be overtaken by the next workflow

**Reading before** (the reviewer's probe, re-run here against the tree as it stood; and the same probe
against a copy with the guard removed — they agree):

```json
{"first_started": true, "second_refused": false, "first_still_in_flight": true, "second_thread_alive": true}
```

Pausing stops the **runner**, not the request already in flight: the request stays metered, the engine's
`workflow_jobs` entry is popped and the session lock released, so the next workflow runs **beside** it —
two concurrent model requests from one engine, against increment 4's own "start with sequential workers".

**Fix:** `workorders.in_flight()` (the live-request set, read under its lock) and one guard in
`workorders_protocol.dispatch`'s `workflow.run`, before the worker is claimed:
*"An earlier assignment request is still finishing; wait for it before starting another workflow"*.

**Reading after:**

```json
{"first_started": true, "second_refused": true, "message": "An earlier assignment request is still finishing; wait for it before starting another workflow", "first_still_in_flight": true, "second_thread_alive": false, "in_flight_after_release": false}
```

**Regression and falsification:** `tests/test_workorders.py::test_a_second_workflow_cannot_start_while_a_stopped_request_is_still_finishing`.
Deleting the guard reddens exactly that case (`Failed: DID NOT RAISE ValueError`); the file was restored
from a copy and `cmp`-ed byte-equal, md5 **`065e567d732a94be7a1c261c5e58330b`** before and after both
mutation cycles. The added case moved the suite's count pins in four places (README ×2, `docs/PLAN.md`
×2) 1095 → **1096**, in the same commit, because `tests/test_docs.py` refuses to let them lag; the
owner's decision below added one more case, moving them to **1097** in its own commit.

## The one decision, and the owner's answer: keep it

The owner was asked this session (2026-10-17) and chose **(A) keep it** — a cap governs *starting*
requests and never retroactively fails work already done. The behaviour is therefore deliberate, not
overlooked, and it is now pinned by
`tests/test_workorders.py::test_a_token_or_dollar_cap_bounds_starting_requests_rather_than_failing_finished_work`
(one token and one dollar cap, each overshot by the single request that completes the workflow).
Falsified by applying reading (B) to a copy — the hardened run reddens that case on its `state ==
'completed'` assertion, and the file was restored byte-equal (`cmp`, md5 `20c6e7ffc8dab19ca944fee94b45fd0b`).
Reading (B) remains a one-line change, measured and ready, if the owner ever wants it.

`max_requests` is a hard pre-flight limit. `max_tokens` and `max_usd` are also checked pre-flight, so
**one request may exceed a token or dollar cap and the run still reports `completed`** — re-measured
here:

```
tokens  state=completed requests=1 tokens=15 usd=1.5e-05 budget={'max_tokens': 1} draft_published=True
dollars state=completed requests=1 tokens=15 usd=1.5e-05 budget={'max_usd': 1e-06} draft_published=True
```

Two readings, both defensible, and the owner's to pick: **(A) keep it** — a cap governs *starting*
requests and never retroactively fails work already done, which is what
`test_request_limit_is_aggregate_and_completion_at_the_limit_is_not_exhaustion` and the bench's
`max_requests=1 → budget exhausted → raised to 3 → completed in 3` both pin; **(B)** a breached
token/dollar cap reports `budget_exhausted` even when every assignment completed (strictly `>`, so
spending exactly the cap stays `completed`). Queue row **W3.1a** carries this verbatim. The record does
carry the true usage beside the budget, so the overrun is visible to a reader either way; what is not
signalled is the *state*.

## What this does not establish

- **No live model chose any of it.** The bench's provider is a scripted HTTP fixture and the engine
  cases use a stub provider, so path selection, prompt quality and the usefulness of a real draft are
  unproven — the same seam every increment-3 record names.
- **This is a source-tree proof, not a packaged sign-off.** It runs the worktrees' own Electron with a
  source engine shim; no runtime was rebuilt, no app was installed, and neither `~/Applications` nor the
  shared checkout was touched.
- **It is not reviewed by a second vendor's model** (reset 2026-10-17 03:56Z).
- **Scope, deliberately:** a read-only research backend. Assignments may read assigned vault notes and
  write private drafts; a definition asking for skills is refused rather than half-served, no canonical
  note is written, and workers are sequential rather than parallel.

## Commits

- engine `5243f50` — the backend, the adapter, the capability, the case, the bench script, the count pins
- app `17dd121` — the panel control, the private record store, the IPC surface, its three cases
- this write-back — the record, the log row, the queue rows, the plan row
- engine (W3.1a) — the owner's decision pinned by its own case, the count pins moved to 1097

Left untouched and never staged: the app worktree's `vendor/ripgrep` symlink and `node_modules`
symlink farm (worktree conveniences the dead session created; `vendor/ripgrep/` is ignored by pattern
but the symlink itself is not — it stays untracked). The shared checkout's `B5`/`B6` dirty paths are
not this branch's and were not opened.
