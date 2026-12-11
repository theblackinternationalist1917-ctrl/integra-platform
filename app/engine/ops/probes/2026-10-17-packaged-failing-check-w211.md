# W2.11 — the failing-check render, driven on screen in the rebuilt packaged app

Tick `7495221d3dcf` (DeepSeek), 2026-10-17 06:11Z–2026-10-17 06:20Z. Queue row **W2.11** — the half W2.10 split off
once the rebuild was proven: *repackage the app from the committed GUI tree against the current
runtime, install preserving the displaced copy, then drive the render `uncheckedReport()` produces when
`goals.source_check` itself **fails***.

## The question

W2.8's F8 made both app call sites report a **failed** source check instead of reading as quiet
(`50ea761`), and W2.10 rebuilt the runtime so the engine carries F7 (`grounding.py`, `24529d1`). Neither
was verified where it counts: in the **installed** app, with the check actually failing. A unit test can
inject the rejection; only a packaged run shows what a person reads.

## Answer

**The notice renders, and the assertion that reads it can fail.** Landed and verified in the rebuilt
packaged app.

## What was measured

### The package (arm64, from the committed tree)

| what | reading |
| --- | --- |
| disk before | `df -h /System/Volumes/Data` → **2.9 Gi** available (B9's resolution measured 3.5 Gi at 05:39Z; the peak a full arm64 run needs is ~1.7 G) |
| B5 parked | `git stash push -u -- src/main/localModels.js src/renderer/css/localModels.css src/renderer/js/localModelsSettings.js` — `git status --porcelain` **empty** during the build |
| package | `npm run package -- "<harness>/dist/runtime-20261017-w210/integra-engine" "<gui>/dist/workflows-20261017-w211" --arch arm64` — **rc=0**, 06:13:37Z → 06:15:45Z (**128 s**) |
| output | `dist/workflows-20261017-w211/apple-silicon.noindex/Integra.app` + `Integra-0.1.9-apple-silicon.dmg` (228 MB) |
| embedded engine | md5 `e94ef4ad5051fcea0efaa40156494818` **==** the W2.10 universal2 build (`dist/runtime-20261017-w210`) |
| bundle `src` vs committed HEAD `src` | 784 HEAD files compared, **0 diffs**; the bundle carries 785 `src` files, the one extra is `.DS_Store` |
| `codesign --verify --deep --strict` | rc=0 |
| `lipo -archs` / version | `arm64` / `0.1.9` |
| B5 restored | `git stash pop`; `cmp` **ok 3/3** against `/tmp/wf-b5-backup/`, md5 `1fa578fa085a208babdf43e18983d767`, `c493f162d3a541cea10a2276ed7b7f21`, `f59db4529ac5772df56d8510ef4a27ec` |

### The install

| what | reading |
| --- | --- |
| Integra running before the swap | **no** (`pgrep -fl "Integra.app/Contents/MacOS/Integra"` empty) |
| displaced copy | `dist/workflows-20261017-w211/previous.noindex/Integra.app` (a `mv` one back) |
| staged bundle | `mv`-ed into `~/Applications/Integra.app` (same volume, so no extra blocks) |
| installed engine md5 | `e94ef4ad5051fcea0efaa40156494818` — matches the fresh build |
| installed renderer | `uncheckedReport` present (`goalsWizard.js` 3, `goalsBranchAi.js` 3, `goalsGrounding.js` 1) |
| installed `codesign` | rc=0 |
| installed version | 0.1.9 |

### The drive — `bench/gui_source_grounding_screen.js`, `WF_CONTROL=failing`

New mode on W2.3h's script: `INTEGRA_ENGINE` points at a build that **cannot** answer the op
(`dist/runtime-20261016-w23-final/integra-engine/integra-engine`, built 20:10:58Z, predating `cbd57c6`),
so the check fails for real — no mock, no source edit. The direct call is wrapped and its rejection
recorded. Re-run:

```
cd ~/Documents/Experimental\ Harness
WF_CONTROL=failing INTEGRA_ENGINE="$PWD/dist/runtime-20261016-w23-final/integra-engine/integra-engine" \
  node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w211-failing
env -u INTEGRA_ENGINE WF_CONTROL=failing \
  node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w211-control
env -u INTEGRA_ENGINE \
  node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w211-positive
```

| run | engine under the app | reading | rc |
| --- | --- | --- | --- |
| **A** — failing mode | the pre-`cbd57c6` build | chip `['July Crisis×']` (so the check was **asked**); `goals.plan` answered (**1** provider call, `planCount 1` — the old build still drafts a plan); direct call rejected `Error invoking remote method 'goals:sourceCheck': Error: Unknown operation: goals.source_check`; card **490×185** at (251,172); **no** `.gw-grounds` list (`noticeRect null`, `grounds []`); card text ends *"The plan could not be read against its material: Unknown operation: goals.source_check, so the goals were not checked. This is not a pass."*; renderer error/warning lines **0** | **0** |
| **B** — same assertion, **current** engine | the W2.10 build | **red**: `plain: the direct check call rejected ({"judge":"local-entailment","sources":1,"goals":4,"checked":4,…,"status":"unresolved",…})` | **1** |
| **C** — positive routes, current engine | the W2.10 build | plain: report `unresolved`, `judge local-entailment`, card **490×212**, notice **424×32**; draft (`Save progress between stages`, **3** provider calls): same report, card **560×212**, notice **494×32**; both name *Explain the Austro-Hungarian response*; renderer error/warning lines **0** | **0** |

Run C's geometry is **the same numbers W2.3h measured** (490×212 / 424×32 and 560×212 / 494×32) on the
newly installed build, which is the clause W2.11 owed about the positive routes. **spend=$0** — the
provider is a local fixture, the judge is the engine's bundled entailment model.

## What this does not show

- **A live model.** The provider is a fixture; whether a model would choose the same plan is the demo's
  blind link, unchanged from W2.3h.
- **The pointer smoke was not run this tick.** W2.3g ran it after its install
  (`smoke-editor-pointer.js --app …`, 854 positions / 35 clicks, ~5 min); this tick spent its budget on
  the drive instead and names the omission rather than implying it. The editor's click geometry was not
  touched by this tick's change — no app source file changed at all.
- **Screenshots not visually inspected** (no vision provider available), so the rendered claim rests on
  the DOM text and the measured card boxes, as in W2.3h.
- **A distributable artifact.** Local signature (`-`); no Developer ID on this Mac (B3).
