# Integra Platform — contributor instructions for agents

This repository is the modular Integra platform rebuild. The specification is the single
authority: **read `docs/INTEGRA_PLATFORM_SPEC.md` from first line to last before any work** —
189 lines, the whole file, every run. Work that is not traceable to a line of the spec does
not belong here.

`app/` is a full in-repo checkout of the existing Integra desktop (design reference and
shell); `src/` holds the headless platform slices (module registry, inference fleet).
Commit history is authored as `Codex <codex@users.noreply.github.com>`; keep that
convention, with short imperative messages ("Surface the Commons package catalog in the
desktop Hub").

## The loop every working session follows

1. **Read the full spec**, then survey state: `git log --oneline -15`, `git status --short`.
   If the tree is dirty with changes you did not make, stop and report instead of working.
2. **Pick the one next unit** the spec demands at the current stage (see the stage table in
   spec §7). Do not bundle several stages into one change. Current stage: Shell preview —
   Hub, module strip, and persistent right tools exist; remaining are full views
   demonstrated through their normal entry points and contextual left navigation, then the
   Connected preview items (Hub Writing/Bulletin need a publication data model that does
   not exist yet — build the data with the surface).
3. **Work in the house style**: a small self-contained unit (tens of lines, not hundreds),
   DOM built with `createElement`/`textContent` (never `innerHTML`), comments that explain
   WHY, an exported pure function wherever a unit test can pin behavior
   (patterns: `app/test/returnHome.test.mjs`, `app/test/activityPage.test.js`,
   `app/test/securityPolicy.test.js`), wired through `app/src/renderer/js/app.js`.
4. **Verify on the ladder, in order**:
   - `node scripts/check.js` in `app/` — must pass (no innerHTML; every `title="… — Combo"`
     must be bound in `js/keys.js`; every keys.js action wired or in STUBS).
   - Targeted `node --test app/test/<area>.test.js`.
   - Live CDP for UI behavior — recipe below.
5. **Audit against the spec**: list each spec sentence (section and row) the change
   satisfies with the verification result that proves it, and every gap honestly, naming
   the stage a deferred requirement belongs to. Never claim compliance without a cited line
   and a real, observed result.
6. **Commit the unit**, then report the audit.

## Environment facts — do not re-derive them

- The desktop app runs from `app/node_modules/electron/dist/electron.exe`. Launch it for CDP
  from `app/` like this (the mixed syntax is deliberate — all-space flags make this checkout
  exit silently before any window opens):

  ```
  ./node_modules/electron/dist/electron.exe . --vault <scratch>/vault --open=Welcome.md \
    --user-data-dir=<scratch>/profile --remote-debugging-port=<freeport> --use-mock-keychain
  ```

  Put a `Welcome.md` in the scratch vault first. Poll `http://127.0.0.1:<port>/json/list`
  for `index.html`, drive with `Runtime.evaluate` (awaitPromise, returnByValue), and collect
  `Runtime.consoleAPICalled` / `exceptionThrown` as the error signal. Wait ~700-900 ms after
  state changes — the app animates transitions.
- **CDP pitfall**: `Runtime.evaluate` returns `{result: {value}}` — unwrap
  (`.then(r => r.result.value)`) before asserting, or every boolean check passes vacuously.
- **localStorage does not survive restarts in this checkout.** Persistent shell memory goes
  through `api.prefs` (async get/set, backed by state.json) — and every new prefs key must be
  added to `UI_PREFS` in `app/src/main/securityPolicy.js` with a shape guard, or `prefs.set`
  rejects it (fire-and-forget writers swallow the error).
- `npm run smoke`'s geometry check ("the window never reported its geometry") fails
  PRE-EXISTING on the untouched tree; `app/test/vaultNav.test.js` fails 3/7 PRE-EXISTING on
  Windows (symlink EPERM). Prove anything else pre-exists with `git stash` before treating
  it as environmental.
- A `spawn integra-engine ENOENT` composer notice is the expected no-engine state, not a
  renderer error.
- Node 24+ required; the app needs `npm --prefix app ci` before `npm run app`.

## Workflow

Work on a branch off `main` and open a pull request; keep commits and PRs to one unit each.
Only this repository is ever modified — never the installed Integra app or any other
Integra checkout.
