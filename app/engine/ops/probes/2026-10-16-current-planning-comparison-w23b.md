# W2.3b: fresh local comparison and installed planning proof

Interactive Codex, 16 October locally / 17 October UTC. Runtime fixes are `6eae9a3`; GUI source remains
`f8d996a`. No paid inference. All app data is synthetic, in disposable vaults/profiles.

## Fresh three-subject comparison

`bench/planning_local_compare.py` used the already downloaded Qwen3.5-2B-Q4_K_M model through one
llama-server, sequential requests, identical paired inputs, and alternating which algorithm ran first.
Measured **00:12:18.266–00:18:19.997Z**, all six observations finalized, exit 0. The artifact includes
every input/output, progress, errors, current runtime source hashes, and resource readings:
`bench/results/planning-local-current-20261016-w23b.json` and adjacent server log.

| Subject | Whole: goals / source labels | Staged: goals / source labels |
| --- | --- | --- |
| Enzymes | 8 / 8 | 22 / 4 |
| First World War | 14 / 14 | 19 / 4 |
| Markets | 8 / 8 | 27 / 5 |

All six plans passed the current normalized structural checks. All have completion descriptions and
no exact duplicate titles. More goals do not establish better coverage. Staged outputs mostly omitted
source labels from ordinary goals; their automatic problem-set goals supplied the labels counted here.

Manual semantic assessment found a concrete failure **in both algorithms**. The supplied history
fixture says Russia mobilised to support Serbia. The whole-plan goal's detail says “Serbia's
mobilization”; the staged goal says “Austria-Hungary's mobilization of Serbia”. Both disagree with the
provided source. The structural checks and phrase-presence proxy passed these outputs. Conversely,
the missing “Sarajevo” phrase in the whole-plan diagnostic does not mean the assassination was omitted:
that event is described without the city. Phrase presence is a diagnostic, not semantic validation.
This source-contradiction gap is **W2.3d**, not silently considered solved.

One pair per subject cannot estimate reliability or establish a general quality winner. The server
context was 16384 tokens; staged requests retained their real 4096-token fit window and smaller output
budgets, while whole plans retained their 8192-token allowance. Recorded durations are descriptive,
not a controlled speed comparison (app packaging/probes also ran). Whole-plan remains available;
these observations do not justify making staged generation a universal default.

The existing memory guard stayed below its 2.5 GiB cap: peak **2,506,227,712 bytes (2.33 GiB)**,
lowest free memory **18%**, guard not tripped. The 480-second run limit was not reached. One model was
loaded and reaped after measurement. Verified all paired inputs equal and every recorded runtime
source hash still matches. No inference request was hidden or rerun to replace a failure.

## Installed app and engine

Rebuilt from the final source, packaged clean GUI `f8d996a`, installed at
`/Users/anonymous/Applications/Integra.app`. Prior copy retained at
`dist/workflows-20261016-w23-final/previous-installed.noindex/Integra.app`.
Engine SHA256 `fe02348290f76250be34371938f46f77c60b941f24afb71bce7bbebbce24f5f9`, universal2.
Build/package, built/installed signatures, DMG checksum and installed-source identity all exit 0;
no runtime source file is newer than the binary. Local ad-hoc signing, no distributable release.

- New `bench/gui_assistant_planning.js`: installed GUI and actual bundled engine, with an engine
  wrapper that only injects a synthetic Apple helper. The assistant provider is a localhost fixture.
  Source note material reaches the helper; one outline and three branch requests run; exactly one
  checked plan saves; two assistant calls and **zero whole-plan calls**; done status completed.
  Final pass **00:18:19.305Z**, exit 0. This proves routing/persistence, not Apple model quality.
  Against the previous installed engine the same probe exits 1 at “assistant persisted the generated
  plan”; that engine bypasses the selected helper and tries the deliberately refused whole-plan route.
- Existing checkpoint/branch app probe rerun against the new bundled engine: exit 0 at
  **00:15:07.834Z**. SIGKILL and full app restart preserve completed IDs and resume only the unfinished
  branch; missing milestones show; saved output is not duplicated. Both branch menu actions preserve
  unrelated concurrent edits, placement and personal fields; the repair request is checked.
- `bench/results/packaged-assistant-planning-20261016-w23c/` records both app journeys, identity, logs,
  screenshot and regression/falsification logs. GUI source did not change, so prior 897-test GUI and
  pointer-smoke checks remain applicable; no native Windows/Linux execution claim.

## Gate and benchmark cleanup repair

Review `ops/reviews/review-20261017T001558Z.md` found that a startup exception in `Watch(server)` could
orphan the new benchmark's model process/log. Fixed by placing process/monitor/timer acquisition
inside cleanup protection, with optional-resource cleanup and explicit deadline reporting. Two new
regressions inject process-spawn and monitor-start failures, asserting kill/reap/close as applicable.
Removing cleanup makes them fail; restored runner SHA256
`a5bb8d0e1fe7f774654dbfb99bbb4c7156e9d414115347214214a13b57f1e2bf`.
The fresh measurement above had already initialized normally; cleanup repair changes no measured
algorithm, model/input or runtime hash, so its observations were preserved. No second review round.

Final full engine suite exits 0: **1083 collected / 3 skipped**. All four count pins updated. The
reviewer's own suite hit the known sandbox keychain restriction; its artifact-completeness comment
was made while the measurement was running. The finalized six-row record and semantic assessment
above settle that evidence gap. The source-contradiction behavior remains open, so increment 3 is
still in progress. Agent assignment production/acceptance remains increment 4. B5/B6 untouched.
Spend=$0 external inference.
