# Increment 3 sign-off on the current installed build (2026-10-19 / 2026-10-20Z)

Increment 3 (staged planning) had every requirement proven in earlier ticks, but its packaged proofs
predated later commits, and W2.11 named two things as not done: the installed-app pointer smoke and a
visual reading of the screenshots. This probe re-runs the increment's acceptance set on the build that
is installed now, and does both.

## The build under test

- `~/Applications/Integra.app` 0.1.9, installed 2026-10-19 20:08 local. Its `Contents/Resources/app/src`
  equals the committed GUI tree at `bb297d7` file for file (**815 files, 0 diffs**, `cmp`).
- Embedded engine md5 `c3831e5f33ed3a357e63605550ff240f` = `dist/runtime-20261019/integra-engine`;
  `find src runtime.py -newer` that binary lists **no** files, so the engine is current with source.
- Nothing was rebuilt or reinstalled for this probe.

## Bench drift fixed first

`bench/gui_planning_checkpoint.js` timed out before any planning code ran: it waited for
`.assistant-tasks-toggle`, which GUI `e11a552` (2026-10-17 09:17, after W2.11) removed. The bench used it
only as a boot signal. Changes, all in the harness bench files:

- readiness now waits for `.cm-content`, as `bench/gui_cdp.js` does;
- Shift+G is pressed only when Goals is hidden (a blind press can toggle it closed), in this bench and
  in `bench/gui_source_grounding_screen.js`;
- the checkpoint bench now passes `--use-mock-keychain`, as the grounding bench already did, so it never
  touches the login keychain.

## Results (installed app, localhost fixture providers, spend $0)

| Run | Reading | rc |
| --- | --- | --- |
| `gui_planning_checkpoint.js` (before the keychain flag) | engine SIGKILLed mid-branch, app restarted, only the unfinished branch re-ran, IDs kept, `duplicatePlanCount 0`, missing weekly milestones shown, expand/repair kept the unrelated title, positions and completion, repair request carries the submitted problem | 0 |
| same, with `--use-mock-keychain` | same | 0 |
| `gui_source_grounding_screen.js` positive | plain and draft routes both render the card naming "Explain the Austro-Hungarian response" with the source's reason; statuses `unresolved` / `unresolved` | 0 |
| `WF_CONTROL=nomaterial` | `material: []`, no report — red as intended | 1 |
| `WF_CONTROL=grounded` | `no_unsupported_found`, no flagged goal — red as intended | 1 |
| GUI `scripts/smoke-editor-pointer.js --app <installed>` | 854 line positions / 35 coordinate clicks | 0 |
| engine `pytest -q` | 1189 collected | 0 |

Screenshots read by eye: `bench/results/gui-checkpoint-packaged-20261019-signoff/resumed-plan.png`
("Branch rewritten" toast; Packing 1/2 with the repaired "Label each box"; Transport goals intact) and
`bench/results/source-grounding-20261019-signoff/positive/{plain,draft}.png` ("Plan saved" card: 1 of 4
goals not grounded, phrased as a question, with the source's reason).

## The failing-check render

Not re-driven: the engine build W2.11 used to make `goals.source_check` fail for real
(`dist/runtime-20261016-w23-final`) no longer exists. Since W2.11/W2.12 the only grounding-renderer
change is `2e5da80` (W6.9), which touches the favourable `no_unsupported_found` branch of
`groundingNotice`; the `unchecked` branch and the wizard's `uncheckedReport` path are unchanged, so
W2.11/W2.12's proof covers the current code. Stated rather than implied.

## Verdict

Increment 3's requirements — reusable outline/branch/coverage/repair checkpoints, stable IDs and
revision-aware partial updates, dependency eligibility/cycles, unrelated edits and placement preserved,
missing milestones and interrupted resume, plus source-grounded plan checking — hold on the current
installed build. Live model quality is outside this increment (W2.3b found no quality winner); the
source check is what flags unsupported details.
