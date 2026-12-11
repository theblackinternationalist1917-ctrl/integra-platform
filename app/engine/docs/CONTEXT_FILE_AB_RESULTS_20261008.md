# File-backed context: controlled live comparison, 8 October 2026

> Historical experiment: removed from the runtime on 8 October 2026 after evaluation.
> Results are preserved; experimental settings and benchmark commands below describe the tested revision.

The corrected implementation is active with Integra's configured DeepSeek Flash provider,
but this small comparison does **not** show a consistent efficiency improvement. Keep
`context_management = "automatic"` as the default; model-managed context remains experimental.
The previous summary-only implementation and unequal scheduling were inadequate to assess
file-based context editing. This revision fixes those confounds, without reproducing the
paper's unrestricted context surface or Suffix Cache Reuse.

## Activation and mechanics

The live gate required the provider to read a synthetic note and use `context_shell` to edit
its real working file. Recorded subsequent requests independently confirmed removal of the
original read group and filler while retaining the exact verification token. Original
observations remained archived. The corrected run's gate passed with four file edits and no
errors; the separate supplemental gate also passed. Gates are deliberately instructed and
excluded from task scores. Actual task runs made ten full-file edits across four long-task
sessions, demonstrating use beyond the forced diagnostic.

The complete source suite passed **986 tests, with 6 skipped**. The installed application has
not been rebuilt; these trials ran the edited source.

## Original scheduled comparison

Four tasks (lookup, long-note edit, three outlines, six outlines), two repeats, two modes:
16 trials. Identical corpus hashes, provider settings, 60,000-character budget, 40 steps,
4,096 output tokens per request, 300-second turn timeout, rules verification, semantic search
disabled. Both arms use a 70% fallback pressure threshold and two-request grace when space
permits. Mode order alternates. The automatic baseline therefore differs from the earlier
immediate-compaction implementation. The launcher passes the installed app's bundled ripgrep.
Source hashes and environment settings are in the accompanying manifest.

Automatic completed 8/8; experimental completed 7/8. The experimental failure was a provider
connection reset before any response (zero accounted tokens), rather than a context-editing
error. It remains in the original raw results and must not be silently treated as a cheap run.
There were no task tool errors in this corrected comparison.

## Matched sensitivity comparison

Exclude **both arms** of the single pair affected by the connection reset. The remaining
seven pairs all completed correctly:

| Mode | Passed | Seconds | Input tokens | Cached input | Uncached input | Output tokens | File edits | Fallbacks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| automatic | 7/7 | 68.5 | 244,364 | 183,936 | 60,428 | 9,603 | 0 | 5 |
| model | 7/7 | 90.5 | 223,800 | 143,232 | 80,568 | 14,666 | 6 | 2 |

Experimental mode used **8.4% fewer input tokens**, but **52.7% more output tokens** and
**32.2% more elapsed time**. It also used **33.3% more uncached input tokens**, so lower total
input does not establish lower cost. It made six file edits and reduced fallbacks from five
to two. It repeated six source reads, all in one three-outline trial, versus zero in automatic.

Variation matters: the first three-outline experimental run used 80,199 input tokens versus
42,577 automatic; the second used 32,246 versus 42,800. The healthy original six-outline pair
used 81,377 versus 129,006 input tokens with similar time, but more output tokens. Context
editing can help some trajectories while introducing editing and reconstruction overhead.

## Separate supplemental pair

A single fresh six-outline pair was run after the connection reset. Both arms were rerun,
without modifying the implementation or replacing the original records:

| Mode | Passed | Seconds | Input tokens | Cached input | Uncached input | Output tokens | File edits | Fallbacks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| automatic | 1/1 | 20.4 | 109,724 | 83,328 | 26,396 | 2,233 | 0 | 2 |
| model | 1/1 | 45.0 | 102,063 | 64,640 | 37,423 | 7,932 | 4 | 0 |

This pair again reduced input and fallbacks, but increased elapsed time and output. It is
supplemental evidence, not a substitute for the failed original run or statistical proof.

## Limits and artifacts

These disposable synthetic tasks check required reference IDs/paths in a written checklist
and existing lookup/edit outcomes. They do not independently establish exhaustive reading,
real plan attachment completeness, or robustness on the user's archive. Small samples,
provider variability, order and shared prefix caching prevent strong generalization. No
monetary estimate is inferred. These are character-based safeguards rather than exact token
budgets. Original instructions and external action receipts remain protected outside the
editable file.

Raw artifacts:

- [Original 16 trials](../bench/results/context-ab-file-rg-20261008.jsonl)
- [Original live activation](../bench/results/context-ab-file-rg-20261008.activation.json)
- [Source/environment manifest](../bench/results/context-ab-file-rg-20261008.manifest.json)
- [Supplemental pair](../bench/results/context-ab-file-rg-transport-repeat-20261008.jsonl)
- [Supplemental activation](../bench/results/context-ab-file-rg-transport-repeat-20261008.activation.json)

The earlier `context-ab-context-ab-file-20261008` partial comparison is explicitly excluded:
its launcher omitted ripgrep. The historical restricted-implementation comparison is documented
separately in [the earlier report](CONTEXT_AB_RESULTS_20261008.md).
