# W3.2 — bounded adaptive research assignments

Isolated Codex increment-4 work. Shared checkout and the other session's renderer changes untouched.
Work resumed after an interruption: observed 11:20Z before it, 17:19:14Z on return. This is elapsed
wall time, not a timestamp correction. Old processes were absent; the stale local lease was replaced.
No paid inference: all model replies come from the benchmark's local fixture. Spend $0.

## Behavior and boundaries

A worker may return `gather` or `validate` with a `followup` containing only `question`, `rationale`,
`inputs` and `criteria.artifact`. Inputs must be a subset of that worker's assigned source paths.
The coordinator chooses the id and dependencies; the model cannot supply dependencies, skills,
capabilities or new source authority. This backend still has no tools or canonical note writes.

The new prerequisite inherits the parent's existing dependencies. It is inserted before the parent,
which now also depends on it. The parent's original question, completion criteria and completed
predecessors remain. The parent is retried with the prerequisite's actual persisted result as a
handoff. Reasons, uncertainties, scheduled ids and limit refusals are durable decisions.

Workflow definitions accept `max_adaptations` (default 3, range 0–5). The existing total limit of
20 assignments also applies. Exhausting either limit yields `needs_input`, preserving drafts and
uncertainties. This structural bound is separate from explicit spending limits. Every worker request,
including requests to reallocate and requests by inserted workers, counts against the same durable
budget. Worker context now contains the configured budget, known usage and remaining adaptations;
code remains the authority on dispatch and completion. Legacy schema-1 records use the default
adaptation allowance without migration.

This supports bounded insertion of evidence/validation prerequisites, plus the existing user steering
of unfinished questions. It is not an arbitrary graph-replacement API, parallel execution, skill
loading, write-capable workers, learned allocation, or evidence of improved live-model quality.

## Source verification

Full engine suite: exit 0, **1104 collected / 3 skipped**; all four count pins updated from 1097.
Work-order tests: 21 cases, including seven added cases covering actual adaptive handoff content,
unchanged original work, shared budget with restart, repeated follow-up bounds, cancellation before
publication, and source/skill/dependency authority rejection.

Guard falsifications were run with source restored byte-for-byte from copies:

| Mutation | Reading | Restored SHA256 |
| --- | --- | --- |
| Remove adaptation-count bound in `workorders_adapt.py` | bounded-followup test fails its state/count assertion | `ac98e61999bf19d5091755c61ae91bf02543f3ad2bd50b00b0d03e3379f2a1a1` |
| Bypass source-subset check in `workorders_state.py` | authority test fails: DID NOT RAISE ValueError | `830a5974c8fe7ef6f883db20599cc396ecac7636b494c111be25ccd77d7138e1` |
| Remove desired-state publication fence in `workorders.py` | cancellation test fails its zero-adaptations assertion | `d82bf100543c0d947238dcdd3a3c94bc2f5583277cf1da9f6741740f33479c43` |

The one review round returned **MINOR, no blocking** in 59s:
`ops/reviews/review-20261017T111828Z.md`. Its non-blocking finding was fixed in place: negative authority
and cancellation cases now first assert acceptance of a valid follow-up. Substituting HEAD's old
`check_result` (which rejects all adaptive decisions) now fails all four strengthened cases. Before
that fix those cases could pass for the wrong reason; the positive integration cases already failed
under wholesale adaptive rejection. Reviewer sandbox keychain setup failed; unrestricted tests above
passed. The reviewer also correctly identified the missing packaged proof of recovery *after* reallocation.

## Rebuilt native app proof

Built with `ops/package_runtime.py --arch native`, bundling the existing model assets into
`dist/workorders-adaptive/integra-engine`. Native executable SHA256:
`e7aac354561291c6e6bb32463fe3c69d052e6c6985e2ec6bae1b809ba4a1931d`.
APFS-cloned the disposable GUI `6d59248` snapshot into GUI
`dist/workorders-adaptive.noindex/Integra.app`, replaced only its bundled engine, signed locally and
verified using `codesign --verify --strict --deep`. Its engine hash matches the new native build.
No installed app, GUI source or distributable release changed.

Initial signing failed with an internal signing error while disk space was tight. To retry, compared
all 148 files in the old native output to the old disposable app's retained runtime: zero differences.
Removed only that duplicate and linked the old output path to the retained exact copy; no installer or
unique runtime was deleted. After the interruption the volume had 11 GiB free; signing then succeeded.
A causal claim about the earlier signing error is not established.

Re-run from the isolated engine checkout:

```sh
node bench/gui_workorders.js \
 '/Users/anonymous/.codex/worktrees/sequential-work-orders/Integra GUI' \
 "$PWD" bench/results/gui-workorders-adaptive-resume \
 '/Users/anonymous/.codex/worktrees/sequential-work-orders/Integra GUI/dist/workorders-adaptive.noindex/Integra.app' \
 --adaptive
```

The benchmark opens the existing expanded assistant to reach the controls, accommodating the UI
policy being handled in the other session. It makes no renderer changes. It holds the inserted
validation worker, asserts the adapted plan was persisted, kills the actual bundled engine PID,
fully restarts the app and resumes.

Measured result: **2026-10-17T17:23:11.374Z**, exit 0.
Before crash: `extract` completed; `followup_4` running; original `assess` and `draft` queued;
`adaptations=1`. After restart: same inserted id, `adaptations=1`, completed, six requests begun.
First workflow calls: `extract, assess, followup_4, followup_4, assess, draft`.
The completed extraction is byte-identical and ran once. Exactly the unfinished prerequisite repeated.
The second workflow stops at request cap 1, then completes at 5 after a user limit increase; adaptive
requests consumed that same budget. All three fixture notes remain unchanged and no notes are added.

**W3.2-A1 (P3, validation gap, fixed):** the earlier benchmark asserted only `cost_complete=false`
after a crash, but the unpriced fixture already has unknown dollars. The benchmark now asserts one
in-flight receipt and complete known tokens before the kill, incomplete token accounting after it,
and no remaining in-flight tokens after completion. This isolates the lost receipt rather than
attributing a pre-existing unknown-cost flag to the crash.

Artifacts: `bench/results/gui-workorders-adaptive-resume/result.json` and `workflows.png`.
The fixture chooses adaptive decisions by construction. This proves host/engine coordination and
recovery with a revised plan; it does not measure a live model choosing useful reallocations or the
quality of its synthesis. A substantial representative live workflow remains an independent proof.
