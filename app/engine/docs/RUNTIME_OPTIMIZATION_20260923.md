# Runtime reliability and efficiency repair — September 23, 2026

The full runtime now completes all six original scratch-note tasks in two repeated
live runs (12/12). Before the repair it completed 4/12. These are small regression
cases, not a general coding benchmark or fresh holdout.

## Causes and changes

- Citation parsing treated a standalone source label as an unsupported factual
  claim. Exact known path/range labels are now checked as metadata. Unrecognized
  labels and other trailing prose still go through semantic verification.
- Answer retries gave generic feedback. They now identify the failed claim blocks
  or unknown IDs and list valid retained IDs, allowing a bounded repair.
- Invalid tool arguments escaped before recovery and terminated the turn. The
  model now receives the validation error and allowed argument names. Invalid
  calls never execute and consume the existing recovery budget without a Jev call.
- Initial context filtering ran the full routing battery, then routing ran it again.
  One initial request now supplies both decisions. Later filtering asks only the
  relevance and instruction-detection questions needed for the new excerpts.
- Identical excerpts were repeatedly judged within a turn. Keep/drop decisions
  are reused by evidence identity; changed excerpts and new turns are judged again.
- The reasoning prompt encouraged unnecessary tool reads and source commentary.
  It now identifies retained evidence as already retrieved and asks for concise,
  directly relevant answers. Existing-note edits still require a read.
- Provider cache usage was lost in runtime accounting. Cache input and reasoning
  output are now preserved as subsets of the original totals, including metadata
  traces. Unknown monetary cost remains unknown.
- The evaluator counted an incomplete answer containing "not" as a successful
  unknown-date response. Success now requires a completed turn.

Jev acceptance thresholds, edit review, explicit acceptance, permissions and stale
write checks were not relaxed.

## Live measurements

Both before and after use direct DeepSeek `deepseek-flash` (V4.1 Flash), Jev, the
same six task fixtures, scratch-only file operations, a six-turn limit and a
120-second turn timeout. Each row combines two passes. Edit proposals are accepted
by the evaluator only against its scratch note.

| Full runtime | Before | After |
| --- | ---: | ---: |
| Completed correctly | 4/12 | 12/12 |
| Median seconds | 10.6795 | 2.2590 |
| Total seconds | 110.277 | 29.805 |
| Reasoning calls | 44 | 21 |
| Reasoning input tokens | 57,630 | 20,754 |
| Cached input, included above | 47,862 | 15,104 |
| Reasoning output tokens | 14,400 | 2,041 |
| Jev input tokens | 96,233 | 31,863 |
| Estimated total USD | 0.024539 | 0.005573 |

Median time fell about 79%; estimated cost fell about 77%. Prices are estimates,
not invoices: DeepSeek peak rates of $0.30/M uncached input, $0.006/M cached input
and $1.20/M output, plus recorded Jev cost. See
[DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/).
Network timing, caching and model sampling vary. The original holdout cases have
now informed repairs and must be treated as regression cases.

The repaired baseline also completed 6/6 in the first final pass. It still omits
Jev interventions and is a diagnostic comparison, not the full product.

## Verification

- Runtime suite: 723 passed, one skipped (724 collected).
- Ten live semantic verification cases passed, including rejection of fabricated
  citations, contradicted or invented facts, hedged inventions and uncited facts.
- TUI client integration: four tests passed, exercising real-engine answers,
  staged proposals, acceptance, undo, and refusal of stale edits.
- GUI client/vault tests: eight passed; actual-engine synthetic answer smoke passed.
- Shared standalone engine and independent TUI/GUI development bundles were built
  for macOS. These are local test builds, not notarized distribution releases.
  Both clients also passed against their bundled engine. The first packaged TUI
  integration attempt exceeded the fixture's eight-second startup deadline;
  a subsequent direct startup took 0.79 seconds and all four integration tests
  passed on rerun. Cold-start latency needs observation on fresh installs.

Local build outputs (existing installed applications were not replaced):

- GUI: `/private/tmp/integra-optimized-build-20260923/Integra-optimized.app`
- TUI: `/private/tmp/integra-optimized-build-20260923/tui/integra/integra`
- Engine: `/private/tmp/integra-optimized-build-20260923/runtime/integra-engine/`

Live transcripts remain outside the repositories:

- `/tmp/integra-runtime-optimized-final-20260923/results.jsonl`
- `/tmp/integra-runtime-optimized-repeat-20260923/results.jsonl`
- `/tmp/integra-runtime-answer-checks-20260923.jsonl`

For repeatable future checks, use `eval/runtime/run.py` and
`eval/runtime/check_answers.py`. Credentials come from environment variables.
