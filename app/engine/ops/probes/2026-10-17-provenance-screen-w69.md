# W6.9 — increment 6's app half of source-revision provenance, proven in a fresh package

Operator session (the user's tick instruction, 2026-10-17); not a Hermes cron tick.

## What was landed

**App `2e5da80` (GUI repo, not pitchable here):** the host's `material()` (`src/main/goals/ai.js`)
now keeps, for every `kind: 'note'` source, the vault-relative `path` and a `revision`
(`mtime:<mtimeMs>` from `vault.read`'s record) — the version the host read the note at — and pasted
/file text sources still ride untied (no revision is invented for them); the saved material JSON
persists both. The renderer's `groundingNotice` (`src/renderer/js/goalsGrounding.js`) no longer
swallows the engine's `_scope` sentences on a favourable status: when the report's `provenance` names
a source read in part, left out, empty, or carrying no revision, the card shows the engine's own note;
a quiet check of fully tied, wholly read sources still shows nothing (that restraint is pinned by its
own test). Four tests added in `test/goalsGrade.test.js` and `test/goalsGrounding.test.mjs`, each red
on its own assertion before the fix (measured: 3 red before, the "clean quiet stays quiet" restraint
green by construction).

Gates at `2e5da80`: app `npm run check` rc=0, `npm test` rc=0 **1902/1902** (1898 → 1902, four
tests added), `npm run smoke` rc=0. Engine unchanged.

## The installed-app proof (three runs + one regression)

- **Engine runtime rebuilt:** `dist/runtime-20261017-w69/integra-engine`, universal2, md5
  `e4e219c30306ac31e0d928027ccc3da8`, `codesign --verify --strict --deep` rc=0, `find src runtime.py
  THIRD_PARTY_NOTICES.md -newer <binary>` empty. Engine source is HEAD `ffbdb36` (carries W6.7's
  `ced0497`), which the previously installed engine (`3e5a6c55…`, W6.3) did not.
- **App packaged** from the committed tree at `2e5da80` (B5 gone: the GUI tree was clean before this
  lane's commit): bundle `src` == HEAD `src` (0 diffs), embedded engine md5 matches, `codesign` rc=0.
  Installed at `~/Applications/Integra.app` with the displaced copy kept at
  `dist/workflows-20261017-w69/previous.noindex/Integra.app`.
- **Drive extended:** `bench/gui_source_grounding_screen.js` gains `WF_CONTROL=untied` — every goal
  grounded, the vault note plus a file (`untied-source.txt`) fed to the picker's own hidden
  `input[type=file]` (CDP `DOM.setFileInputFiles`, so the app's own `readFile` path fills its text);
  the favourable report must carry a two-row provenance — note tied with its `path` and `revision`,
  file untied — and the card must render the engine's scope sentence, laid out.

## Reads

- **Run A (falsification, pre-W6.9 app as installed, old engine `3e5a6c55…`):** rc=1. The plan was
  saved (planCount 1, provider called once) and the direct report was `no_unsupported_found` with
  **no `provenance` field at all**, and the old wizard, seeing a favourable report and nothing
  missing, **opened the plan and rendered no card** — the old app says nothing about the bounded
  reading. (First kept red: the "Plan saved" card assert.)
- **Run D (old GUI + new engine `e4e219c3…` via `INTEGRA_ENGINE`):** rc=1. The report itself now
  carries `"2 of 2 sources carried no revision…(July Crisis, untied-source.txt)"` in `note` with both
  provenance rows untied (`path: ""`, `revision: ""` — the old host supplies neither), and the old
  card still swallows it. This isolates the display fix: the words exist in the report and the app
  does not put them on screen.
- **Run B (new install, `~/Applications/Integra.app` @ `2e5da80` + new engine):** **rc=0.** The
  report's provenance reads `July Crisis` → `path: "July Crisis.md"`,
  `revision: "mtime:1792277845553.6172"` (the version the host read it at) and `untied-source.txt` →
  no path, no revision; the card reads
  *"All 4 goals read were found consistent with the sources; this is not a claim that the plan is
  correct. 1 of 2 sources carried no revision, so their part of this reading is not tied to a version
  (untied-source.txt)."* as a laid-out paragraph (`.g-hint` 424×45 in a 490×200 card), with **0**
  renderer error/warning lines.
- **Run C (regression, standard routes on the new install):** rc=0 — plain and draft both
  `unresolved`, the grounds list names the actor-swap goal and not the grounded one, at
  W2.3h's geometry.

## Not established, named

- The `mtime` revision's meaning for notes a peer syncs: an mtime that later changes does not say
  *what* changed; the provenance ties a reading to a version, it does not compare versions (the
  engine never had a vault and does not check either — the untied/truncated sentences are the report's
  honest words, and stale-source invalidation is the increment's remaining piece).
- Nothing was signed beyond the build-in codesign and nothing notarized (B3 stands); the ARM
  intel/x64 package was not built (the lane's drives have used arm64).
- spend=$0 — the fixture provider answered both calls.
