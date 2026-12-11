# W3.7 — missing usage is not zero spending

The user requested continued work on increment 4, sequential orchestration.

A successful OpenAI-compatible response without usage was parsed as zero input/output tokens. Metering then priced those zeros and the durable workflow treated both token and cost accounting as complete. With two assignments, token/dollar limits incorrectly allowed the successor and survived restart as falsely complete accounting.

The response now records whether both nonnegative integer token totals were actually supplied. Metering propagates that flag and leaves dollars unknown when totals are incomplete. Workflow accounting preserves the flag durably. A valid completed draft remains accepted; a subsequent token/dollar-budgeted assignment needs input instead of dispatching against an unknown total. Completing the final assignment still completes the workflow, with accounting explicitly incomplete. Request limits retain their existing semantics. No schema migration is needed: the existing durable completeness fields carry the result.

Verification: the regression exercises absent usage, partial usage, measured positive usage and measured zero usage, both token/dollar caps, restart with a fresh session/provider, preservation of the first draft and final-assignment completion. The focused provider/metering/dispatch checks passed (29 cases); the full engine suite passed (1184 collected, 3 skipped). Individually replacing provider completeness detection, metering propagation and workflow propagation with their prior behavior each fails the new regression on its dispatch/state assertion; all files restored. No external provider requests; spend=$0.

This is source verification. No packaged engine rebuild or app installation was performed. It does not establish real-provider research quality or explain the historical Luna-C stall. Those increment-4 acceptance gaps remain open.

Review gate: READY, no findings (`ops/reviews/review-20261018T113912Z.md`, 56 seconds).
The reviewer could not run pytest under its sandbox because disposable-keychain setup was denied; its direct regression and negative control passed. The operator full suite passed outside that sandbox. Changes during review were documentation and a field comment only.
