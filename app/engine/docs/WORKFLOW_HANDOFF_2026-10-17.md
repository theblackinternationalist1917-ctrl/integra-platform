# Research workflow handoff for Hermes — 17 October 2026

The user now prioritizes today's team demo. Codex owns reconciliation, commits, GitHub push and
installer rebuilds: **Mac, then Windows, then Linux AppImage only; no Flatpak**. Hermes should retain
unfinished research work below and avoid changing either repository while that release is assembled.
Do not launch repeated visible test apps during the demo.

## Where the work lives

- Engine: `/Users/anonymous/.codex/worktrees/sequential-work-orders/Experimental Harness`, branch
  `codex/sequential-work-orders`, prior evidence commit `627e492`.
- GUI: sibling `Integra GUI`, backend commit `6d59248`; renderer changes belong to another session.
- Shared engine and GUI checkouts are under `/Users/anonymous/Documents/`.
- The local `ops/.build.lock` is authoritative for its checkout; take the normal lease before writing.

## Last edit being finished

`workflow.run` previously acknowledged scheduling, before persisting the running state. Immediate
inspection could see the previous `budget_exhausted` record (confirmed failed Luna attempts A/B).
The fix acknowledges only after the durable transition, returning its revision/state, and reports
preparation errors through the original request. Tests hold scheduling and provider completion
independently; restoring the old protocol fails all three new cases. Full engine suite: 1107 collected,
3 skipped, exit 0. `bench/workorders_observation.js` exercises the actual GUI transport/private store,
source engine and rebuilt native engine, restart/budget reuse, the exact prior `validate` response,
inserted prerequisite handoff and 200 concurrent inspections. All controlled cases pass.

## What remains unproven

1. Luna-C returned HTTP 200 at the adapter but its persisted request stayed in flight. The controlled
   headless replay completes with and without concurrent inspection, including adaptation. This does
   **not** establish the cause of C or prove that the acknowledgement fix resolves it. Keep the
   observation open; avoid inventing a timeout/retry workaround that could repeat paid work.
2. W3.5 now fixes known provider setup/start failures stranding request reservations; see
   `ops/probes/2026-10-17-dispatch-reservations-w35.md`. Source/native proof passes, but the
   review timed out (UNGATED) and existing Mac demo installers predate this follow-up. SDK/network
   failures after dispatch still retain conservative unknown accounting.
3. W3.3 is agent-driven packaged evidence, not an external-provider quality/cost benchmark. The
   substantial 882-word memo, source snapshots, quotes, restart, budget and failures are committed in
   `627e492`. Receipts are explicitly synthetic; zero provider calls. Exact memo typo remains in the
   immutable draft, with a separate editorial correction.
4. OpenCode Go's key in its own auth store and the Hermes environment both returned
   `401 api_key_expired`. The direct DeepSeek attempt returned 402. Do not retry those keys or expose
   their values. Hermes's scheduled workflow job also currently fails with that expired Go key.
5. UI styling and motion are handled by the other session. Earlier proof apps contain an older UI;
   black at exit was the test app closing, not the whole display. Do not ship that stale snapshot.

## Useful evidence

- `ops/probes/2026-10-17-agent-driven-workorders-w33.md`
- `ops/probes/2026-10-17-adaptive-workorders-w32.md`
- `bench/results/gui-workorders-live-migration-luna-{c,e}/`
- `bench/results/workorders-observation-baseline.json`
- `bench/results/workorders-durable-start-{source,native}/result.json`

The rest of increments 3–10 follows the existing handoff/remaining-workflows board. This note does
not expand scope or claim those increments complete. Resume research only after the demo release
reconciliation is finished and the repository's release handoff explicitly returns ownership.

## User steer — engine work resumed, installers paused

The user explicitly paused repackaging to fix the research stall and unfinished engine work. W3.6 bounds provider completion waiting using the configured timeout (local minimum remains 600 s), without retry/refund or late draft publication. Three new cases and the full combined suite pass (1183 collected / 3 skipped). One review reproduced a separate blocked-host-journal limitation; the scope claim was narrowed. The historical Luna-C cause remains unattributed pending fresh delivery-instrumented GUI replay. See `ops/probes/2026-10-17-workorders-liveness-w36.md`. Do not resume installer work automatically.
