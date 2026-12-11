# W2.10 (first half) — the rebuilt runtime carries F7, and why the install half did not land

Tick W2.10, 2026-10-17 04:37Z–04:41Z — the span of the work this record describes (first `date -u` read 04:37:04Z, the packaging failure 04:40:53Z); the write-back that carries it landed at 04:45Z. One question from the queue row, answered; one blocker, measured.
Spend **$0** (no live model call: the engine's own bundled entailment model was driven over the v2
JSONL contract, and the packaging never reached a provider).

## The question

W2.10's row says the installed app is behind the source after W2.8, and its remedy is
rebuild → repackage → install → drive the render `uncheckedReport()` produces when the check itself
fails. This record covers the **first** step's artefact and the correctness of the rebuild; the
package/install/drive half is split into **W2.11** and is blocked (below).

## The premise, re-measured before acting on it

| reading | value |
| --- | --- |
| `~/Applications/Integra.app` | 0.1.9, engine md5 `66907a231e0f0d6ef3f6feed1eca4b30` (the W2.3g build) |
| `uncheckedReport` in the installed renderer (`goalsWizard.js`, `goalsGrounding.js`) | **0** / **0** |
| `uncheckedReport` in the source (`goalsWizard.js`, `goalsGrounding.js`, `goalsBranchAi.js`) | 3 / 1 / 3 |
| `find src runtime.py THIRD_PARTY_NOTICES.md -newer dist/runtime-20261017-w23g/integra-engine` | **3** paths — `src/integra_runtime/grounding.py` and its `__pycache__` (F7's fix, `24529d1`, 2026-10-17 04:04:46Z) |

So the installed engine predates F7 and the installed renderer predates F8, as the row says.

## The rebuild

`.venv/bin/python ops/package_runtime.py --output dist/runtime-20261017-w210` → **rc=0**, 04:38:38Z.

| reading | value |
| --- | --- |
| binary | `dist/runtime-20261017-w210/integra-engine/integra-engine` |
| md5 / sha256 | `e94ef4ad5051fcea0efaa40156494818` / `d7754453a21ac03cd5df2fde48d4fd9a7fcaac47d23e38cb973cade0c53b01b9` |
| `lipo -archs` | `x86_64 arm64` (universal2, which the packager requires) |
| `codesign --verify --strict --deep` | rc=0 |
| size / files | 227 M / 150 |
| `find src runtime.py THIRD_PARTY_NOTICES.md -newer <binary>` | **0** — the build matches the source |

## The proof that F7 travelled into the artefact, and that the reading can fail

`/tmp/wf-f7-built.py` drives a **built** binary over the v2 JSONL contract as a host
(`hello` → `session.open` → `goals.source_check`) and asks two plans of it: one whose goals carry
`detail`, and one whose goals carry none. Run against two builds with the same input:

| build | built | md5 | goals **with** detail | goals **with no** text |
| --- | --- | --- | --- | --- |
| `runtime-20261017-w210` (this tick, post-F7) | 2026-10-17 04:38:38Z | `e94ef4ad…` | `unresolved`, judge `local-entailment`, checked 2, unsupported `['c3hkihd9am']` | **`unchecked`**, checked 0, `unreadable` 2, `past_bound` 0 |
| `runtime-20261017-w23g` (**currently installed**, pre-F7) | 2026-10-17 01:13:10Z | `66907a23…` | `unresolved`, judge `local-entailment`, checked 2, unsupported `['0vw98ljgdr']` | **`no_unsupported_found`**, checked 0, note blames the bound |

The pre-F7 note in full: *"All 0 goals read were found consistent with the sources; this is not a claim
that the plan is correct. 2 goal(s) past the 16-goal bound were not examined."* — the defect F7 names,
sitting in the engine the owner has installed. The post-F7 note: *"No goal was read against the sources,
so nothing was examined. This is not a pass. 2 goal(s) with no text to read were not examined."*

Both builds answer the op's **main path** unchanged (`unresolved`, same judge, the actor-swap goal
flagged), so the fix moved the pass-over-nothing case and nothing else. Re-run:

```sh
cd ~/Documents/Experimental\ Harness
.venv/bin/python /tmp/wf-f7-built.py dist/runtime-20261017-w210/integra-engine/integra-engine NEW210
.venv/bin/python /tmp/wf-f7-built.py dist/runtime-20261017-w23g/integra-engine/integra-engine OLD23G
```

## The seam the blocked half needs, named and measured

The row asks that the seam for a **failing** `sourceCheck` be named. It is an engine that cannot answer
the op, not a mock — measured against `dist/runtime-20261016-w23-final/integra-engine/integra-engine`
(built 2026-10-17 00:10:58Z, md5 `ab19bc6f77321f5b861da66f932b95ee`, which predates `cbd57c6`):

```json
{"v": 2, "type": "response", "id": "sc", "ok": false,
 "error": {"type": "ValueError", "message": "Unknown operation: goals.source_check"}}
```

`src/main/engineClient.js:70` rejects the pending call on `!msg.ok` (`item.reject(new Error(msg.error?.message …))`),
so the whole chain runs as a real failure: `branchPlanning.sourceCheck` → `goals:sourceCheck` IPC →
`goalsWizard.js:111`'s `.catch((err) => uncheckedReport(err))` → the "Plan saved" card carries the
`unchecked` notice. Launching the app with `INTEGRA_ENGINE` pointed at that build injects the failure
without touching the app's source — `resolveEngineCommand` tries `INTEGRA_ENGINE` first.

## What this does not show

- **The render itself.** Nothing was installed, so `uncheckedReport()`'s notice has not been read on
  screen; that is W2.11's work.
- **That the app's wizard still drafts a plan under the old engine.** Only `hello`, `session.open` and
  the op's failure were driven against it; that its `goals.plan`/`goals.draft` still answers (so the
  probe reaches the card at all) is to be established in the same run. If it does not, the seam needs a
  different injector and that will be recorded then.
- **Any live model behaviour.** No model was called; the judge is the engine's own bundled entailment
  model and the plan is hand-written.

## The blocker, measured

`df -h /System/Volumes/Data` → 228 Gi, 199 Gi used, **728 Mi available, 100% capacity** (189 Mi before
this tick's own cleanup). The packager died at the engine copy:

```
ditto: …/apple-silicon.noindex/Integra.app/Contents/Resources/engine/models/arctic-xs/weights.npz: No space left on device
… (8 paths) …
Command failed: /usr/bin/ditto …/runtime-20261017-w210/integra-engine …/apple-silicon.noindex/Integra.app/Contents/Resources/engine
PACKAGE rc=1        # 2026-10-17 04:40:53Z
```

A full arm64 run peaks at roughly **1.7 G** — `scripts/package-app.js` assembles the app (547 M), then
copies it *again* into a DMG stage (547 M) and writes the DMG (228 M); the install adds nothing if the
staged bundle is `mv`d into `~/Applications`, since that is a rename on one volume. Available is 728 Mi.
**The half cannot land on this machine as it stands.**

Reclaimable, *all of it this lane's own build detritus under `dist/`*, and **none of it deleted by this
tick**:

| path | size | cited? |
| --- | --- | --- |
| `Integra GUI/dist/sync-2026-10-14b` | 1.5 G | not by this lane |
| `…/Experimental Harness/dist/workflows-20261016-w22` | 1.3 G | no |
| `…/Experimental Harness/dist/workflows-20261016-w23-final` | 1.3 G | no |
| `…/Experimental Harness/dist/workflows-20261016-w23b` | 774 M | no |
| `…/Experimental Harness/dist/tasks-recovery-complete-20261016` | 774 M | no |
| `…/Experimental Harness/dist/runtime-20261017-w23g-native` | 183 M | no |
| `…/Experimental Harness/dist/workflows-20261016-w12` | 1.3 G | **yes** (W1.2's displaced copy) |
| `…/Experimental Harness/dist/workflows-20261017-w23g` | 1.3 G | **yes** (W2.3g/W1.x, and the rollback for what is installed) |

Deleted by this tick: exactly one path — its **own** partial output
`~/Documents/Integra GUI/dist/workflows-20261017-w210` (532 M, created 04:40Z by the failed run), which
took the volume from 189 Mi to 728 Mi free. Deleting the rest is the operator's call and is *not*
recommended blind: the release convention in `integra-gui` is to **keep** superseded installers
("Keep the superseded set in `previous-installers/` rather than deleting it"), so a superseded bundle
that is uncited is still the operator's rollback material.

B5 was parked for the failed build and restored byte-for-byte (`cmp` ok ×3; md5 `1fa578fa…`,
`c493f162…`, `f59db452…`), so the GUI tree is exactly as another session left it.
