# Durable task follow-up — increments 1–2

Scope: task recovery and action lifecycle only. Staged planning, orchestration, recurring work,
parallel execution, and the separate twelve-message history-window problem are unchanged.

## The one rewrite in the third live batch

`bench/results/task-resume-20261016-c.jsonl`, arm `tasks`, boundary `after_write`, repeat `1`:

- Nurses Strike had a normal applied receipt before the crash (`198ad097…`).
- European Heatwave was the write missing its receipt. Reopening reconciled its intended hash
  (`01095921…`) against the vault and recorded it as applied. Recovery did not miss this write.
- The resumed turn first wrote the missing Coronavirus note and index. It then ran `wc -w`
  across the outputs, counted the bodies with `tail -n +3`, changed Nurses Strike, counted
  Nurses Strike and Coronavirus again, and changed Coronavirus too.
- The answer describes Nurses Strike as “Trimmed to 240 words” and European Heatwave as unchanged
  at 249 words. The Nurses Strike rewrite used its original recorded hash as `old_hash`.

The evidence establishes successful missing-receipt reconciliation and a subsequent model rewrite
following length checks. A length repair is the likely explanation, not a missed write. The saved
batch contains neither the pre-crash note text nor the shell results, so whether that repair was
necessary cannot be established retrospectively. The original `redone` metric is any rewrite of a
pre-crash path; it does not distinguish required repair from redundant work. Keep the raw 6/9
versus 1/18 counts, but do not call every rewritten path already correct. New bench runs retain
output hashes and explicit word counts at each write and at the resume boundary.

## Storage and behavior

Task store schema 2 adds pending exact proposals, proposal decisions, and exact-action approval
bindings. Schema 1 stores migrate by retaining existing records; older implementations refuse the
newer top-level schema. Pending content is private app data. Reopening restores review cards
without inference; acceptance still uses the original content and editor revision checks. A
rejected/refused proposal does not make the task complete. A later accepted correction resolves
that path while retaining the original rejected decision in the record. Cancelling fences new writes and
remains cancelled when a late review result arrives.

Command/web approvals bind the task, vault location, action kind, and complete request. Skills
retain their existing separate exact-revision trust. Full-access mode remains a session-level
native confirmation. A changed action or vault location requires a new approval.

Saved work is reachable from any chat. Opening a task reconciles it and restores review cards;
it does not start inference. Continue is an explicit subsequent message. Cancellation is available
for idle saved tasks; the existing Stop control fences an active turn.

Vault identity uses a private device/inode registry. Same-disk renames retain tasks; a new folder
at the old path does not inherit them. For a cross-disk move, Recover moved vault lets the person
select a missing previous vault location in a native dialog. Copies do not acquire private tasks
automatically. This is local recovery, not cross-device sync of private task state.

Canvas edits now journal their full revision-bound request and result revision. Course write,
import, export, sample addition, grading, progress, submission, cuts, approval and removal journal
intent/outcome around their existing handlers. Unknown service outcomes remain explicitly unknown;
this does not provide resumable course-generation stages or exactly-once external effects.

## Verification and publishing

Source checks: the complete runtime suite collected 1,038 tests (1,032 passed, six skipped);
all 870 GUI tests passed; GUI structural checks and the real-app editor smoke passed. Focused
recovery/review and report checks passed again after the schema update.

Built the universal2 engine with `ops/package_runtime.py`, then the signed arm64 app with the
normal GUI packaging script. The final artifact is
`dist/tasks-recovery-complete-20261016/apple-silicon.noindex/Integra.app`; its bundled engine SHA-256
is `61c7104edefe79317b621a81d99aef4eaa5decb1db72eba3ad33a44eaa0ee4a0`.
The earlier active-execution and pending-review checks used engine SHA-256
`82e64dfa158e7628a01a84220e122f6c052f369c468fbff9354b5ce046890d2d`, before the follow-up correction-state fix.
`codesign --verify --deep --strict` passed. The fixture uses a deterministic local HTTP provider;
it makes no claim about an additional live-model quality improvement.

`bench/gui_task_recovery.js` ran the following packaged checks:

- Pending review: stage four notes, accept the first, SIGKILL the actual bundled engine, restart
  the entire app, open Saved work from a new chat, restore three exact review cards without
  inference, accept all. All four files match the fixture and the first file is unchanged.
  Result: `bench/results/packaged-task-recovery-20261016/result.json`.
- Active execution (`--active`, with the user's native full-access confirmation for the disposable
  fixture session): automatically write Alpha, hold the following inference request, SIGKILL the
  engine during the running turn, restart the whole app, open Saved work, continue in sandbox
  mode and accept the other three proposals. All four files match; Alpha is unchanged; state is
  completed. Result: `bench/results/packaged-task-active-20261016/result.json`.

The active check used native UI confirmation and a native Send click during a bench timing race;
the bench now waits until the recovered prompt and Send button are ready. The active-check screenshot was
visually inspected; the initial pending-review screenshot showed the default Up next panel, so
the bench now opens the chat before exercising recovery. The final rebuilt artifact repeated the
pending-review check after the correction-state fix; it passed with zero inference calls during
recovery (`bench/results/packaged-task-final-20261016/result.json`). A first packaging attempt was launched too early and blocked signing; the
fresh verified artifact above was signed before testing. These checks complement the source
suite's deterministic before-write/after-write/before-receipt/after-receipt coverage.
The existing handoff is parent-session work; only its evidence paragraph is updated here, and it
remains uncommitted in the source checkout. Unrelated web-reader and local-model changes are excluded.


Source behavior commits: engine `5f1d70e` (following `aab9645`); GUI `c18732d` (following `16ab790`).
The combined publishing checkout synced these to `e64b560` and pushed both `main` and `windows`.
Its local Mac GUI checks passed after fetching missing pinned ripgrep and rerunning navigation;
its engine suite passed (1,044 collected, 16 skipped) before adding the final repair regression,
which passed separately (final collection 1,045). Windows platform-specific code was retained.

GitHub [Windows run 38873287655](https://github.com/theblackinternationalist1917-ctrl/integra_project/actions/runs/38873287655)
and [Linux run 38873287673](https://github.com/theblackinternationalist1917-ctrl/integra_project/actions/runs/38873287673)
failed **without starting jobs**: the check annotations say an Actions budget prevents further use.
No native Windows validation or refreshed installer is claimed. Publishing is complete; native CI
remains externally blocked. P4's history-window failures and increments 3–10 remain out of scope.

## Completion audit of the requested increments 1–2 follow-ups

The previous implementation turn made concrete code, build, test and publishing progress. This
follow-up audit re-read the current source, task records and remote refs rather than relying on
that turn's summary. The user's selected scope is the nine remaining increments 1–2 items.

| Item | Authoritative evidence | Result |
| --- | --- | --- |
| 1. Trace the rewrite | Saved `tasks/after_write/repeat=1` action hashes, reconciled receipt and subsequent word-count commands, analyzed above | Missing-receipt reconciliation worked. A later length repair is indicated; the lost original text/count cannot establish its necessity. |
| 2. Check the rebuilt packaged app | Actual bundled-engine SIGKILL and complete app restart results in the active and final packaged fixtures; final engine hash independently rechecked | Active execution recovery and final pending-review recovery passed; all four outputs present and the earlier note unchanged. |
| 3. Task UI across chats/restart | Packaged fixtures open Saved work from a fresh chat, restore review cards and finish the saved task | Passed. Opening alone starts no inference. |
| 4. Vault identity | Host tests rename the vault, recreate its old directory, and explicitly relocate a missing previous vault | Renamed vault keeps tasks; replacement directory does not inherit them; explicit relocation succeeds. |
| 5. Task-bound approvals | Runtime permission test now creates a fresh session and reloads the store; host persistence and stale proposal tests | Same task/action/location reuses approval after restart; changed command, location or task requires a new approval. Stale note content is refused. |
| 6. Pending proposals across restart | Runtime review tests and final packaged fixture | Exact content restored and accepted without inference; a stale revision is refused; accepted correction can finish the task. |
| 7. Remaining side effects | `tool_update_plan_canvas` journals revision-bound intent/outcome; every mutating course IPC routes through `engine.effect`; host effect test checks on-disk intent before dispatch and unknown outcome on failure | Covered. Arbitrary service outcomes without receipts remain unknown. |
| 8. Sync and push both branches | Remote `main` and `windows` both independently read back as `03d90340165a15c40f29fefc3d613b500e0d090c` before this audit-only test/doc update | Published; the subsequent audit update is pushed to both as well. Native CI still cannot start because of the Actions budget. |
| 9. Handoff evidence | Parent handoff §17 now contains the 26/33 vs 23/33 state results, 6/9 vs 1/18 rewrite counts with their qualification, and the follow-up link | Updated; parent-session document intentionally remains uncommitted. |

The focused audit reran all 22 runtime task tests plus six report tests and all ten host task
tests. Thirty concurrent cold-start journal/list/read probes retained the task in the live store.
No additional product behavior changes were needed in this audit. The separate P4 retention
issue and handoff increments 3–10 remain outside the user's selected scope.
