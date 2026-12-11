# W2.3g — the rebuilt engine carries `goals.source_check`, and the app is rebuilt and installed

Tick `7495221d3dcf` (DeepSeek), 2026-10-17 ~01:09Z–~01:2xZ. Queue row **W2.3g**, split at its own
sentence: this record covers *"rebuild the engine runtime so it carries `goals.source_check`, repackage,
install preserving the displaced app"*; the remaining clause — *"drive the check in the rebuilt app on
**both** routes"* — is **W2.3h**, because a full packaged UI drive would not fit the tick's ~25-minute cap.

## The question

W2.3e surfaced the engine's source-grounding report in the app (`0de3b76`), and W2.3f showed both routes
into a drafted plan ask it (`0334857`). But the **installed** app could not show anything: the installed
engine `fe023482…` came from `6eae9a3` and predates `cbd57c6`, so it cannot answer `goals.source_check`,
and the app's `.catch` swallows the unknown-operation rejection — an install today would silently show
nothing. Two questions no unit test answers:

1. Does a **rebuilt** engine carry the op and answer it?
2. Is the **bundled** entailment model `ready()` in that build (so the check reports real readings, not
   `unchecked`)?

## Answer

**Yes to both.** And the rebuilt app is packaged, verified and installed.

## What was measured

### The engine runtime

| what | reading |
| --- | --- |
| build | `.venv/bin/python ops/package_runtime.py --output dist/runtime-20261017-w23g` — **rc=0**, 01:12:28Z → 01:13:22Z (**54 s**) |
| arch | `lipo -archs` → `x86_64 arm64` (universal2) |
| models bundled | `nli/weights.npz ab6fc9347db277e9`, `nli/spm.model c679fbf93643d19a`, `arctic-xs/weights.npz 3668ffe8677a9739`, `arctic-xs/vocab.txt 07eced375cec144d` |
| source match | `find src runtime.py THIRD_PARTY_NOTICES.md -newer <binary>` → **empty** (the binary is not older than any source file, so it carries `cbd57c6`/`grounding.py`) |
| binary md5 | `66907a231e0f0d6ef3f6feed1eca4b30` |
| binary sha256 | `a4d96c64f35950ed5c33cdf7d6ccfe0883b9ee3efe7defdc53914466d305a32b` |

A first `--arch native` (arm64-only) build was made and **discarded**: `npm run package` refused it with
`The engine is not universal2; rebuild with ops/package_runtime.py` (rc=1, instant, no time lost). The
native build sat at `dist/runtime-20261017-w23g-native` (md5 `30a1774062c371704198ebd106d09d4c`).

### The built engine, keyless (no provider, spend=$0)

Script `/tmp/wf-probe-sourcecheck.py` drives the engine over v2 JSONL as a host
(`hello` → `session.open` → `goals.source_check`). Re-run:

```
cd ~/Documents/Experimental\ Harness
.venv/bin/python /tmp/wf-probe-sourcecheck.py \
  "$PWD/dist/runtime-20261017-w23g/integra-engine/integra-engine"
```

| op | reading |
| --- | --- |
| `hello` | `ok=true`; `capabilities` include `goals`, `plan_revision`, `plan_checkpoints` (and 15 others) |
| `verifier.status` | `local_ready: true` — **the bundled entailment model is ready in the built engine** |
| `search.status` | `ready: true` |
| `goals.source_check` | `ok=true`, `revision=0` |

The `goals.source_check` reply, verbatim:

```json
{"revision": 0, "grounding": {"judge": "local-entailment", "sources": 1, "goals": 2, "checked": 2,
 "status": "unresolved",
 "unsupported": [{"id": "6eu3saqyyi", "title": "Austro-Hungarian mobilisation",
   "reason": "the sources do not support this: Austria-Hungary mobilised its army to support Serbia against Russia."}],
 "note": "1 of 2 goals read were not grounded in the sources — a question to answer, not a rejection.", "bound": 16}}
```

The synthetic plan carried two goals — *"Russia mobilised its army in support of Serbia"* (grounded by the
supplied sources) and *"Austria-Hungary mobilised its army to support Serbia against Russia"* (the W2.3b
actor swap) — and the check flags **only** the second, with `judge: "local-entailment"` (i.e. the bundled
model was actually used, not skipped for `unchecked`). The reported id `6eu3saqyyi` is assigned by
`prepare()`, not the `g2` in the request.

### The app bundle

| what | reading |
| --- | --- |
| package | `npm run package -- "<engine dir>" "<out dir>" --arch arm64` — **rc=0**, 01:14:33Z → 01:16:41Z |
| output | `dist/workflows-20261017-w23g/apple-silicon.noindex/Integra.app` + `Integra-0.1.9-apple-silicon.dmg` (228 MB) |
| built from | the **committed** tree — B5's three dirty files were `git stash push`-ed for the build and `pop`-ed after |
| embedded engine | sha256 `a4d96c64…` == the freshly built engine; md5 `66907a23…` |
| bundle `src` vs committed HEAD `src` | 784 HEAD files, 785 bundle files, **0 diffs** (the one extra is `.DS_Store`) — B5 did **not** leak in |
| `codesign --verify --deep --strict` | rc=0 |
| `lipo -archs` / version | `arm64` / `0.1.9` |

### The install

| what | reading |
| --- | --- |
| displaced copy | `dist/workflows-20261017-w23g/previous.noindex/Integra.app` (a `mv` one back) |
| installed engine md5 | `66907a231e0f0d6ef3f6feed1eca4b30` — matches the fresh build |
| installed `codesign` | rc=0 |
| installed version | 0.1.9 |
| `goalsGrounding.js` present | yes (the UI half landed) |
| pointer smoke | `node scripts/smoke-editor-pointer.js --app ~/Applications/Integra.app/Contents/MacOS/Integra` — **rc=0**, 854 line positions / 35 coordinate clicks, 01:17:49Z → 01:22:55Z |

B5 restored byte-for-byte after the build: md5 `1fa578fa085a208babdf43e18983d767`,
`c493f162d3a541cea10a2276ed7b7f21`, `f59db4529ac5772df56d8510ef4a27ec`; `cmp -s` against
`/tmp/wf-b5-backup/` OK for all three. Integra was **not running** when the swap was made.

## What this does not show

- **The report on screen.** No UI was driven; the app was installed and smoke-checked, but neither route
  (a plain plan and a drafted plan) has been exercised against the installed app to see the notice render.
  That is **W2.3h**.
- **`strings <binary>` is not an op-presence test here.** `strings … | grep -c goals.source_check` reads
  **0** on the PyInstaller binary (it archives bytecode), so a scan of the built binary cannot prove the op
  is there — the proof is calling it, as above. The same scan on `dist/runtime-20261016-w23-final` also read
  0, which is *not* evidence that build lacked the op; that build's real disqualifier was its **build time**
  (20:10:58Z), which predates `cbd57c6` (00:41:18Z).
- **`hello` does not name the op.** It advertises the coarse `goals` capability (plus `plan_revision`,
  `plan_checkpoints`); there is no per-op entry. "The engine's own `hello` advertising the op" is an
  imprecise phrasing of the row — the honest reading is "`hello` advertises the `goals` capability, and the
  op answers when called".
- **A live model.** The judge is the bundled NLI model (real), but no provider was called: the plan and
  sources are synthetic and `spend=$0`. Whether a *model-generated* plan's goals are grounded is W2.3d's
  claim, measured there with an injected judge.
- **A distributable artifact.** The signature is the ad-hoc/local one (`-`); there is no Developer ID on
  this Mac, so this build opens nowhere but here (blocker **B3**).

## Gates

This tick changed **no source file** in either repo — the landed artifacts are build products (`dist/` is
gitignored) plus the write-back. The relevant review is the re-review of `cbd57c6..0334857` (L0's pattern),
which is blocked until Codex's window reopens at **03:56Z**; the attempt made here returned `verdict=unknown`
(blocker **B1**), so this tick's write-back is **UNGATED**.
