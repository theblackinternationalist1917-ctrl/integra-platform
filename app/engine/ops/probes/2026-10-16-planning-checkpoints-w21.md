# W2.1 — durable engine planning checkpoints

Interactive Codex session started 2026-10-16 13:58Z, writer lease
`codex-checkpoints-1792159115-28346`. No live inference: spend=$0.

`planning_checkpoints.py` owns the checkpoint protocol, not the vault. `planning.read/write` are
optional host capabilities; writes use expected revision. The Python `Store` is a single-owner
reference disk host with bounded JSON, private temporary files, fsync and atomic replacement.
The GUI's own store and resume controls are W2.2 and are not implemented by this engine item.

New engine requests:

- `goals.staged`: `checkpoint_id`, request, sources, today, horizon_days, problem_sets. Saves accepted
  inputs before requesting an outline. Reusing an id with changed inputs is refused.
- `goals.resume`: checkpoint_id only; always uses saved inputs. Starts at the first unfinished stage.
- `goals.checkpoint`: inspect progress/output without model inference, including while a job runs.

The service reuses `goals_apple.plan` rather than introducing another outline/branch pipeline.
Optional checkpoint hooks save the outline and each finished branch. Checkpoints retain outline
and node IDs before later stages run. Dates are still assigned by the existing deterministic code;
coverage reports requested-but-missing milestones rather than declaring plan quality established.
The new hosted completion adapter validates the same small schemas and reuses the same stages.
Whole-plan generation and the existing Apple/downloaded-model paths remain available.
The server refuses a second mutating job for the same checkpoint/vault while one is running.

## Verification

- `tests/test_runtime_planning_checkpoints.py`: 13 passed. A fresh Session and a newly opened disk
  store resume after interruption before the outline, first branch or second branch reply. Completed
  branches are not regenerated, their IDs survive, and the final horizon remains 30 days.
- A completed checkpoint returns the identical result without even constructing a model, including
  after the completion is committed but its receipt is lost.
- Changed inputs and stale CAS writes are refused, damaged files are not overwritten, unsafe ids
  are rejected. Provider failure retains completed branches; malformed hosted output is retried
  through existing shape validation. The server integration test runs the hosted stages, refuses
  a duplicate in-flight job and allows inspection.
- Existing Apple/planning tests pass (34 tests before the new 13). Full engine suite exit 0,
  1071 collected / 3 skipped. The four documentation count pins changed 1058 → 1071.
- Seven falsifications each exit 1, source restored byte-for-byte after each: remove branch-stage
  checkpoint saves; drop final preservation of committed node IDs; bypass expected-revision guard;
  force regeneration of completed output; bypass branch validation before commit; remove session-close
  cancellation; truncate the saved objective to 500 characters. Selections/results are in the adjacent mutations JSON.
- Initial coverage-test expectation incorrectly included week 5 as missing; day 30 is in week 5,
  so the correct missing weeks are [1, 2, 4]. Corrected before the passing full-suite run.

## Limits

Engine/source behavior is verified with synthetic providers. No live hosted/local quality
comparison or packaged-app checkpoint sign-off is claimed. The currently installed app predates
this new checkpoint capability; W2.2 must add host storage/UI and rebuild before claiming it works
there. The assistant's existing create-plan tool still uses whole-plan generation; this item does
not silently switch its planning mode. Private checkpoint data is evidence/state, not instructions.


## Review and corrections before commit

`ops/reviews/review-20261016T140623Z.md` reports NEEDS_WORK. Its blocking reproduction showed a blank
model title being checkpointed before final validation, leaving every resume stuck with zero model
calls. Branch validation now runs before cursor advance; both blank goals and branches containing
only filtered output leave the unfinished branch retryable. A fresh Session with corrected replies
completes the plan. Outline shape is also checked before it is committed. The stage's full saved
objective is retained in branch prompts; a test puts a constraint beyond character 500.

The non-blocking finding was a callback waiting up to 180 seconds after session closure. Added a
lifetime `Session.closing` event and use it for checkpoint callbacks. It stays independent of turn
cancellation; the test cancels a turn, observes the callback still pending, closes the session and
observes `Cancelled`, no live worker and no pending callback. Initial resume now records running
state and clears the previous error before inference. Both review findings were fixed in this item;
no second review round (lane rule 5).

Final full suite: exit 0 at 14:12Z, 1071 collected / 3 skipped. All 13 checkpoint tests pass after the
seven mutations are restored byte-for-byte. No native app checkpoint proof is implied.
