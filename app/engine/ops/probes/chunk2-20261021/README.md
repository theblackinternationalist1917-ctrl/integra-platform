# Chunk 2 implementation and acceptance — 21–22 October 2026

The user requested chunk 2: private knowledge memory, remaining scheduled-work controls and resume, research validation, and update integration. These features are implemented in source and exercised in a rebuilt Apple-silicon application. **This is not a declaration that general research quality or the public update service is complete.** The user's installed application was not replaced; nothing was published.

## Delivered behavior

- **Private memory:** Settings → Memory inspects, corrects, refreshes and forgets explicit facts. App and vault scope are distinct. Note-derived facts retain exact excerpt/revision provenance, are invalidated by source edits/removal/unsaved buffers, and are rechecked before reaching an actual model request. Storage uses stable private vault identity, optimistic revision checks and owner guards. No model writes memory or shared-vault metadata.
- **Scheduled execution:** selected source fingerprints, due-task priority, per-run request/token/dollar budgets, UTC day/week aggregate allowances, machine-level admission, heartbeat/reconciliation, and history. Remaining period allowance narrows execution budgets; unknown usage does not become zero. Reasoning and remote-checker dispatch check the task budget. One in-flight request may exceed the remaining token/dollar allowance.
- **Recovery:** a run saves/checkpoints its durable task id before inference and its answer before optional publication. A retry reconciles task actions. Lost save receipts reuse exact saved output; changed output is not overwritten. Changed dependencies discard cached answers, and sources changed during inference prevent publication. Changed-source refresh skips unchanged revisions; full refresh remains available. Schedules follow a renamed vault and do not leak into a replaced folder. Tasks require the app and vault to be open.
- **Research checking:** saved draft cards expose bounded local source-support checks, with source/workflow revision checks before and after, explicit truncation/unexamined coverage, and unavailable-check errors. Favorable reports remain `no_unsupported_found`, never verified. A narrow, lossless JSON-format repair handles literal controls inside strings; missing structure or values are never guessed.
- **Updates:** the Linux packager and updater share release configuration. A manual release workflow verifies native assets and prepares a draft only after checking public-repository access. Hash, version, architecture and path checks reject incomplete/corrupt assets. A failed app move now restores the displaced current app and preserves the previous restore point; Restore keeps both versions.

API details: the GUI repository's `docs/CHUNK2_RUNTIME_API.md` and `docs/IN_APP_UPDATES.md`.

## Verification

| Evidence | Result |
| --- | --- |
| GUI full verification | **1,015 passed**; structural check and renderer smoke passed (`gui-verify.log`) |
| Final focused GUI regression | **60 passed** (`gui-targeted.log`) |
| Frozen engine suite | **1,360 passed, 3 skipped**, 1,363 collected (`engine-frozen-tests.log`, `engine-frozen-result.json`) |
| Source application + real source engine | **7 acceptance checks**, 5 localhost fixture requests; restart, memory invalidation/scope, recovery, changed-source refresh, research source check and controls/history (`native/result.json`) |
| Signed application + rebuilt bundled engine | **Same 7 checks passed**; failed publication recovered after full app restart without another inference (`packaged/result.json`) |
| Local updater feed | Real electron-updater staged a signed DMG and refused a bad SHA-512 (`update-smoke.log`) |
| Upgrade and Restore | Real signed old/new bundles, cloned into disposable paths, swapped and restored successfully; both signatures and `ai.integra.engine` identity verified, original installed app unchanged (`update-roundtrip.json`) |

The packaged research check ran the **actual local entailment model**. The provider used for native integration was a localhost synthetic fixture; these checks establish wiring, not generation quality. Screenshots were visually inspected. The installed application's existing credentials were not exercised; stable signing identity is narrower evidence than credential-access acceptance.

Builds: engine `dist/runtime-chunk2-20261021/integra-engine`; GUI `../Integra GUI/dist/chunk2-20261021/apple-silicon.noindex/Integra.app` and `Integra-0.1.9-apple-silicon.dmg`. Both build logs are retained. The bundled engine SHA-256 is `f3e632d2a354a7cf93ff199156ed49d41f99484b3ac0d88e0f4941fc613a26ff`.

`source-manifest.json` records source hashes. The frozen suite is committed base `655af31` plus its recorded overlays, including earlier chunk-1 fixes and pre-existing tracked changes. Concurrent untracked worker/procedure protocol modules and their wire tests were excluded from that frozen test snapshot. The shared-tree bundle can contain such concurrent work; the seven bundle checks are scoped to chunk 2, not certification of those other features. `shared-tree-count.json` updates current documentation count pins without representing another full-suite pass. No unrelated changes were reset or committed.

## Remaining acceptance work

**Real model research quality remains open.** `bench/workorders_acceptance.py` is a repeatable local-model probe over the existing eight-note migration fixture, with one-request checkpoint/restart, declared six-request/50,000-token maximum, saved responses, actual llama.cpp usage and unchanged-source checks. No paid API was called.

- First two attempts were refused by normal memory admission before inference (`research-local/`, `research-local-r2/`). The guard was not bypassed.
- The third attempt made two real requests (6,930 measured tokens), then stopped at malformed JSON rather than accepting a draft (`research-local-r3/`).
- After the lossless repair, the fourth attempt still encountered malformed structure and then a 600-second completion timeout. Its outstanding request/unknown usage stayed visible; no automatic replacement request was started (`research-local-r4/`). There was no completed memo and no semantic-quality pass. These failures are retained, not replaced with fixture receipts.

A capable provider still needs to complete the substantial fixture and have its memo reviewed against all ten recorded source requirements, with real usage and restart evidence. The historical archived-provider response/receipt failure is not claimed resolved by these new tests.

**Production release service remains open.** The public latest-release endpoint returned HTTP 404 (`public-feed-response.json`), which does not distinguish a missing/private repository from no published release. The release workflow needs a successful native artifact-producing run at the exact source commit, the engine's CI source location, all platform installers/metadata, a public release repository and publishing credentials. The current artifact is Apple-silicon only; the release validator correctly refuses it as an incomplete Mac release because Intel is missing (`mac-release-validation.log`). Windows/Linux native acceptance, a published upgrade and existing credential access across that upgrade remain outstanding. The draft pipeline has not been dispatched or published.

Source changes remain uncommitted alongside the existing shared-checkout work.
