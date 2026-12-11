# Remaining workflow work

**21 October, user-requested chunk 2:** explicit private fact memory now has inspect/correct/forget, vault/app scope and source revision invalidation; scheduled tasks have dependency fingerprints, priority, actual task budgets, period allowances, durable execution/answer checkpoints, changed/full refresh, history and restart recovery; research drafts expose bounded source-support reports. Separate engine processes now serialize ledger admission. Release preparation validates native assets and creates a reviewable draft only, and failed update swaps restore the current app. Source, rebuilt-bundle and real-provider evidence and remaining acceptance gaps are recorded in `ops/probes/chunk2-20261021/README.md`. Historical table entries below describe their original landings; this note updates the host-wiring status without claiming a live release service or general research quality.

**21 October, user-requested chunk 1 GUI integration:** Settings now manages private app/vault instructions separately from chat directions; multi-note proposal groups show per-note decisions and restore partial review from the task journal; Model roles exposes the actual saved main model, generation-job policy and verifier with capability/fallback status. Source-app restart/conflict/scope acceptance is recorded in `ops/probes/chunk1-20261021/README.md`. No installed bundle was replaced. This closes those existing-contract GUI gaps, not the full remaining requirements of increments 5, 6 or 8.

User scope: P4 plus all remaining handoff increments 3–10. This is the continuing objective,
not a claim that the roadmap is implemented. The original handoff remains the requirements source.
Increments 1–2 and their completion audit are recorded separately.

**18 October user follow-up — persistent instruction functions:** explicit vault-default and app-wide instructions now persist privately across chats, with correction/forgetting, scope isolation, and per-assignment reads/publication fencing for research. Existing local chat directions stay local. Backend/bridge tests and actual desktop APIs against a fresh native engine pass; UI wiring belongs to the concurrent Claude session. This is a narrow instruction-memory slice, not completion of increment 6 or real-provider acceptance for increment 4. Review timed out: UNGATED. See `ops/probes/2026-10-18-persistent-instruction-functions.md`.

| Work | Required behavior and verification | State |
| --- | --- | --- |
| P4: continuity | Explicit standing instructions and confirmed edit references survive transcript trimming and app restart; inspect/correct/forget controls; repeat the standing-instruction-trimmed and undo-after-trim bench with matched same-code noise arms | Verified (source + packaged persistence, 2026-10-16); matched rerun noise counters corrected and existing observations reanalysed offline (F6) |
| 3: staged planning | Reusable outline/branch/coverage/repair checkpoints; stable node IDs, revision-aware partial updates; dependency eligibility/cycles; preserve unrelated user edits and placement; verify missing milestone and interrupted resume | **Verified (2026-10-19 sign-off on the current installed build — GUI `bb297d7` == installed `src`, engine md5 `c3831e5f…`):** planning checkpoint bench (kill/resume/branch actions) rc=0, source-grounding screen both routes rc=0 with both negative controls red, installed pointer smoke 854/35 rc=0, screenshots read, engine 1189 collected rc=0; the failing-check render is covered by W2.11/W2.12 on unchanged code. See `ops/probes/2026-10-19-increment3-signoff.md`. History: In progress (both halves landed: engine checkpoints `381b666`, engine ids/coverage `fc0a113`, app branch revisions `ddb3bed`/`c32de1f`, GUI checkpoint integration `f8d996a`, 2026-10-16; packaged interruption/branch proof passed W2.2b; shared generation/cancellation fixed W2.3c and fresh local comparison/packaged proof complete W2.3b; source-grounded plan checking landed engine-side `cbd57c6` UNGATED W2.3d, and the app asks for and shows that report `0de3b76` UNGATED W2.3e; the staged/draft path measured in W2.3f and **is** covered, app `0334857`; **W2.3g (2026-10-17) rebuilt the runtime so it carries `goals.source_check` — the built engine answers it with the bundled entailment model (`verifier.status` `local_ready: true`) — repackaged the app from the committed tree against it and installed it (engine md5 `66907a23…`, `codesign` rc=0, pointer smoke 854/35 rc=0); the installed app now carries an engine that can answer the op; the report rendered on screen, both routes, **measured in W2.3h (2026-10-17 03:06Z)**: in the installed `0.1.9`, the wizard's "Plan saved" card showed the goal the sources do not ground on **both** routes — a plain plan (`goals.plan`, 1 provider call; card 490×212, notice 424×32) and a staged draft (`goals.draft`, 3 calls; card 560×212, notice 494×32) — with `judge local-entailment` and 0 renderer errors, and two negative controls (no material; all goals grounded → a measured `no_unsupported_found`) each took the assertion red, so increment 3's source-grounding thread is closed end to end**; and the two commits in that thread that had landed **UNGATED** (`cbd57c6`, `0de3b76`) were re-reviewed in **W2.8** (2026-10-17), which raised **two blocking findings on this thread** — a check that read nothing reporting a pass (engine `24529d1`) and a failed check swallowed into silence (app `50ea761`) — both reproduced and fixed, and the gate over the change read READY, so this thread now carries a gate verdict as well)  **W2.10 (2026-10-17) rebuilt the runtime again so the installed app stops carrying an engine that predates F7, and split on a full disk:** `dist/runtime-20261017-w210/integra-engine` is built (universal2, md5 `e94ef4ad…`, `codesign` rc=0, 0 source files newer than the binary) and a keyless pair proves F7 is in it — a plan whose goals carry no text reads `unchecked` on the new binary where the installed engine reads `no_unsupported_found` and blames a bound it never reached; the package/install/drive half is queue row **W2.11**, blocked on the volume (B9: 728 Mi free against a ~1.7 G arm64 run), with its failing-check seam named and measured. The installed copy therefore still has the pre-F7 engine and the pre-F8 renderer, and increment 3's packaged sign-off still predates both fixes.; **W2.11** (2026-10-17) packaged the committed GUI tree against the current runtime and installed it, then drove the **failure** path on screen — the card carries the unchecked notice with no grounds list while the same assertion against the current engine goes red, so F8's fix is verified in the packaged app|
| 4: sequential orchestration | Persist bounded work orders, scoped contexts, decisions/evidence/handoffs; steering and bounded repair; aggregate limits; complete and resume a substantial source-grounded workflow | **Bounded read-only backend and adaptive prerequisites verified in source and disposable packaged app**, isolated branch. W3.1 reviews fixed cleanup and reservation races (GUI `6d59248`). W3.2 adds scoped gather/validate prerequisites, preserved original contracts and completed drafts, bounded reallocations, recorded reasons, shared budgets and cancellation fencing. Rebuilt app resumes the already-persisted adaptive graph after killing its validation worker. W3.3 adds an agent-driven packaged workflow: explicit request-budget stop, app restart/resume, three assignments and reviewed source-grounded memo; no live-provider calls, synthetic receipts only. W3.4 moves run acknowledgement after durable resume and verifies error/cleanup paths; deterministic source/native headless proof passes concurrent inspections, while the historical C packaged failure remains unattributed. Engine 1107 collected / 3 skipped; GUI 902 pass at W3.1c; no renderer changes in W3.2 or W3.4. **W3.7 (2026-10-18):** successful provider replies with missing/partial token usage now retain unknown accounting, preserve completed drafts and block further token/dollar-budgeted assignments across restart; source regression and full suite pass. See `ops/probes/2026-10-18-workorders-missing-usage-w37.md`. **W3.8 (2026-10-18):** rebuilt universal2 engine and disposable GUI; archived-response GUI restart/resume/display proof passes, native adaptive graph passes with and without concurrent inspection, fresh original C response 2 is accounted and schedules validation. HTTP finish/close and frozen script provenance are recorded. Real local attempts were refused or unloaded under RAM pressure; no quality claim or historical attribution. Record `ops/probes/2026-10-18-workorders-packaged-evidence-w38.md`. **Still incomplete:** real-provider quality/usage proof and attribution of the historical C response/receipt failure. See `ops/probes/2026-10-17-agent-driven-workorders-w33.md` and `ops/probes/2026-10-17-durable-workflow-start-w34.md`. |
| 5: grouped changes | Inspect coherent multi-note/Goals proposals, per-item acceptance and partial recovery; revision checks, earlier-operation lookup and conflict-safe rollback; supported artifact operations only | In progress (first slice landed 2026-10-17, tick W5.1: earlier-operation lookup `list_operations` and conflict-safe rollback `revert_operation` in the engine, `continuity.State.edit` keeping `exists`, with the two blocking gate findings of the ungated implementation fixed and pinned by three falsified regressions; the rest of this row — coherent multi-note/Goals proposals, per-item acceptance and partial recovery, supported artifact operations — is untouched; **W5.2** (2026-10-17) closed the W5.1 gate's non-blocking finding: a `list_operations` lookup by note path now lists every retained candidate instead of the first 20, the cap applies only to a whole-history listing, and every withheld row is stated) |
| 6: knowledge and memory | Existing graph resolution exposed through bounded tools; coverage and source revision provenance; scoped inspectable/correctable/forgettable memory, stale-source invalidation and sharing boundaries | In progress (first slice landed 2026-10-17, tick W6.1: the vault's own link graph as a bounded engine tool — `note_links`, offered only to a host declaring `vault.links`, with the op's reference implementation in `hostnav.py`; ambiguity returned rather than resolved in both directions, no destination invented, every returned entry cited, the host's own totals and truncation notice carried through, an unreadable source named rather than read as "nothing points here"; 11 tests, 10 falsifications red on their own assertions, engine suite rc=0 at 1119 passed / 3 skipped / 1122 collected, two NEEDS_WORK gate rounds whose six blocking findings are all fixed in `e4d3eb6`. **The row is not complete:** the app half (the GUI answering `vault.links`, and the packaged drive) and the rest of this increment — coverage and source revision provenance, scoped inspectable/correctable/forgettable memory, stale-source invalidation and sharing boundaries — are untouched. **W6.2 landed 2026-10-17 (tick W6.2, app `1ef4b6f` · engine `9351c00`):** the GUI now answers `vault.links` from the index it keeps and `engineIpc.js` declares the capability, so the engine's `note_links` is reachable in the app — landed from a dead tick's uncommitted tree, with the gate's one blocking finding (a link's candidates taken from parsed records, so an unreadable twin silently resolved the ambiguity) reproduced with the reviewer's own command and fixed by resolving against the identities the walk listed; ambiguity returned in both directions, an unreadable listed note named rather than read as "nothing points here"; 12 tests in `test/vaultLinks.test.js`, app `npm test` rc=0 at 926 passed / 0 failed, engine `pytest -q` rc=0 at 1123 collected, gate MINOR with two non-blocking findings queued as W6.5 (one corpus read by both suites is W6.4). **The row is still not complete:** the packaged drive is W6.3 — nothing was rebuilt, packaged or installed — and the rest of this increment (coverage and source revision provenance, scoped inspectable/correctable/forgettable memory,  **W6.3 is PART DONE, 2026-10-17 (tick W6.3):** the runtime was rebuilt (`dist/runtime-20261017-w63/integra-engine`, universal2, md5 `3e5a6c55…`, 0 source files newer than the binary, `codesign` rc=0), the committed GUI tree was repackaged against it and installed at `~/Applications/Integra.app` with the displaced copy kept (`previous.noindex`, engine `e94ef4ad…`), and the installed engine was **called** over the v2 contract with a fixture provider that asks for `note_links`: it offers the tool (10 tools) to a host declaring `vault.links` and calls `vault.links`, where a pre-W6.1 engine offers 7 and never calls it — the pair that proves the tool travelled into the artifact. The app-boundary proof — the reviewer's blocking finding on that round (`ops/reviews/review-20261017T090520Z.md`, verdict NEEDS_WORK) — is **not** met by a host-driven engine run, so this is **PART DONE** and the app-level chat drive is W6.6.) **W6.6 landed 2026-10-17 (tick W6.6, harness `fd6cd6c`):** the app boundary is proven — a chat turn typed into the installed app's composer, whose fixture provider asks for `note_links`, reads the tool's own citation on screen (`1  Index.md:2–2`, one citation mark, 0 renderer error/warning lines) because the GUI's `VaultHost` answered `vault.links`; the same assertion is red against the displaced pre-W6.1 engine and the control is red on the installed one, so the reading belongs to W6.1's change. W6.3's wire drive is preserved as `scripts/engine_links_probe.py`. **The increment is still not complete:** its remainder — coverage and source revision provenance, scoped inspectable/correctable/forgettable memory, stale-source invalidation and sharing boundaries — is untouched, and **W6.4 landed 2026-10-17 (tick W6.4)**: the `vault.links` corpus is now one artifact both suites read — `Integra GUI/test/fixtures/links-corpus.json`, byte-identical to the two hand copies it replaces and loaded by `test/vaultLinks.test.js` and by the harness's `tests/test_runtime_links.py`, so one edit to it reddens both implementations; engine `pytest -q` rc=0 at 1123 collected, app rc=0 at 926 passed / 0 failed, gate MINOR with no blocking. ~~**W6.5 remains queued** — the W6.2 gate's two non-blocking app findings~~ **W6.5 landed 2026-10-17 (tick W6.5, app `f902c09` · engine `36a1f26`):** the cited span's offset now has the whitespace `.trim()` removed subtracted from it — in the app's `mentionOf` and in the reference host's `_mention` that this row's own `hostnav.py` names — each with its own boundary-case assertion, and `test/vaultLinks.test.js` reaps the task-store directory it had been leaving behind (22 had accumulated). Engine `pytest -q` rc=0 at 1123 collected and app `npm test` rc=0 at 926 passed / 0 failed, neither count moved; app `f902c09` · engine `36a1f26`; gate READY, no blocking. **The increment is still not complete:** its remainder — coverage and source revision provenance, scoped inspectable/correctable/forgettable memory, stale-source invalidation and sharing boundaries — is untouched and is the next action) **W6.7 landed 2026-10-17, engine `ced0497`** (landed by tick W6.8 from the dead W6.7 tick's tree, **UNGATED over its final text**): the check's reading is bounded in the model's own unit — the excerpt is shrunk until the joined text fits the model's window less a claim reserve, measured with the tokenizer the judge reads through, each source is allocated over a floor so a long source cannot push a short one out, and each claim is bounded by bisection in pieces because the encoder trims both sides — and every source is reported with the `path` and `revision` it was read at, with a source carrying no revision named as untied rather than current. All four blocking and three non-blocking findings of its two gate rounds reproduce as fixed (846 → 372 excerpt pieces with every source kept; `Short` read 1 where it read 0). Engine `pytest -q` rc=0 at 1134 collected; the app half and the rest of this increment are not started **W6.9 landed 2026-10-17, the operator session (app `2e5da80` · engine drive `6ddf9ce` · runtime md5 `e4e219c3…`):** the GUI's `material()` keeps each vault note's `path` and the `revision` the host read it at — attached/pasted sources stay untied — the grounding card shows the engine's scope sentences on a favourable status (quiet stays quiet when every source is tied and wholly read), and the packaged install read the engine's *"1 of 2 sources carried no revision…"* sentence on screen, red both ways where the old card swallowed it (probe `ops/probes/2026-10-17-provenance-screen-w69.md`); app `npm test` 1902/1902, `npm run smoke` rc=0; engine full suite rc=0 at 1183 collected. **Still untouched:** the memory/invalidation/sharing half of this increment — scoped inspectable/correctable/forgettable memory, stale-source invalidation and sharing boundaries |
| 7: recurring workflows | Persistent logical run IDs/checkpoints/outputs; changed-input dependency selection and full refresh; deduplicated retry/catch-up, priorities and resource caps, no output-trigger loops; while-app-open lifecycle stated honestly | **In progress** (second slice landed 2026-10-21, engine `70ff955`: the run ledger takes a ceiling on runs in flight across the whole store plus a priority, and a slot at the ceiling answers `deferred` writing nothing, so it is still owed and names the lowest priority run it waits behind; `unchanged` is still answered under a full ledger. 24 tests, full engine suite rc=0 on the committed tree, 1220 collected. Reconciled runs, checkpoints/outputs over the wire, cost caps and the while-app-open lifecycle are still open) **W7.3 (2026-10-21, engine `2b408fd` · `a90a4e3`): a run whose writer died is reconciled rather than left in flight.** `heartbeat()` records that a run is still being worked on and `reconcile(at, stale_after)` marks a run silent past the caller's window as `failed`, with the silence in seconds, so the slot answers `retry` and the ceiling slot it held is released; the window is a required argument because only the host knows what a run of its own takes, a finished run is never rewritten, and no usage is invented for an interrupted one. 31 tests (7 new), six falsifications red on their own assertions, full engine suite rc=0 at 1227 collected; gate round 2 READY after fixing round 1's blocking null-heartbeat finding. Still open: **host wiring (no host calls this ledger yet, so no packaged evidence exists), checkpoints and outputs over the wire, cost caps, and the while-app-open lifecycle.** **W7.4 (2026-10-21, engine `9dd808a` · `1559f58`): the ledger is reachable by a host.** `recurring.begin` / `finish` / `heartbeat` / `reconcile` / `inspect` answer over the v2 wire and `hello` advertises `recurring`; server-level because the ceiling counts runs across the whole store, and the store root is configuration, never a wire argument. 9 tests, five falsifications red on their own assertions, a process-level probe 9/9 over real pipes, full engine suite rc=0 at 1236 collected. Gate round 1 NEEDS_WORK (a bare-string `outputs` was iterated one path per character, defeating the loop guard), reproduced and fixed at the boundary; round 2 READY. **Still open: host execution** — no host calls these ops yet, so no packaged evidence exists — checkpoints and outputs over the wire, cost caps, and the while-app-open lifecycle. **W7.5 (2026-10-21, engine `7a6f0b2`): a cost ceiling the ledger can add up.** `begin` takes a budget naming tokens and/or usd plus the window they cover; the ledger sums the named figures out of every finished attempt whose own start falls in that window and defers the slot, writing nothing, once it is spent or once an attempt in it recorded no usable figure. Each attempt is kept with the moment it started, so a refresh cannot hide spend, and a nonfinite figure reads as unmeasured. 12 tests, six falsifications, full engine suite rc=0 at 1248 collected; gate rounds 1 and 2 both NEEDS_WORK and all three blocking findings fixed, the last after round 2's verdict (both values in the corrections log). Still open: host wiring, checkpoints and outputs over the wire, the while-app-open lifecycle. **W7.7 (2026-10-21, app `9bced28`): the app calls the ledger — increment 7's host wiring.** A scheduled task asks `recurring.begin` for its own definition (`task:<id>`) on an hour grid, so a retry inside the same clock hour is the same run while a catch-up hours later is a new one; the run is settled with the turn's own `usage` and the note it wrote, heartbeated while the turn runs, and retired by one reconcile per vault open so a run a killed app left in flight does not hold its slot. An engine that cannot answer admission runs the task undeduplicated and says so. 13 tests, three mutations red on their own assertions, app suite 993 passed / 0 failed. Gate round 2 found three blocking defects (a session switch during admission, concurrent admission, a stranded lease on a persistence error), all fixed after that verdict. **Still open: a packaged proof, and the while-app-open lifecycle measured rather than stated.** |
| 8: model roles/tools | Capability-aware generation/orchestration/validation settings, honest fallbacks and warm local lifecycle; evaluated judgment policies and structured document operations with preserved content | In progress (first slice landed 2026-10-21, engine `7bb092e` · `7fb8693`: `roles.py` resolves orchestration, generation and validation to the backend that can actually serve each one — from an observed credential, the provider's tool-call support, a loaded local judge or an Apple answer — and reports a role nothing can serve as unavailable with the missing capability named; `roles.status` carries the report over the v2 wire and `hello` advertises `role_settings`; 14 tests, the gate's two blocking findings reproduced and fixed, engine suite rc=0 at 1274 collected. **Still open:** the app does not read the report, assignments are per-request rather than persisted settings, and evaluated judgment policies and structured document operations are untouched) |
| 9: workers/backends | Bounded independent workers with ownership, dedupe, cancellation and usage propagation; serialize overlapping writes/integrate against fresh revisions; local adapter contract and conformance before optional remote backends | **In progress (first slice landed 2026-10-21, engine `c794f67` · `e2a9c91`):** the worker registry — one live worker per assignment (dedupe by task + sorted scope + output), ownership that refuses another caller's `settle`/`cancel`, a child's depth derived from its parent and capped at `max_depth`, a ceiling that refuses and records nothing, cancellation that walks through a stage that already settled, and usage summed from what each worker reported with a missing, negative or non-finite figure named unknown (`usage_complete` false). 15 tests in `tests/test_runtime_workers.py`; nine falsifications (six before the gate, three after it) each red on its own named test with the module restored md5-identical; full engine suite rc=0, 1318 collected; gate round 1 NEEDS_WORK (two blocking findings, both reproduced and fixed in `e2a9c91`) and round 2 READY (`ops/reviews/review-20261021T164139Z.md`). **Still open:** nothing calls the registry yet — no v2 op and no host wiring, so no packaged evidence exists; serialising overlapping writes and integrating them against fresh revisions, the local adapter contract and conformance, and optional remote backends are untouched. |
| 10: procedure improvement | Trusted versioned candidates, provenance/applicability, isolated matched comparisons including failures, evidence-backed acceptance/rejection and rollback; no automatic production self-modification | **In progress** (five slices landed 2026-10-21/22: the store `bbd7e21` — versioned candidates whose body is its digest, required provenance, applicability stored with the version, matched comparisons that retain failures, evidenced adoption and rollback to the preserved prior version; reachable over the v2 wire `eea1f19`; a damaged store refused rather than read as an empty one `95b2d5c`; and isolation `5ee349f` · `aed6a8e` — a comparison whose two arms share a run refused by name, an unstated outcome refused rather than read as a failure, `isolated` and `unisolated` in every piece of evidence — gated NEEDS_WORK then READY.; and applicability's `scope` checked against a comparison's cases (W11.4, whose commit the log row names) **Still open:** nothing calls the store, so no packaged evidence exists; only a host decides which cases a procedure is measured on; applicability's `scope` is enforced against a comparison's cases (the fifth slice, W11.4: an out-of-scope or scope-silent case is refused by name and nothing is recorded, and the other application keys are carried in the evidence as unenforced rather than implied applied); and "no automatic production self-modification" is currently a property of the API shape rather than a check. See `ops/probes/2026-10-22-procedure-isolation-w113.md`) |

## P4 evidence (16 October 2026)

Source-level implementation is complete and verified:

- Engine `src/integra_runtime/continuity.py`: conversation-scoped verbatim standing instructions and
  confirmed edit references, independent of transcript trim. `conversation.read`/`conversation.write`
  host capability persists the private state; plain Python hosts keep it for the session.
- Commands (`conversation.inspect` / `forget_rule` / `update_rule`) and GUI controls
  (`src/renderer/js/conversationRules.js`, `src/main/conversationState.js`).
- Runtime suite green (1022 passed, 6 skipped); `tests/test_runtime_continuity.py` 6 passed;
  `test/conversationState.test.js` 4 passed.
- Matched live comparison `bench/results/paired-continuity-20261016-d.{jsonl,json}` on the two failing
  STATE tasks (standing-instruction-trimmed, undo-after-trim), reference `continuity-baseline` with only
  retention disabled, same provider and budget:

  | arm | standing-instruction-trimmed | undo-after-trim | usd |
  | --- | --- | --- | --- |
  | continuity-baseline | 0/3 | 0/3 | 0.045 |
  | continuity | 3/3 | 3/3 | 0.048 |
  | continuity-rerun | 3/3 | 3/3 | 0.042 |

  Both tasks improved in this sample and the same-code rerun reproduced it. F6 now measures that
  comparison explicitly: six matched same-code pairs, zero unmatched, zero run flips and zero task-
  majority flips. Missing measurements are null, not zero. Offline reanalysis preserves the original
  observations: `bench/results/paired-continuity-20261016-d-noise-reanalysis.json`. This small sample
  does not establish a broader reliability estimate; no new paid run was needed.
  The earlier `-b`/`-c` attempts are void: they ran without the local verifier model and against a
  concurrent engine rebuild. The source verifier now resolves from a downloaded copy in the Integra
  data folder.

Packaged-app sign-off, step 1 (done 2026-10-16, tick W1.1): the shared runtime engine was rebuilt from
the current source — `.venv/bin/python ops/package_runtime.py --output dist/runtime-20261016-w11`
(universal2, `rc=0`, 67 s, 227 MB / 150 files, models bundled and found by the engine's own
`models_seen()` check). The superseded `dist/runtime` build (04:41Z) predated `server.py` (05:12:59Z),
`goals.py` (05:12:27Z) and `planning.py` (05:13:47Z); against the new binary
`find src runtime.py THIRD_PARTY_NOTICES.md -newer <binary>` prints nothing, where the same command
against the superseded binary printed 12 paths. The new binary's `hello` advertises 17 capabilities
including `plan_revision`, which the superseded build lacked (16) and the installed 2026-10-13 engine
lacks along with `conversation_state` (13). md5 `4facc7517cfd465f469a8232cb14640c`, sha256
`50253bb7a96aa342bb71a126e82bf43f235c0b3cc332edb04631a044be3ea6c9`; `codesign --verify --strict --deep`
`rc=0`. Record: `ops/probes/2026-10-16-runtime-rebuild-w11.md`.

Packaged-app step 2 is done (2026-10-16 13:48Z): the W1.1 binary predated the later planning fix, so
rebuilt `dist/runtime-20261016-w12` and packaged a clean GUI `c32de1f` snapshot. Installed at
`~/Applications/Integra.app`; displaced app retained beside the build. Signature, DMG checksum, engine
hash and installed-source identity checks pass. Record: `ops/probes/2026-10-16-package-w12.md`.
Step 3 is done (2026-10-16 13:57Z): `bench/gui_continuity.js` drove that installed app with a local
fixture provider. After 14 filler turns and engine SIGKILL, the same rule/edit state reloaded and an
undo restored the exact original note. After full app restart and reopening the chat, provider requests
contained retained rules and correctly associated path/hash/diff evidence beyond carried history. A
new chat was empty; UI correction and forgetting worked; forgotten state survived another restart.
The oracle rejects swapped evidence and unrelated paths. Record: `ops/probes/2026-10-16-packaged-continuity-w13.md`.
This proves packaged persistence/context delivery; live model quality and F6 remain separate.

## Increment 3 evidence (partial, 16 October 2026)

Engine-side staged/revisable planning is implemented and tested. Whole-plan generation is kept; the
new layer sits beside it. The engine now also has host-backed checkpoints (`381b666`); GUI integration landed in `f8d996a`, with packaged proof recorded below.

- New `src/integra_runtime/planning.py`: `prepare` assigns stable node IDs and a revision and keeps
  IDs already present; `apply` is revision-gated and splices only the named branch or node, so
  unrelated branches, unrelated nodes, their IDs and their `position` are carried through verbatim;
  `validate` checks structure, dependency existence and cycles, and a requested weekly cadence;
  `coverage` is deterministic (goal/branch counts, milestone weeks, missing weeks, ready/blocked
  dependencies). `expand` and `repair` write one branch with any completion and merge it in.
- `goals.py`: `goals.plan` now returns host-assigned IDs and a revision; `goals.run` dispatches the
  new `goals.coverage` / `goals.expand` / `goals.repair` operations. `server.py` routes them (coverage
  needs no model; expand/repair use the main model and are refused in words on the downloaded local
  model) and advertises the `plan_revision` capability.
- GUI `src/main/goals/generatedPlan.js`: an engine plan's branch and goal IDs are preserved (a
  missing, malformed or duplicated ID falls back to a fresh one); the top-level plan ID is still
  host-assigned. Additive — no existing GUI behavior changed.
- Tests: `tests/test_runtime_planning.py` 12 passed (ID stability across revision, unrelated branch
  and placement preserved, stale revision refused, dependency cycle detected, missing weekly
  milestone reported, expand/repair touch only the named branch, expand straight after a whole plan,
  coverage op over the server with no model). GUI `test/assistantPlans.test.js` 6 passed.
- GUI round-trip: the Goals pane now calls `goals.expand` / `goals.repair`. New main-process
  `src/main/goals/branchPlanning.js` converts the stored plan to the engine's shape (due dates →
  `offset_days`, ids kept), calls the engine, and merges only the named branch back — every other
  branch, id and canvas position is carried through, and a goal the model keeps is matched to its old
  id by title so its set and attempts survive (it saves the whole plan through `store.save`, so
  host-only fields are preserved). New IPC `goals:expand` / `goals:repair` in `goalsIpc.js` and
  `preload.js`; the goal menu (`goalsMenus.js`, branch only, AI plans only) offers "Write this branch
  with AI…" and "Repair this branch with AI…", the latter asking what is wrong first in a
  one-question `<dialog>` (`goalsPrompt.js`), driven from `goalsBranchAi.js`. GUI `test/goalsBranch.test.js`
  4 passed (engine request shape, other branch/canvas preserved, id reuse keeps attempts, refusals).
- Suites green: engine `1053 passed, 3 skipped` (1056 collected); GUI `879 passed`; `npm run check`
  clean.

Engine checkpoint follow-up (2026-10-16): `381b666` adds `goals.staged/resume/checkpoint`, revision-checked
private host state and a reference disk store. It checkpoints the existing outline/branch pipeline,
retains node IDs and full objectives, refuses changed inputs, retries unfinished invalid stages and
returns completed output without inference. A hosted adapter reuses those stages. Thirteen tests
cover fresh-Session resume, lost completion receipt, stale writes, invalid replies, callback cleanup
and coverage; full suite 1071 collected / 3 skipped, exit 0. Seven enforcement mutations fail. Evidence:
`ops/probes/2026-10-16-planning-checkpoints-w21.md`.

GUI checkpoint integration is landed (2026-10-16, tick W2.2a): app `f8d996a` adds the private,
revision-checked `PlanningStore` (`planning.read`/`planning.write` behind the engine's
`plan_checkpoints` capability, one mutation queue per draft, compare-and-swap on `expected_revision`,
durable temp-file write with the session guard checked before the rename), the
`goals:draft`/`goals:drafts`/`goals:resumeDraft`/`goals:discardDraft` IPC, the wizard's drafts section
with a "Save progress between stages" toggle, and an install path through the existing checked Goals
persistence (`installCheckpoint`), so a lost receipt reuses the plan it already made rather than
drafting a second one. It was landed from a dead Codex session's uncommitted tree after re-measuring
every claim; the gate raised one blocking finding — the vault owner was re-captured inside `execute()`
after the durable draft create, so a vault switched during that await dispatched one vault's material
under another's session — now fixed, with a regression that fails when the fix is reverted. App
`npm run check` clean, **897 passed / 0 failed**, `npm run smoke` rc 0; engine `pytest -q` rc 0,
1071 collected. Evidence: `ops/probes/2026-10-16-gui-checkpoint-w22a.md`, gate
`ops/reviews/review-20261016T225651Z.md`.

Packaged checkpoint/branch proof is complete (W2.2b, 2026-10-16 23:26Z): rebuilt the current engine,
packaged clean GUI `f8d996a`, installed with the previous app retained, then killed the real bundled
engine during the second branch. After full app restart, only that branch was regenerated; completed
IDs survived, missing weekly milestones were shown, and reopening a saved draft made no duplicate
plan. Both branch menu actions preserved concurrent edits to another branch, canvas positions and
personal note/completion fields. The captured repair request contains the submitted problem and branch;
a wrong-problem mutation fails the check. Editor pointer smoke passed 854 positions / 35 clicks.
Engine suite rc=0 (1071 collected / 3 skipped). Local fixture only, no paid inference. Evidence:
`ops/probes/2026-10-16-packaged-planning-w22b.md` and
`bench/results/packaged-planning-20261016-w22b/`.

Increment 3 remains open for W2.3: audit the dedicated and assistant planning entry points against
intended behavior, compare staged and whole-plan generation on representative workloads, and identify
any semantic coverage/assignment acceptance gaps. The fixture proves persistence and host integration;
it does not establish live model quality or path selection.

Retain existing host boundaries, explicit budgets, full-access policy, small-model course restrictions,
and deterministic context compaction. Do not restore the removed model-editable context-file system.
Use real product workflows and verify the rebuilt packaged app before calling an increment complete.
Keep source commits and Windows publishing sync separate from unrelated local changes. Native CI
currently cannot start because of the account's Actions budget; recheck before claiming native results.


Increment 3 concurrency follow-up (2026-10-16): app `c32de1f` closes W1.4 with a common store mutation
queue. Page saves already in flight and page saves queued during revision publication preserve the
serialized result; branch conflict checks and merges run inside the same store operation. Two new
regressions, 14 branch tests total, 889 GUI tests and smoke pass. The review’s additional ordering was
fixed before commit and its test fails when queue serialization is removed. Evidence:
`ops/probes/2026-10-16-atomic-branch-revision-w14.md`. Engine checkpoints, GUI integration and packaged planning verification subsequently landed; see W2.1/W2.2 above.

Increment 3 entry-point audit (W2.3c, 16 October locally): `goals_service.py` now routes both dedicated
Goals generation and the assistant plan tool through the same Apple/local/hosted policy. Local refusal
never falls through to unchecked whole-plan generation. Cancellation checks fence later branches,
decoding retries and hosted shape retries; long global constraints remain in branch prompts. Five
new regressions; engine suite 1081 collected / 3 skipped, exit 0. Historical three-subject diagnostics
show mixed results, incomplete source labels and a staged generation failure; no quality winner is
claimed. See `ops/probes/2026-10-16-shared-planning-service-w23c.md`. Fresh local comparison and rebuilt
app evidence remain a separate follow-up; executable assignment production is still increment 4.

Fresh comparison and packaged follow-up (W2.3b, 16 October locally) are complete. One current-code
Qwen local pair per subject (enzymes, history, markets) produced six structurally valid plans; staged
outputs were larger and mostly lacked source labels on ordinary goals. Both forms contained a
history detail that disagreed with the supplied source, despite passing structural/topic checks.
This establishes the open semantic validation gap W2.3d, not a quality winner. Installed assistant
small-pipeline routing and checkpoint/branch recovery pass with bundled engine SHA256 `fe023482…`.
Full engine suite 1083 collected / 3 skipped, rc=0. Evidence:
`ops/probes/2026-10-16-current-planning-comparison-w23b.md`. Increment 3 remains in progress;
source-grounded validation must flag such unsupported details before claiming semantic acceptance.

Source-grounded plan checking, engine half (W2.3d, 2026-10-17, tick `7495221d3dcf`): `cbd57c6` adds
`integra_runtime/grounding.py`, which reads each goal's `detail` against the provided sources with
the local entailment model (`nli.py`) and returns a report whose status is `unchecked` / `unresolved`
/ `no_unsupported_found` — **never** `verified` — listing the goals the sources do not ground. It
ignores the model's own `sources` labels as evidence, decides only what `verifiers.verbatim` can
before the model, and is bounded (goals past the bound are reported unexamined). Wired as the
`goals.source_check` op and as a `check_sources`-gated `grounding` sibling on
`goals.plan`/`expand`/`repair`. Twelve keyless tests with an injected judge; three falsifications red
on their own assertions. Engine suite rc=0, **1095 collected / 3 skipped** (four count pins moved).
**Landed UNGATED** — Codex usage-limited, resets 03:56Z. The app does not yet surface the report;
that app half is W2.3e.

Source-grounded plan checking, app half (W2.3e, 2026-10-17, tick `7495221d3dcf`): `0de3b76` makes the
check reach a person. `branchPlanning.sourceCheck(planId)` asks the engine's `goals.source_check` with
the plan in the engine's own shape and the material stored beside it, and returns `null` **without
asking** when the plan has no material; `goals:sourceCheck` carries it read-only (no `after`, so no
reminder sweep); `goalsGrounding.js` renders the report — `no_unsupported_found` shows nothing,
`unresolved` lists the goals the sources do not ground, and `unchecked` shows the engine's own words
because a check that could not run must not read as one that passed. The wizard's `completed()` awaits
the check and shows the goals in the "Plan saved" card beside the missing-milestone notice, still
opening the plan directly when the check is quiet; a branch rewrite names the count in the canvas
flash. App `npm run check` clean, **909 passed / 0 failed** (897 + 12 new), `npm run smoke` rc 0; two
falsifications red on their own assertions (the wizard's notice removed, the branch flash removed),
both files restored byte-for-byte. **Landed UNGATED** — the gate could not run (Codex usage-limited,
`verdict=unknown` after 3 s, resets 03:56Z). **Not established:** no live plan was checked (the report
is injected in the app's tests and the judge in the engine's), the rebuilt packaged app does not
verify it, and a draft made with "Save progress between stages" is recorded here as not checked at all,
because the staged pipeline ignores `check_sources` — W2.3f carries both. **The staged half of that
claim was measured in W2.3f and is wrong: a drafted plan *is* checked** — see the W2.3f paragraph below.
Evidence: `ops/probes/2026-10-17-source-grounding-surface-w23e.md`.

Staged/draft path of the source check (W2.3f, 2026-10-17, tick `7495221d3dcf`): the W2.3e probe's
claim that a draft made with "Save progress between stages" **is not checked** was measured and is
**wrong** — it reasoned about the engine's `goals.staged`/`goals.resume` pipeline (which does ignore
`check_sources`) and never read the app's call site. `goalsWizard.completed()` calls
`api.goals.sourceCheck(plan.id)` unconditionally, and the plan a draft produces is installed with its
material (`checkpointPlanning.js`), so both routes into a drafted plan are checked — the fresh staged
submit and a resume from the drafts list. Two tests in `test/goalsGroundingSurface.test.mjs` drive both
and require `goals.source_check` asked once with the saved plan's id; three mutations each took a named
test red and nothing else (the check removed from `completed()` → tests 1/5/6; the staged route bypassed
→ test 5; the resume result not handed to `done` → test 6), with `goalsWizard.js` and `goalsDrafts.js`
restored byte-for-byte from copies. App `npm run check` rc 0, **911 passed / 0 failed** (909 + 2),
`npm run smoke` rc 0, app `0334857`. **Landed UNGATED** — Codex usage-limited, resets 03:56Z. Evidence:
`ops/probes/2026-10-17-staged-source-check-w23f.md`; the stale bullet is struck and annotated in the
W2.3e probe. The packaged proof the row also carried is now **W2.3g**.

The re-review of the ungated commits (W2.8, 2026-10-17, tick `7495221d3dcf`): the lane's Next line made
this the next action once Codex's 5-hour window reopened at **03:56Z**, and it ran at 03:58Z in two parts
under L0's pattern — engine `--base d19410c` (**NEEDS_WORK**, 82 s) and app `--base f8d996a`
(**NEEDS_WORK**, 91 s). It raised **two blocking findings, both on this thread's own work**, and both are
fixed: `grounding.py` returned `status no_unsupported_found` over `checked: 0` for a plan whose goals
carry no `detail` — a pass over nothing, with the note blaming the bound it never reached — now
`unchecked` when nothing was read, with `unreadable` and `past_bound` counted and named apart
(engine **`24529d1`**); and the app's two source-check call sites swallowed a failed request into
silence via `.catch(() => null)`, so an engine failure, an unsupported op or a timeout read as "the
sources raise nothing" — now `uncheckedReport()` on both paths (app **`50ea761`**). Both findings were
reproduced before being accepted, both fixes were falsified with the file restored byte-for-byte, and
the gate over the resulting change read **READY** (`review-20261017T040833Z.md`). Engine suite rc=0,
**1097 collected / 3 skipped** (four pins moved); app `npm run check` rc 0, **914 passed / 0 failed**,
`npm run smoke` rc 0. The one non-blocking finding — W2.4's `queue.Empty` hole at
`tests/test_runtime_shutdown.py:53` — is queue row **W2.9**, not fixed here. Evidence:
`ops/probes/2026-10-17-gate-rereview-w28.md`.

The reply ceiling's last hole (W2.9, 2026-10-17, tick `7495221d3dcf`): W2.8's single non-blocking finding is fixed and falsified. `tests/test_runtime_shutdown.py`'s `response()` blocked on `rows.get(timeout=max(.01, deadline - monotonic()))`, which raised `queue.Empty` **out of the test** before the named `pytest.fail(waiting.message(...))` was reached, so a queue that stayed empty for the whole 5 s ceiling read as *the machine produced nothing* rather than as the ceiling expiring. Reproduced by mutating the input the wait blocks on (the reader thread made a no-op): before `E _queue.Empty` at `queue.py:209`, after the fix `E Failed: the reply to 'open' did not arrive within 5 s` with 0 `queue.Empty`/`StopIteration`/`IndexError` leaked. The fix is the reviewer's minimal one and the shape `tests/test_runtime.py:432` already uses. W2.4's probe is corrected **in place** (struck, with both readings beside it): this is a **sixth** failing site, not the fifth, and the 0-second sweep could not see it because `seconds = 0` makes the loop condition false on entry and skips the loop — a wait's sweep must name three leak shapes, not two. Engine `pytest -q` rc=0, **1097 passed / 3 skipped / 1100 collected**; no test added or removed, so the four suite-size pins did not move; no app path touched. Gate **READY** (`ops/reviews/review-20261017T043138Z.md`). Evidence: `ops/probes/2026-10-17-queue-empty-hole-w29.md`.

Runtime rebuild for W2.10 and its disk wall (W2.10 first half, 2026-10-17, tick `7495221d3dcf`): the row said the installed app is behind the source after W2.8, and the premise was re-measured before acting — `~/Applications/Integra.app` is 0.1.9 with engine md5 `66907a23…` and a renderer carrying **0** `uncheckedReport` where the source has 3 / 1 / 3, and `find src runtime.py THIRD_PARTY_NOTICES.md -newer dist/runtime-20261017-w23g/integra-engine` names `grounding.py` (F7, `24529d1`). The rebuild is `dist/runtime-20261017-w210/integra-engine` (rc=0, 04:38:38Z, universal2, md5 `e94ef4ad…`, sha256 `d7754453…`, `codesign --verify --strict --deep` rc=0, **0** source files newer than the binary), and F7 is shown to have travelled into the artefact by a keyless pair on the v2 contract: the same plan whose goals carry no text reads **`unchecked` / checked 0 / unreadable 2** on the new binary and **`no_unsupported_found`** on the installed one, which blames *"2 goal(s) past the 16-goal bound"* it never reached, while both read `unresolved` / `local-entailment` on a plan whose goals do carry text. The package/install step could not run: `npm run package -- … --arch arm64` died at the engine copy with `No space left on device` (8 paths, `PACKAGE rc=1` 04:40:53Z) because the volume had 189 Mi free and a full arm64 run peaks near 1.7 G. That half is queue row **W2.11** with blocker **B9**; the failing-check seam it needs is `INTEGRA_ENGINE` pointed at `dist/runtime-20261016-w23-final/integra-engine/integra-engine`, which answers `Unknown operation: goals.source_check` — a real failure the app's own `uncheckedReport()` path then renders. B5 was parked for the attempt and restored byte-for-byte (3/3 `cmp`); the only path removed was the tick's own 532 Mi partial output. Evidence: `ops/probes/2026-10-17-installed-behind-w210.md`.

The failing-check render in the packaged app (W2.11, 2026-10-17, tick `7495221d3dcf`): W2.10 split this off once the runtime rebuild was proven, and it is now landed whole. The app was repackaged arm64 from the **committed** GUI tree against `dist/runtime-20261017-w210` (rc=0, 06:13:37Z→06:15:45Z, 128 s; embedded engine md5 `e94ef4ad…` matches that build, 784 committed `src` files compared with **0 diffs**, `codesign` rc=0), installed by `mv` with the displaced copy kept beside it (engine md5 matches, `uncheckedReport` present), B5 parked for the build and restored `cmp` 3/3. What the tick was for: the installed app was driven with `INTEGRA_ENGINE` at a build that **cannot** answer `goals.source_check` (`dist/runtime-20261016-w23-final`, built 20:10:58Z, predating `cbd57c6`), so the check fails for real — no mock and no source edit. **Run A** (rc=0): the material chip was present (the check was asked rather than skipped), the old engine still drafted a plan (1 provider call), the direct call rejected *Unknown operation: goals.source_check*, and the "Plan saved" card rendered **490×185** carrying *"The plan could not be read against its material: Unknown operation: goals.source_check, so the goals were not checked. This is not a pass."* with **no** grounds list and 0 renderer errors. **Run B — the falsification** (rc=1): the same assertion against the **current** engine is red, with the engine's own `unresolved` report. **Run C** (rc=0): both positive routes re-render on the new install at W2.3h's own geometry (plain 490×212 / notice 424×32; draft 560×212 / 494×32). spend=$0. **Not done:** the installed-app pointer smoke (~5 min) was not run this tick, and the screenshots were not visually inspected (no vision provider) — both stated in the probe rather than implied. Evidence: `ops/probes/2026-10-17-packaged-failing-check-w211.md`.
