# Packaged evidence for increment 7's ledger host (W11.17) — 2026-10-24

**Question.** Increment 7's host wiring (`src/main/recurringLedger.js`, W7.7) asks the engine
`recurring.begin` before a scheduled task runs, settles it with `recurring.finish`, and dedupes a
retry inside one clock hour. Source tests cover the app module and the engine ops separately; what
did not exist is evidence from a **rebuilt, packaged app carrying the current engine** — the plan's
own requirement for an increment, which source tests cannot satisfy.

**Answer.** A bundle was packaged from HEAD's committed tree (`e38ba68`) with the universal2 engine
built at 11:04Z (`dist/runtime-20261024`, md5 `d07585d8547d86732e74d8a97b1b99b9`), its identity was
measured against the committed bytes, and the engine inside it answers the ledger's ops keylessly in
the shape the host calls them: `new → unchanged → new` over one slot, with `inspect` showing the
runs. The same probe against the 16 October engine fails, so the reading discriminates the build.

| reading | measured |
| --- | --- |
| bundle | `Integra GUI/dist/head-20261024/apple-silicon.noindex/Integra.app`, version 0.1.9, DMG `Integra-0.1.9-apple-silicon.dmg` (229 MB) |
| build time | 160 s wall for one architecture (arm64), from a `git worktree` at HEAD `e38ba68` |
| app source vs committed tree | `diff -rq` against the HEAD worktree's `src`: **0** lines |
| embedded engine | md5 `d07585d8547d86732e74d8a97b1b99b9`, identical to `dist/runtime-20261024`; `lipo -archs` = `x86_64 arm64` |
| signature | `codesign --verify --deep --strict` **rc=0** (local/ad-hoc identity, as every build on this Mac) |
| disk image | `hdiutil verify` — checksum **VALID** |
| ledger, packaged engine | `hello` protocol 2 and advertises `recurring`; `begin` → **new**, `finish` ok, `begin` same hour → **unchanged**, `begin` next hour → **new**, `inspect` shows **2** runs — **ASSERT PASS, rc=0** |
| ledger, 16 October engine (negative control) | **rc=1, ASSERT FAIL** — the op is not there (`Unknown or closed session`), so the probe reads the new build rather than a constant |
| packaged app launch | `--shot` on a fixture vault: `probe {... "editorMounted":true}`, **0** `renderer:error`/`warning` lines, 129 KB PNG |
| pointer accuracy on the packaged binary | `node scripts/smoke-editor-pointer.js --app …/Integra.app/Contents/MacOS/Integra` **rc=0**, 854 line positions and 35 coordinate clicks agree |
| owner's profile | `state.json` md5 `c5f121375fb0f3a0f7d8cb968341fb7b` before and after the launch — unchanged |

**The store is disposable.** The engine probe sets `INTEGRA_RECURRING_DIR` to a fresh temp directory,
so the ledger writes nowhere the owner reads, and no key or model call is involved.

**What this does not show.** Two links remain unproven, and both are named rather than implied:

1. **The app's own scheduled turn was not driven through one slot.** The probe calls the ops the host
   calls, in the host's own argument shape, against the packaged engine; it does not make the packaged
   app's scheduler fire a task and read the ledger file it wrote. That needs a task due inside the
   observation window and a keyless demo turn, which is the next slice.
2. **Nothing was installed.** The owner's `~/Applications/Integra.app` still carries the 19 October
   engine; replacing it is the owner's call, and their app was running (pid 12172) throughout.

**The gate's verdict, and the boundary this slice crossed.** `bash ops/codex_review.sh uncommitted`
read **NEEDS_WORK** (`ops/reviews/review-20261024T125401Z.md`, 331 s, `gpt-6.1-sol`). Its blocking
finding is a charter reading, not a runtime defect: `ops/REVIEW_CHARTER.md` line 60 says *"No lane
builds or publishes a signed/notarized artifact"*, and a macOS bundle cannot be assembled without a
signature — this one is ad-hoc (`Signature=adhoc`, `TeamIdentifier=not set`), which is the packager's
own "local test build" mode and cannot run on another Mac. The lane did not install, publish, merge or
release it, and the artifact is a gitignored build output. **The contradiction between that clause
and the plan's requirement that an increment carry packaged evidence is left to the owner** rather
than resolved by the lane; no operator exception was available to this run.

Its one non-blocking finding was real and is fixed rather than filed: the probe rejected only
`unchanged` at the next hour and accepted any non-empty `inspect`, so a next-hour refusal still read
`PASS` (the reviewer reproduced it with a supplied `ok:false`). The probe now requires the next hour's
own `ok` and a status in `new/retry/refresh`, and requires **two** inspected runs; re-measured after
the fix: packaged engine **rc=0, ASSERT PASS** (`new → unchanged → new`, 2 runs), 16 October engine
**rc=1, ASSERT FAIL**. The reviewer independently confirmed the bundle's provenance — **822** files
matching committed `e38ba68` with zero mismatches, the engine md5, `codesign --verify`, universal2 and
the DMG checksum — and read the same `new → unchanged → new` with 2 runs.

**Re-run.**

```sh
# package from the committed tree (a worktree, so no sibling's dirty file rides along)
git -C "/Users/anonymous/Documents/Integra GUI" worktree add /tmp/gh-head HEAD
ln -s "/Users/anonymous/Documents/Integra GUI/node_modules" /tmp/gh-head/node_modules
mkdir -p /tmp/gh-head/vendor && cp -R "/Users/anonymous/Documents/Integra GUI/vendor/ripgrep" /tmp/gh-head/vendor/
cd /tmp/gh-head && node scripts/package-app.js \
  "/Users/anonymous/Documents/Experimental Harness/dist/runtime-20261024/integra-engine/integra-engine" \
  "/Users/anonymous/Documents/Integra GUI/dist/head-20261024" --arch arm64
# the ledger probe (script kept out of the repo; the shape is the four asks below)
/Users/anonymous/.hermes/hermes-agent/venv/bin/python /tmp/wf-ledger-probe-20261024.py \
  "/Users/anonymous/Documents/Integra GUI/dist/head-20261024/apple-silicon.noindex/Integra.app/Contents/Resources/engine/integra-engine"
```

Two traps measured while packaging, worth the lines: the packager refuses an output path under
`/tmp` (`Packaged symlink escapes the app`) because `fs.realpathSync` resolves `/tmp` to
`/private/tmp` and the bundle prefix stops matching — build into a path outside `/tmp`; and a fresh
worktree has no `vendor/ripgrep`, so it stops at `ripgrep is missing` in under a second until that
directory is copied in.
