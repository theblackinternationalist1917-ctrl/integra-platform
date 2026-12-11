# Packaged planning recovery and branch edits

Measured 2026-10-16, interactive Codex; writer lease acquired 23:20:53Z. This continues DeepSeek's
GUI `f8d996a`, which correctly fixed the vault-switch race found during its review. No production
GUI or engine behavior changed in this item. Unrelated local-model and web-reader files were preserved.

## Installed identity

- Engine source `d712712`, rebuilt with `ops/package_runtime.py --output dist/runtime-20261016-w22`,
  exit 0. Executable is universal2 (`x86_64 arm64`), SHA256
  `bf633ca0422c441afca1e1ad3b38b888d69c2157fa9f3daab7fdfabaf8db8575`, MD5
  `5c8f9eb9c4ed64897965b00684e59cc5`. Builder's bundled-model check passes.
- Packaged a clean `git archive f8d996a` GUI snapshot, excluding the unrelated dirty local-model files.
  Local ad-hoc signature only; package exit 0. Built and installed app signature verification exit 0;
  DMG checksum verification exit 0. Installed `src` matches the archive byte-for-byte.
- Installed at `/Users/anonymous/Applications/Integra.app`; the displaced copy is retained at
  `dist/workflows-20261016-w22/previous-installed.noindex/Integra.app`. Installed engine hash matches.
- A first architecture command mistakenly targeted the runtime's directory; rerunning against its
  executable produced the architectures above. No architecture claim is based on that failed command.

## What passed

`node bench/gui_planning_checkpoint.js /Users/anonymous/Applications/Integra.app
bench/results/gui-checkpoint-packaged-20261016` exited 0 at **23:26:25.612Z**. The fixture uses a
temporary vault/profile and a localhost provider, six logical model requests, no paid inference.

1. Start a checkpointed plan through the wizard. Finish one branch; hold the second in flight.
2. SIGKILL the real bundled engine, then restart the entire app/profile. Resume through the wizard.
   Only the unfinished branch runs again; completed goal IDs survive. Missing requested weekly
   milestones are displayed. Open the plan and reopen the saved draft: exactly one plan persists.
3. Click the actual branch expansion menu. While its response is held, save an unrelated branch
   title and two node positions. Release the response: those edits survive, as do the retained goal's
   personal note and completed status.
4. Click the repair menu and submit its dialog. Capture the provider request: the repair system
   instruction, Packing branch, existing goal ID and exact submitted problem are present. Assert the
   requested repair appears and unrelated edits/positions/personal fields remain intact.

The source-app version also exits 0 with the stronger request assertion. The probe previously assumed
the engine was a direct child of its launcher; source Electron adds a process layer. It now traverses
only the launched app's descendants and requires exactly one engine before killing it.

Artifacts: `bench/results/packaged-planning-20261016-w22b/` contains the measured result, full synthetic
provider requests, app log, screenshot, identity and gate logs. The screenshot intentionally has nodes
outside the viewport after the position-preservation test; stored positions are asserted directly.

## Gates and limits

- Full engine `.venv/bin/python -m pytest -q`: exit 0, 1071 collected / 3 skipped. GUI source is
  unchanged from DeepSeek's checked `f8d996a` (897 tests, check and smoke passed in its record).
- Installed editor pointer smoke: exit 0, **854 line positions / 35 coordinate clicks**.
- Review `ops/reviews/review-20261016T232456Z.md`: MINOR, no blockers. Its request-routing assertion
  finding was fixed before the final installed/source passes. Its own suite could not create a
  keychain in the reviewer sandbox; the operator's full suite above passed.
- Falsification: temporarily replace the engine repair problem with an unrelated request. Source-app
  probe exits 1 at `submitted repair problem reaches the provider`. Restore from captured bytes;
  restored SHA256 `039812b729b9e9ddfb7512fc0ffe835e1427f961b5ab3df13d261f7e368e7284`.
  No production source diff remains. This mutation advances mtime; installed source identity rests
  on the restored bytes, not a post-mutation freshness timestamp.
- This proves recovery and host integration, not model quality. W2.3 retains the representative
  staged/whole-plan comparison and entry-point audit from handoff §5. No claim that a live model chose
  this checkpoint path. No native Windows/Linux execution claim. Spend=$0 live inference.
