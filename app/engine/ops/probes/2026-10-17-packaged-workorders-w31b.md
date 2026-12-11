# W3.1b: increment 4's disposable packaged-app proof

Operator continuation in the isolated `codex/sequential-work-orders` engine and GUI worktrees.
Shared checkout inspected, never edited: DeepSeek had progressed through W6.5 by 10:48Z.
No integration into main, installed-app replacement, paid inference or real vault access. Spend $0.

## Build and identity

Rebuilt the engine from this branch with the actual packaging entry point:

```sh
.venv/bin/python ops/package_runtime.py --arch native \
  --models '/Users/anonymous/Documents/Experimental Harness/dist/runtime-20261016-w23-final/integra-engine/models' \
  --output dist/workorders-proof
```

Exit 0; the packager checked bundled verifier/search models and signatures. This is an arm64
local test engine, not a universal release. Engine executable SHA256:
`7a1acadcbb53536990c16517f72e44f80c4f6e052fb60bbe4b5327e5141c7d27`.

To keep disk usage bounded, APFS-cloned the existing app shell at
`/Users/anonymous/Documents/Integra GUI/dist/workflows-20261017-w63/apple-silicon.noindex/Integra.app`
with `cp -cR` into the isolated GUI's `dist/workorders-proof.noindex/Integra.app`.
Replaced its whole `Contents/Resources/app/{src,assets,package.json}` with copies from this GUI
worktree, and its whole `Contents/Resources/engine` with `dist/workorders-proof/integra-engine`.
Re-signed locally using `codesign --force --deep --sign -`; exit 0. `verifyLinks(app, app)`
from the GUI's `scripts/package-common.js` passed before signing. This retains the packaged shell's
runtime dependencies; it is not a run of `scripts/package-app.js`, a DMG, or a distributable release.
The copied engine's SHA256 matches the rebuilt executable. GUI source copies were compared bytewise.

## Re-run

From the isolated engine worktree:

```sh
node bench/gui_workorders.js \
 '/Users/anonymous/.codex/worktrees/sequential-work-orders/Integra GUI' \
 "$PWD" bench/results/gui-workorders-packaged \
 '/Users/anonymous/.codex/worktrees/sequential-work-orders/Integra GUI/dist/workorders-proof.noindex/Integra.app'
```

Omit the last argument to repeat against source Electron and the source engine shim.
Packaged mode removes `INTEGRA_ENGINE` from the child environment. The killed PID must be a
launched-app descendant whose command identifies `Contents/Resources/engine/integra-engine`.
Synthetic notes, temporary profile, local HTTP fixture provider only. Both runs assert:

- Controls rendered inside the viewport before opening the panel; return to assistant from Up next.
- First source extraction completed, second assignment held; kill engine, fully restart app.
- Resume unfinished work while preserving the completed extraction byte-for-byte.
- Calls are `extract, assess, assess, draft`; request count 4, unknown crash cost retained.
- Inspect the private draft and preserve the November/December contradiction.
- A second workflow stops at request limit 1; raising it to 3 allows completion at 3 requests.
- All three vault files unchanged, with no new canonical notes.

JSON and screenshot artifacts live under `bench/results/gui-workorders-{visible,packaged}/`.
These check orchestration against scripted model replies, not live synthesis quality or factual entailment.
The first backend remains read-only research with skill loading refused. General write workers are deferred.

## Defects this continuation found and corrected

1. The previous benchmark clicked hidden controls while Up next occupied the sidebar. It now opens
   the assistant and asserts visibility and viewport bounds. The new button overflowed a 233px-wide
   sidebar; the controls now wrap. Removing `flex-wrap: wrap; gap: 4px` makes the real source-app
   probe fail on `r.right<=innerWidth`; restored SHA256
   `2d0dcfcb11afb108b00bad5e9a9398b6c2ffb82fd3d41ae3e6054a2f65da50ca`.
2. A closing Inspect dialog still present in the DOM could intercept the next form submission.
   The benchmark now awaits its removal before creating another workflow. A later packaged repeat also caught a startup race: an engine reset could hide the panel immediately after it opened. The bench now awaits the public assistant warm operation before opening the panel. The intermediate packaged runs failed visibly; no product reset behavior was suppressed.
3. Electron's launcher wrapper could leave its app running after bench termination. The bench
   now launches a dedicated process group, uses bounded group termination, and handles SIGINT/SIGTERM
   through one shared cleanup promise. The review at `review-20261017T105033Z.md` identified the
   missing signal handlers in the initial cleanup patch. A subprocess check launches the bench,
   records its Electron child's group, sends SIGINT, and asserts `kill(-group, 0)` reports no group.
   It passed; removing the signal-handler block makes the same check fail with
   `interrupted bench left its disposable process group alive`. Mutated files restored from copies.

The benchmark uses DOM activation after visibility checks. Native pointer-position coverage is the
separate editor smoke (854 positions, 35 coordinate clicks), not a claim of native workflow-button clicks.

## Verification and limits

Engine full pytest exit 0: 1097 collected, 3 skipped. GUI check, 900 tests, renderer smoke and pointer
smoke exit 0. The reviewer's sandbox could not create the engine suite's macOS keychain; its failing
fixture is recorded as UNVERIFIED, with the unrestricted suite above providing the actual gate.
Original implementation commits remain UNGATED from the exhausted review window, as W3.1 records;
this continuation reviews its benchmark and CSS changes, not a retrospective review of the whole backend.

Final packaged measurement: **2026-10-17T10:56:20.289Z**, exit 0, against GUI `1453bc3`.
Source visible measurement: **2026-10-17T10:54:56.577Z**, exit 0. During a later source repeat,
another session edited `assistantWide.css`, `assistantTasks.js`, `assistantWorkflows.js`, and
`conversationRules.js` in this GUI worktree; the repeat failed its viewport guard. Those four
uncommitted files were preserved, excluded from this change, and were not copied into the packaged
app. Its `assistantWorkflows.js` matches committed HEAD (SHA256
`36ecfabeaa104a7cb7669bedc5c9a8ed9d068dfae6f34f3f2343126c70a8fd31`).
The final packaged result is about the committed snapshot, not those concurrent edits.

Follow-up review: benchmark **NEEDS_WORK** at `review-20261017T105033Z.md`, missing signal cleanup
fixed and falsified without a second round; CSS **READY** at `review-20261017T105143Z.md` (210s).
Reviewer GUI tests stalled; unrestricted final run completed 900/900, renderer and pointer smoke passed.
