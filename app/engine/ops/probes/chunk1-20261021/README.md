# Chunk 1: instructions, grouped review and model-role controls

Implemented and verified in the source checkouts on 21 October 2026. Work began on engine `48ca5a0`, GUI `9bced28`; includes the earlier recurring fixes already present in the working trees. No release was published and the installed Integra app was not replaced.

## Available behavior

- **Settings → Instructions** adds, edits, changes the scope of and forgets private vault/app rules, with current-conversation directions managed separately. Explicit scope selection, stale revision refusal, preserved drafts and reset fencing use the existing host store. Saving one row preserves another row's unsaved draft. The assistant header links to the saved-instruction page.
- **Grouped note proposals** show a shared objective, each member's review state, pending/conflicted counts and partial acceptance. Accepted/refused decisions persist in the canonical task journal in both hosts. A fresh engine restores group counters, and Resume reconstructs the GUI review after application restart. Recovery fills the composer with a request to refresh only unresolved/conflicted notes; it does not execute a new request automatically.
- **Settings → Model roles** shows the actual saved main model and capability/fallback report. Generation-job choices persist the existing Apple Goals/Auto flags; checker choices persist the actual verifier setting. The main model still handles planning and writing together. Provider/endpoint/key configuration links to the existing AI/System One pages; no report-only pin is presented as an execution setting. Role status runs in a disposable engine with the saved configuration and closes it afterward.
- Settings navigation disposes old pages and ignores late results/errors. It cannot replace a newly selected page with the result of an obsolete request.

## Verification

- Full GUI suite: **1000 passed, 0 failed**. Subsequent small grouping-lifecycle cleanup and settings navigation are covered by targeted tests and the native acceptance run.
- Frozen engine suite: **1315 passed, 4 skipped**, exit 0. The frozen base is `24ea27b`, including the concurrently committed worker first slice. The temporary clone was removed afterward. `engine-frozen-result.json` records the base, copied paths and exclusions. One skip is the adjacent-checkout recurring-host test because the frozen copy has no adjacent GUI; that integration passed earlier in the real checkout. The other three skips are recorded in the full log.
- Native Electron acceptance: **10 checks passed**, with the actual GUI, IPC, source engine, temporary profiles/vaults and a localhost synthetic provider. **3 synthetic model requests; no hosted provider calls.** See `result.json`. All disposable app processes and data were removed.
- Native cases: app/vault creation; stale write retains draft; real app restart; correction/forgetting plus unrelated draft preservation; unrelated vault sees only app-wide instructions; obsolete page error cannot overwrite navigation; saved role policy reaches the engine; accept A/refuse changed B and prepare B-only recovery; restart/resume restores partial decisions without repeating a write or a model request; successive requests for the same group definition keep independent review progress.
- Read the screenshots: `instructions.png`, `model-roles.png`, `grouped-recovery.png`. No renderer errors reported by the final native run.
- Structural check retains the pre-existing `activity.css` line-ceiling failure (416 versus 400); no new violation. Whitespace checks pass.

The shared checkout's test count changes while Hermes adds worker tests. `shared-tree-count.json` records a separate count/documentation check; it does not claim the concurrent worker feature is validated by this chunk.

## Scope limits

This is the GUI integration of the existing contracts. It does not implement mixed note/Goals transactions, arbitrary independently configured models per role, a general worker pool, procedure improvement, or production update/call validation. The group journal records acceptance decisions, not a promise that notes cannot change later; ordinary per-note revision checks and undo remain authoritative. Older task records cannot recover group metadata that was never journaled.

Use a current engine when running these source features; older installed engines may not expose role status. The acceptance run used a temporary source-engine launcher, not the stale bundled runtime.

## Reproduce

From Experimental Harness: `node bench/gui_chunk1.js`. It creates its own test profiles, local provider and source-engine launcher, and overwrites only this probe's artifacts.

The final acceptance run exposed a real race between instruction inspection and review acceptance. Short engine control requests are now ordered in the GUI host, queued decisions are fenced to their original vault/session, and instruction inspection releases the session lock before acknowledging it. The new regressions force this ordering and verify the acknowledgement boundary.

The initial native acceptance script needed a correction to its own navigation test (closing a dialog that did not exist). That was a harness error; the corrected final run passes all ten checks.
