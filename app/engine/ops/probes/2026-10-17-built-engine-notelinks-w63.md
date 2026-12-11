# W6.3 — the rebuilt runtime carries `note_links`, the app is repackaged and installed, and the installed engine is called for links

**Date:** 2026-10-17 · **Tick:** W6.3 · **Repos:** `~/Documents/Experimental Harness` (the artifact and the
record) and `~/Documents/Integra GUI` (repackaged, committed tree only).
**Item:** queue row **W6.3** — *"Increment 6, first slice, packaged proof"*. **spend=$0** — no live model
call, no provider spend; the only shared instrument used is the review gate (the operator's ChatGPT window).

## The question

W6.1 put `note_links` in the engine source (`e4d3eb6`) and W6.2 made the GUI answer the `vault.links` op
(`1ef4b6f`). Neither was in an artifact: the only built engine installed on this machine came from
`dist/runtime-20261017-w210`, which **predates W6.1**. Two questions no unit test answers:

1. Does a **rebuilt** engine binary offer `note_links` to a host that declares `vault.links`?
2. Does it **answer** it — dispatch the model's tool call to the host's own op — and does the *installed*
   app carry that binary?

## Answer

**Yes to all three, and the pair proves the fix travelled rather than the fixture producing it.** A string
scan is not a test here (a PyInstaller binary archives the literal as bytecode, so `strings … | grep -c
note_links` reads 0 on a build that answers it), so every reading below is the engine being **called**.

## The rebuilt runtime

| what | reading |
| --- | --- |
| build | `.venv/bin/python ops/package_runtime.py --output dist/runtime-20261017-w63` — **rc=0** |
| arch | `lipo -archs` → `x86_64 arm64` (**universal2**, so `npm run package` accepts it) |
| binary md5 | `3e5a6c55e7976c885b68797793e4cef2` |
| binary sha256 | `99211e54490417360764f4104b49f22ce83a3e53fd3bd04ae46a7586b6512e6b` |
| source match | `find src runtime.py THIRD_PARTY_NOTICES.md -newer <binary>` → **0** files (so it carries `e4d3eb6`/`9351c00`) |
| models bundled | `models/nli/{weights.npz,spm.model}`, `models/arctic-xs/{weights.npz,vocab.txt}` |
| `codesign --verify --strict --deep` | rc=0 |
| `hello` | `ok=true`, protocol 2; `capabilities` is the coarse list (`goals`, `plan_revision`, `plan_checkpoints`, …) with **no per-op entry** for `note_links` |

## The drive — keyless, and the engine is called rather than scanned

Script `/tmp/wf-w63-probe.py <engine> <vault> [--no-links]`: it spawns the engine over the v2 JSONL
contract (`hello` → `session.open` with a declared capability set → `turn`), answers the engine's host
callbacks against a fixture vault (`/tmp/wf-w63-vault`), and points the engine's provider at a **local
OpenAI-compatible fixture** on `127.0.0.1` that refuses streaming and returns one `note_links` tool call
followed by a final text. It records the `tools` array each provider request carried (the *offered* half)
and the host calls the engine made (the *answered* half). Raw readings: `/tmp/wf-w63-readings.txt`.

```
# re-run (keyless, free)
cd ~/Documents/Experimental\ Harness
.venv/bin/python /tmp/wf-w63-probe.py "$PWD/dist/runtime-20261017-w63/integra-engine/integra-engine" /tmp/wf-w63-vault
.venv/bin/python /tmp/wf-w63-probe.py "$PWD/dist/runtime-20261017-w63/integra-engine/integra-engine" /tmp/wf-w63-vault --no-links
.venv/bin/python /tmp/wf-w63-probe.py "$HOME/Applications/Integra.app/Contents/Resources/engine/integra-engine" /tmp/wf-w63-vault
```

| run | engine (md5) | host declares `vault.links` | tools offered | `note_links` offered | host calls the engine made | turn |
| --- | --- | --- | --- | --- | --- | --- |
| **A** | built `3e5a6c55…` | yes | **10** | **true** | **`vault.links`** | `completed` — **ASSERT PASS** |
| **B** | built `3e5a6c55…` | no | 9 | **false** | `Tool is unavailable in this session: note_links` | `completed`, no link call — **ASSERT PASS** (the capability gate reading) |
| **C** | previously installed `e94ef4ad…` (pre-W6.1) | yes | 7 | **false** | `Tool is unavailable in this session: note_links` | `completed`, no link call — **ASSERT FAIL** when told to expect links (the falsification) |
| **D** | **installed, driven in place** `3e5a6c55…` | yes | **10** | **true** | `vault.search`, **`vault.links`** | `completed`, answer *"Linked from the index."* — **ASSERT PASS** |
| **E** | the displaced app's engine `e94ef4ad…` | yes | 7 | **false** | no link call | `completed` |

**B** is the capability gate inside one binary; **C**/**E** are the falsification that matters — a
pre-W6.1 engine given the same declaring host neither lists nor calls `note_links`, so A's and D's tool is
W6.1's change. D is the packaged reading: the same binary the installed app now carries.

## The app: package, install, verify

| what | reading |
| --- | --- |
| disk before the build | `df -h /System/Volumes/Data` → **2.4 Gi** available at 08:50Z, against the measured ~1.7 G arm64 peak |
| B5 parked | `git stash push -u --` the three B5 paths; `git status --porcelain` **empty** during the build |
| package | `npm run package -- ".../dist/runtime-20261017-w63/integra-engine" ".../dist/workflows-20261017-w63" --arch arm64` — **rc=0**, 08:59:25Z → 09:01:50Z (**145 s**) |
| output | `dist/workflows-20261017-w63/apple-silicon.noindex/Integra.app` + `Integra-0.1.9-apple-silicon.dmg` (228 MB) |
| embedded engine | md5 `3e5a6c55e7976c885b68797793e4cef2` **==** the W6.3 build |
| bundle `src` vs committed HEAD | 785 HEAD files compared, **0 diffs**; the bundle carries 786 (the extra is `.DS_Store`) — B5 did not leak in |
| bundle `codesign --verify --deep --strict` / `lipo` / version | rc=0 / `arm64` / `0.1.9` |
| B5 restored | `git stash pop`; `cmp` **ok 3/3** against `/tmp/wf-b5-backup/` |
| Integra running before the swap | **no** |
| displaced copy | `dist/workflows-20261017-w63/previous.noindex/Integra.app`, its engine md5 `e94ef4ad5051fcea0efaa40156494818` (the pre-W6.1 build) — one `mv` back |
| installed engine md5 | `3e5a6c55e7976c885b68797793e4cef2` — matches the fresh build |
| installed `codesign` / version | rc=0 / `0.1.9` |
| `vault.links` declared in the installed `engineIpc.js` | `grep -c "vault.links"` → **1** (W6.2's capability line shipped) |

**One reading that failed first and is named rather than dropped:** the first drive against the freshly
installed engine returned `session_opened: false` with no provider request — a first-launch warm-up of the
just-`ditto`'d bundle against the probe's fixed 2 s wait, not a defect. The identical command re-run
immediately read D above (`session_opened: true`, 3 provider requests, `vault.links` called).

## What this does not show

- **A chat turn in the UI.** No CDP drive was run and the demo provider never asks for links, so what the
  *person* reads when the assistant follows a connection is unmeasured; the packaged reading here is the
  installed app's own engine driven as a host. That remainder is queue row **W6.6**.
- **A model choosing the call.** The provider is a local fixture that returns `note_links` by
  construction; whether a real model would ask for links is unmeasured.
- **The reference host's answers.** The probe answers `vault.links` with a two-edge fixture payload, so it
  proves the engine dispatches and consumes the op; the reference implementation's own answers are W6.1's
  readings.
- **The pointer smoke.** Not re-run — no app source file changed at all this tick (the diff is zero in
  `src/`), so the editor's click geometry could not have moved; named rather than implied.
- **A distributable artifact.** Local/ad-hoc signature only (no Developer ID on this Mac, B3), and
  `dist/` is gitignored.
