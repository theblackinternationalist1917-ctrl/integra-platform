# Claude continuation — 16 October 2026

> Later implementation and packaged verification: [increment 1–2 follow-up](TASK_RECOVERY_FOLLOWUP_2026-10-16.md). The verification below describes the earlier reporting-only continuation.

Claude's latest work was durable tasks, committed as runtime `633f5bd` and GUI `8c18eb9`.
Its outstanding step was the 27-run live crash/resume comparison labelled `20261016-c`.
That process was still active when Codex picked up the work; no second live run was started.
Claude's background session subsequently committed the completed batch and its write-up as
`c20d01a`. Codex independently analyzed the saved rows and added the scoring qualification below.

All 27 runs are present and usable (nine matched groups), with all four artifacts present,
correct index links, and no extra notes, lost notes or recorded false completion. Runs editing
a pre-crash note: current 6/9 (eight notes), tasks 1/9 (one note), identical tasks rerun 0/9.
Known spend: $0.201127, $0.112674 and $0.158812 respectively; all saved turn totals report complete
cost. These small samples and the variation between identical task arms do not establish a cost win.
All six before-write pending intents reconciled as not applied; all six after-write pending
intents reconciled as applied. The one task-arm rewrite changes the Nurses Strike revision;
its answer describes trimming to 240 words, while the interrupted European Heatwave write was
correctly reconciled. This is not evidence of replaying the same operation twice.

## Reproducible analysis

`bench/task_resume_report.py` analyzes saved results without provider calls:

```sh
.venv/bin/python bench/task_resume_report.py bench/results/task-resume-20261016-c.jsonl --repeats 3
```

It reports missing runs, rejects duplicate/unexpected run identities, and compares only
boundary/repeat groups usable in all three arms. Failed resumed turns are excluded explicitly;
the saved rows alone do not always identify whether a failure was transport-related.
Cancelled resumed turns remain unsuccessful outcomes. Unknown costs remain marked incomplete.

The original `redone` metric means that a note present before interruption was edited on
resume. It does **not** establish unnecessary repetition. Several saved answers describe
trimming such notes to the requested word limit. The saved rows do not retain the complete
before/after text, so those claims cannot be independently checked retrospectively.
Output presence and index links also do not establish semantic accuracy or word-count compliance.

## Verification

- Existing runtime suite: 1,022 passed, 6 skipped.
- Dedicated runtime recovery tests: 18 passed (also part of that suite).
- New offline reporter tests: 6 passed.
- GUI `node --test test/tasks.test.js`: 6 passed.
- No runtime behavior or GUI source changed in this continuation.
- No packaged engine rebuild or packaged-app crash test was performed.

## Next work

Before using this benchmark to claim less wasted work, retain bounded pre-crash and final
artifact evidence (or explicit word counts and revision comparisons) and distinguish repairs
from repeated identical effects. Compare quality alongside rewrites and cost.

The earlier lost-state benchmark still records failures when instructions and edit history
fall outside the conversation window. Durable task receipts do not by themselves solve that
separate retention problem. The larger agentic-workflows handoff remains a roadmap, not a
statement that its later increments are implemented.

Pre-existing web-reader files, the agentic-workflows handoff, and unrelated GUI local-model
changes were left intact.
