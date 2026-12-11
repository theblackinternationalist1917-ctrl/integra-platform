# Probe — the GUI half of staged planning (W2.2a), landed 2026-10-16 by tick W2.2a

**Question.** Is the checkpoint integration a dead Codex session left uncommitted in
`~/Documents/Integra GUI` (rollout `2026-10-16T04-00-54-01a143ba-…`, last event **14:23:20Z**, died on
`usage_limit_exceeded`) actually landable — does it hold the behaviour W2.2a requires, do the gates pass
on it, and what does the gate say about it?

**Answer.** Yes, with one blocking finding reproduced and fixed. Landed as app `f8d996a`.

## Whose tree it was, and how that was established

| reading | value |
| --- | --- |
| session | `~/.codex/sessions/2026/10/16/rollout-2026-10-16T04-00-54-01a143ba-70b6-7ef0-93b3-6a236a1d8808.jsonl`, first event 08:00:58Z, last 14:23:20Z, 11 turns |
| its ending | `event_msg → task_complete` with `error.codex_error_info = usage_limit_exceeded`, "try again at 1:55 PM" |
| its writes | `custom_tool_call`/`CommandExecution` records name `src/main/planningState.js`, `src/main/goals/checkpointPlanning.js`, `src/main/goals/checkpointInstall.js`, `src/renderer/js/goalsDrafts.js`, `test/planningState.test.js`, `bench/gui_planning_checkpoint.js` |
| the tree at tick start | GUI HEAD `c32de1f`, 12 modified + 5 untracked paths, frozen from 14:13–14:23Z; nothing in either repo written after 14:25Z but this tick's own lock |
| liveness | no `codex exec`, no Electron dev window, no `pytest` process; the running `codex-cli … app-server` is the ChatGPT app's own process (started 18:53 local), not a session in these repos |

## The gate (one round, as the lane requires)

`CODEX_REVIEW_REPOS="<harness>:<Integra GUI>" bash ops/codex_review.sh` →
`REVIEW_RESULT rc=0 seconds=204 bound=420 timed_out=no dirty=no verdict=NEEDS_WORK`
report `ops/reviews/review-20261016T225651Z.md`, model `gpt-6.1-sol`.

**One blocking finding**, and it was real: `checkpointPlanning.js`'s `start()` captured the vault owner,
awaited the durable draft create (`jobs.begin`), and then let `execute()` capture the vault *again* — so a
vault switched inside that await dispatched vault A's source material under vault B's session. The
reviewer's reproduction (vault switched inside `jobs.begin`) prints
`[{"op":"goals.checkpoint","root":"/B"},{"op":"goals.staged","root":"/B","sources":[{"name":"A",…}]}]`
against the pre-fix code. Fixed by capturing the owner once in `start()`, carrying it through `execute()`
(defaulting to a fresh capture for `resume`), and revalidating after the await:

```
if (owner) assertCurrent(vault, owner);   // the durable create awaits: revalidate before dispatch
return execute(id, progress, owner);
```

Falsification: reverting that pair to the pre-fix dispatch (`return execute(id, progress);`) takes the
new case in `test/planningState.test.js` red (`not ok 8 … never dispatched under the new vault`,
`# pass 7 / # fail 1`); restored from a copy, `cmp` clean, md5 `45b0119a6e90612c1677ec9b6a37fa9b` before
and after. The reviewer's non-blocking section raised nothing further (B5/B6 excluded by name).

## A second defect, self-inflicted by this lane's own earlier tick

`test/goalsBranch.test.js`'s concurrent-revision case asserted **which** of two concurrent saves won by
position (`['fulfilled','rejected']`) and that the loser's reply index was 1. Both are properties of the
store under load: a whole-suite run at 22:59Z settled `['rejected','fulfilled']` (test red), and a second
run had the *winner* holding `Reply 0` while the fulfilled pending call was index 1 — the reply a call is
answered with is paired by **request** order, not by the pending array's. Rewritten to assert the claim
instead: exactly one fulfilled and one rejected, the loser names
`/changed while the engine was writing it/`, and the single saved goal is one of the two replies. Teeth
kept: disabling the branch conflict check (`if (false && JSON.stringify(now) !== JSON.stringify(asSent))`)
still reddens that case (`not ok 10`, plus `not ok 12`), restored `cmp` clean. Five consecutive solo runs
green.

## Gates, measured on the committed tree

| gate | reading |
| --- | --- |
| `npm run check` | rc 0, "All checks passed." |
| `npm test` | rc 0, **897 tests / 897 pass / 0 fail** (896 before the new case) |
| `npm run smoke` | rc 0, "Smoke test passed." |
| `test/planningState.test.js` alone | rc 0, 8 pass |
| `test/goalsBranch.test.js` alone, 5 runs | rc 0 each |
| engine `.venv/bin/python -m pytest -q` | rc 0 (tree untouched by this tick); `--collect-only -q` = **1071** |
| `node --check bench/gui_planning_checkpoint.js` | parses (the instrument is committed **unrun** — see below) |

Falsification of the CAS guard this tick did not write, for the record: disabling
`expected_revision !== revision` in `planningState.js` reddens case 1 of the file (`# pass 6 / # fail 1`);
restored `cmp` clean, md5 `4a897f2ba360018445a08f29256489e2`.

## What this does not show

- **No live model was called.** The draft path ran against a fixture engine in tests, so the link a real
  key would settle — the model choosing to continue a checkpoint — is unproven.
- **The packaged app is not verified.** W2.2b owns that: `bench/gui_planning_checkpoint.js` is committed
  here but **has never been run** (the session that wrote it died first); it is a record of intent, not
  evidence.
- The engine half that this host half talks to (`plan_checkpoints`, `goals.staged/resume/checkpoint`) was
  reviewed separately at 14:06:23Z (`ops/reviews/review-20261016T140623Z.md`); its blocking "invalid reply
  poisons a checkpoint" finding is fixed in `381b666` — the branch is validated through `check_plan` and
  `prepare` at `goals_apple.py:200-205` **before** the cursor advances at line 208. Re-read, not assumed.
- `spend=$0`: no provider call, no quota drawn. The review rides the operator's ChatGPT window.
