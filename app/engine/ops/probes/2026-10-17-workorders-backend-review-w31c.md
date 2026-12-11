# W3.1c — review the original increment-4 implementation

Scope: isolated engine branch `codex/sequential-work-orders`, original engine range
`f20f9f3..1be6cb5` and GUI range `f8d996a..1453bc3`. No changes to the shared checkout.
DeepSeek's shared queue owns increments 5–10. Uncommitted UI work in this GUI worktree is foreign.
Spend $0; no paid inference or real vault input.

## Review instrument defect this operator caused

At 10:59:34Z two independent gate invocations were launched concurrently from the same engine
checkout. Both derive the output basename from second-resolution time and both chose
`review-20261017T105934Z.{md,jsonl}`. That is not independent review evidence. Both review process
trees were identified from `ps`, terminated (27 processes), and the reports treated as void.
The underlying gate was not changed while running. The replacement engine review ran alone;
the subsequent GUI review uses its own `CODEX_REVIEW_REPO` and output directory.
This records the operator's tooling mistake rather than silently presenting the colliding runs as gates.

## Engine review

`ops/reviews/review-20261017T110052Z.md`: **NEEDS_WORK**, 138s, reviewed the full original range.
Direct offline invocation passed all 14 work-order cases. Full-suite keychain fixture failed only
inside the reviewer sandbox; unrestricted full pytest subsequently exited 0, 1097 collected / 3 skipped.

Blocking finding: the benchmark's stop function checked `child.exitCode` before signaling the
process group. A launcher that exits while leaving a descendant therefore defeats cleanup.
Fixed: signal and poll the dedicated group independently of launcher liveness, escalate to SIGKILL
after 3s and check termination for another second; a surviving group is a failing check.

Verification uses the reviewer's reproduction shape: a detached launcher starts a persistent child
and exits. The benchmark's actual stop function is extracted from its source, invoked, and the
child's PID is checked. Two cases pass: a normal descendant and one ignoring SIGTERM. Restoring
HEAD's old stop function makes the same assertion fail with
`launcher-exited descendant survived cleanup`; restored file SHA256
`299d222fc4880440220d5ba8bd930df9194f579c0ab1908c1c7ab296ada9be74`.
The existing subprocess SIGINT check also passes. Temporary reproduction scripts are
`/tmp/check-workorders-descendants.cjs` and `/tmp/check-workorders-cleanup.cjs`.

Non-blocking finding: the handoff test checked predecessor keys but accepted null content.
Fixed in the existing test: each delivered handoff equals the predecessor's persisted result.
The reviewer's monkeypatch replacing handoff values with null now fails the assertion.
No tests added or removed; no suite-count pin changes.

The real disposable packaged-app benchmark passed again with this cleanup code. Its new output
is `bench/results/gui-workorders-reviewed/result.json`; this is the existing native engine and
GUI `1453bc3` snapshot from W3.1b, not a new product build. The backend did not change.

## Requirement audit

The original read-only backend is not all of increment 4's adaptive orchestration. It advances
fixed dependencies, repairs invalid replies, and permits ask/stop/escalate and user question edits.
It does not yet let the orchestrator insert targeted evidence-gathering/validation work or revise the
remaining plan while preserving the original objective and completed work. This is W3.2, still OPEN.
A passing three-stage fixture and reviewed backend do not discharge that requirement.

## GUI review and fixes

GUI `ops/reviews/review-20261017T110328Z.md`: **NEEDS_WORK**, 174s, original GUI range.
Two blocking findings fixed in GUI `6d59248`:

- Pending creation now reserves synchronously, so a second Start or Resume is refused before dispatch.
- Pending Resume survives connection resets; a successful acknowledgement restores its active
  reservation unless a terminal progress event already arrived. Pending reservations release on
  failure, and vault ownership is checked again after the run acknowledgement.

The weak completion-before-ack test now asserts create/run dispatches with the same id and observes
busy before completion, rather than accepting a no-op. The suite gained two boundary tests (902 total).
Removing the pending guard, removing acknowledgement restoration, or replacing Start with a no-op
makes the corresponding test fail. File restored byte-equal after each mutation; SHA256
`bdbd953cb52fa0834ab935ff7e92b674fe258510edb21134885e40b90267d688`.
The reviewer's actual engineIpc VM probe was repeated against the fix: `engine.busy = true` after
reconnect + running, and an interactive turn rejects with `Pause the research workflow` without
sending `turn`. Focused engineIpc/workflow tests: 23 pass; whole GUI suite: 902 pass; check and
renderer smoke exit 0. These working-tree tests include foreign renderer edits, which were preserved
and excluded from the commit and from the disposable packaged app.

The disposable app received only the updated committed `src/main/workflowIpc.js`, then was signed
locally again. Engine and other packaged source files retained W3.1b's snapshot. Its benchmark
result is `bench/results/gui-workorders-reservations/result.json`; exit 0 at **2026-10-17T11:12:01.107Z**.
This establishes the new host module's compatibility with the full crash/resume and budget journey;
the reconnect/concurrent-Start races themselves are covered by the focused boundary and VM probes.

## Cleanup follow-up measurements

One intermediate packaged rerun raised `kill EPERM`; a later exited-launcher probe also raised EPERM
while polling the negative group id. The cause is not independently established. Group membership
is now polled through `ps -axo pgid=` rather than inferring absence from signal errors. An EPERM from
signaling is ignored only when that process group is independently absent; a live protected group
still fails cleanup. Non-positive PIDs are rejected. Logging and scratch cleanup run even if process
termination raises. The normal and SIGTERM-ignoring descendant probes, SIGINT probe, and final
packaged journey all passed. Restoring the old stop function fails the descendant assertion; final
restored benchmark SHA256 `0d41f04ee8a54097c79b64006e68d6e0d29dd82e30d9204e74bc48e29a5667b9`.
No source backend behavior changed in this follow-up. No second review round was run after the
findings were fixed, consistent with the lane rule; both reports and their addressed findings remain.
