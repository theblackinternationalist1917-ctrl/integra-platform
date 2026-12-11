# W3.8 — packaged sequential-workflow evidence and observable response transport

The user asked to continue increment 4. This session began at 2026-10-18 12:13:51 UTC. No GUI or runtime source was changed; this increment advances the execution evidence and its repeatable instruments. It does not complete increment 4.

## Artifact identity

A fresh universal2 engine was built from runtime commit `65e19c3` using `ops/package_runtime.py --output dist/runtime-20261018-w38`. Engine SHA-256: `eaec4202ee94792ba4ba622039cb6ab661ed76e25811851c489ba4d50eea8f2c`. Its build verifies the bundled entailment/search models and code signature.

The committed GUI `0bdb7d6` was packaged against that engine at `/Users/anonymous/Documents/Integra GUI/dist/workorders-proof-20261018/apple-silicon.noindex/Integra.app`. The embedded engine matches exactly, all 827 shipped source/assets/package files match the GUI checkout, and strict/deep codesign verification passes. This is a local ad-hoc signature. The test app was not installed or published; the user's existing app was preserved. Identity is independently recorded in `bench/results/workorders-build-20261018-w38/manifest.json`.

## What passed

- `bench/workorders_observation.js` passes against the rebuilt executable with polling disabled and enabled. Both runs preserve the completed extraction across engine restart, insert a bounded validation prerequisite, deliver its actual handoff, finish in five requests, and settle every correlated host callback. Polling mode includes 200 concurrent inspections. These are synthetic replies, not model-quality evidence. Record: `bench/results/workorders-native-20261018-w38/result.json`.
- The actual packaged GUI passes the archived E-response replay: one-request stop, app restart, identical retained first draft, explicit budget increase, completion at three requests, unchanged nine fixture notes, no duplicate drafts, measured/synthetic usage retained, and an open Research dialog whose three displayed drafts exactly equal the saved artifacts. The screenshot was visually inspected. Final record: `bench/results/workorders-gui-replay-20261018-w38-recorded/`. Receipts are archived synthetic values: 23,100 input / 2,550 output tokens; they are not new model usage. Upstream requests: zero.
- A fresh GUI replay of C's **original two response files** accounts for both (13,500 synthetic input tokens), accepts response 2's `validate` decision, and durably schedules `followup_4`. Both server-side writes finish and close normally. The next request correctly fails because C has no archived response 3. The complete replay therefore exits nonzero and remains interrupted; the narrower acceptance/accounting check passes in `workorders-c-receipt-20261018-w38/receipt-check.json`. This shows the saved response is accepted on this fresh build; it does not establish what caused the historical C stall.

## Instrument changes and falsification

`gui_workorders_live.js` now supports byte-for-byte replay with per-response source hashes, records server-side response finish/close separately from upstream status, serializes observation-file writes, waits for preload/renderer readiness after restart, uses the current Research tab, asserts visible saved-draft values and durable request/usage limits, and distinguishes local from upstream inference. It freezes its source and support-file bytes at run start so later edits cannot alter the claimed execution identity.

`http_delivery.test.js` uses real loopback HTTP to distinguish a completed response from a client disconnect before response end. Both pass. Forcing `closedBeforeFinish=false` makes the disconnect test fail on its own assertion; source restored. A server `finish` event means bytes were handed to the server transport, **not** that the engine parsed them. The workflow receipt/decision remains separate evidence.

The first replay completed the workflow but failed on the obsolete UI selector. The second failed at a preload race after restarting. Both failures are retained (`workorders-gui-replay-20261018-w38` and `-b`), followed by successful current-UI runs (`-c`, `-final`, `-recorded`). No failed run was removed or relabeled. App logs also retain render-frame disposal warnings during app teardown; no zero-warning claim is made.

## Real inference attempts and remaining limitation

Two real local GUI attempts (`workorders-local-20261018-w38` and `-b`) refused model setup with 27%/28% free memory against the model's approximately 23% requirement plus the retained safety floor. Neither dispatched a model request. The second followed a measured improvement in free memory outside the app; the GUI's actual startup again lacked headroom.

A new headless local probe uses the packaged engine and actual GUI private workflow store, avoiding Electron while preserving the same fixture and checkpoint checks. The first invocation had an incomplete required session capability declaration and was corrected; both results remain. The corrected invocation (`workorders-headless-local-20261018-w38-b`) started one real Qwen 3.5 2B request, then Integra unloaded it under OS memory pressure (18% free reported). The workflow interrupted with unknown token/cost accounting and no completed draft. No model-quality result was obtained. The guard was not weakened and no user processes were closed. GGUF SHA-256: `aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223`.

Real-provider research quality/usage acceptance therefore remains open, requiring more memory headroom, a suitable smaller model, or working hosted credentials. The historical C cause remains unattributed. No paid or external provider request was made; spend=$0.

## Repeat

```sh
node --test bench/http_delivery.test.js
node bench/workorders_observation.js '/Users/anonymous/Documents/Integra GUI' <fresh-output> dist/runtime-20261018-w38/integra-engine/integra-engine
node bench/gui_workorders_live.js '/Users/anonymous/Documents/Integra GUI/dist/workorders-proof-20261018/apple-silicon.noindex/Integra.app' <fresh-output> replay bench/results/gui-workorders-live-migration-luna-e
node bench/workorders_local.js '/Users/anonymous/Documents/Integra GUI' dist/runtime-20261018-w38/integra-engine/integra-engine <fresh-output> '/Users/anonymous/Library/Application Support/Integra/verifier/models/Qwen3.5-2B-Q4_K_M.gguf'
```

Engine full suite: 1184 collected, 1181 passed / 3 skipped, exit 0. Node transport tests: 2 passed. Review verdict is recorded with this session's log row.

Review: `ops/reviews/review-20261018T122448Z.md`, MINOR, no blocking findings. Its one non-blocking issue (cleanup failure could leave a successful local-probe receipt) is fixed: a forced engine-exit timeout now records `passed=false` and its failure before writing the result. Verification is retained as `cleanup-check.json` beside the headless local failure. The reviewer's loopback tests were sandbox-denied; the operator reran both with loopback permitted and they passed. No second review round.
