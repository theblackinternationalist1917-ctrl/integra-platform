# Persistent instruction functions — 18 October 2026

The user asked for instruction scope beyond individual chats, then explicitly delegated UI to Claude and requested continued backend work. This change adds backend functions and bridge APIs only. Concurrent renderer work, GUI `src/main/workflows.js`, and `bench/gui_workorders_live.js` belong to the other session and are excluded from this change.

## Behavior

- Vault instructions persist across chats/restarts with the existing stable private vault identity. An explicitly selected app scope applies across vaults. Replacement of a directory at a cached path does not inherit its predecessor's private rules. App data holds the rules; no notes or shared-vault metadata are written.
- The desktop captures explicit direct-user standing prefixes before inference. Generic “From now on”, “Always”, and “Remember to/that” default to vault scope. Explicit “For the rest of this conversation/chat/session” remains local. Existing saved chat directions retain their original scope rather than being silently promoted.
- Private CRUD works without loading an engine/model. Revisions reject stale updates; ownership is checked again at the atomic rename. Corrupt data is preserved and reported. Scoped correction/forgetting records text fingerprints so a carried old user message cannot immediately restore a removed directive.
- The engine exposes a read-only host contract, `instructions.read`, under the `persistent_instructions` capability. Applicable instructions reach chat context and each sequential research worker. They do not grant tools, permissions, approvals, or spending authority. Existing full-access shell behavior is unchanged.
- A worker whose effective instructions changed during inference cannot publish that draft. Resume uses current instructions and preserves finished predecessors. Accepted results include the instruction-store revision. Unrelated vault changes do not invalidate a worker if its effective rules are unchanged.

The GUI API contract and compatibility boundary are documented in `Integra GUI/docs/PERSISTENT_INSTRUCTIONS_API.md`. The existing renderer still uses legacy conversation-rule APIs in places; switching controls/copy is the UI owner's work. A compatible runtime is required. No installed app was replaced.

## Verification

- Engine full suite: 1189 collected / 1186 passed / 3 skipped, exit 0. Five new tests cover scope context across chats, correction/history filtering, failed/invalid reads, worker context/provenance, and mid-request correction/resume.
- GUI full suite: 960 passed, exit 0, during integration. Five new backend tests cover restart, app/vault isolation, moves/replacements, exact-prefix capture, correction/forgetting, stale writes, corruption and atomic-owner guards, and engine-independent IPC. Subsequent targeted runs pass, including the added directory-replacement boundary. Concurrent renderer edits continued outside this change.
- Structural check and smoke pass. No pointer/layout claim is made because no renderer was changed here.
- Four negative controls independently fail: remove effective instruction context; disable the worker publication fence; remove vault filtering; omit the atomic write's owner guard. Sources restored byte-for-byte. Results: `bench/results/instructions-negative-controls-20261018/result.json`.
- Built a fresh universal2 runtime at `dist/runtime-20261018-instructions/integra-engine/integra-engine` (SHA-256 `f465d7f3490db356cb487b1b82a6275250b7f40a55dc028d11e7931d429dd31e`); bundled model checks and codesign pass. The actual desktop bridge probe against it passes in `bench/results/instructions-bridge-20261018-b/result.json`: new chat, restart, two vaults, app scope available in both, vault scope isolated, mid-worker correction rejects the old draft, resume completes at revision 3, no in-flight usage remains. Replies/usage are synthetic, upstream requests=0; this is functional proof rather than a model-quality benchmark.

## Errors retained

The first desktop bridge invocation failed because my new pre-turn guard referred to an inner `started` declaration before initialization. Renaming the response variable removed that shadow; the failed result remains beside the passing run. An editing helper also spun on the line ceiling after exhausting removable blank lines; its own Python/shell processes were identified and terminated, and the helper was replaced with a bounded edit. No other processes or user data were changed. The first structural run reported 401 lines under its newline-count convention; the boundary module is now within the 400-line limit.

## Review and remaining work

One bounded two-repository review was attempted (`ops/reviews/review-20261018T125725Z.md`) and timed out at 90 seconds without a verdict. It ran the new GUI tests successfully but issued no final report. This change is **UNGATED**; no second round was run. The report includes concurrent UI paths in the raw diff, which the scope brief explicitly excluded from ownership/review claims.

The current installed GUI/engine were not repackaged or installed. Real-provider research quality and the historical Luna-C attribution remain open; no new claim is made about either. No paid calls; spend=$0.

## Later integration checks

The shared GUI structural check later failed on the concurrently edited renderer `activity.css` (413 lines); that foreign file was left untouched. Two isolated copies of the committed GUI plus only these backend files both passed the structural check. Their full suites were blocked by the machine's falling free disk space: the first had seven local-model download guard failures and one omitted ignored ripgrep binary; the second supplied the real vendor dependency and had only the seven free-space guard failures (953 pass / 7 fail). Disk subsequently measured 263 MiB free while another session's packaging scratch was present. No resource guard was bypassed and no other session's artifacts were removed. Records are `bench/results/instructions-isolated-gui-20261018{,-b}/`. The earlier full 960-case run, source/backend cases, and actual desktop/native API proof remain separate readings; the latest whole-GUI rerun is not reported green.

GUI backend commit: `b9e7677`. The compatible native runtime directory for the next bundle is `/Users/anonymous/Documents/Experimental Harness/dist/runtime-20261018-instructions/integra-engine`; the currently installed app was not changed.
