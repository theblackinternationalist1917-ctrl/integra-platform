# W17 — the build log's split rows, and the gate that now reads it

**Question.** `ops/BUILD_LOG.md` is the timing record that predates this lane, and the cell-count gate
covered only `ops/WORKFLOWS_STATE.md` and `ops/WORKFLOWS_LOG.md`. Do the build log's rows actually
split, and what does repairing them cost?

**Answer.** Three of its **55** data rows carried unescaped `|` inside their summary cell and split
into **12**, **9** and **10** cells where the header has **7**. Escaping the ten content pipes repairs
the shape without changing the rendered text, and — because the escapes put `\|` into a log whose
readers split on the bare pipe — requires the three positional readers of that file to split on
*unescaped* pipes only.

## The reading

Measured with `scripts/table_shape.py` (the same implementation the suite reads).

| file | rows_checked | pipe_rows_outside_any_table | mismatches |
| --- | --- | --- | --- |
| `ops/BUILD_LOG.md` before (`3144f0d`) | 55 | 0 | **3** |
| `ops/BUILD_LOG.md` after (this tick) | 55 | 0 | **0** |
| negative control `3144f0d:ops/BUILD_LOG.md` | 55 | 0 | **3** |

The three offenders, and what was escaped in each (every escape is in the summary cell; cells 1–6 and
the stable cells `end`/`commit`/`tests`/`mins` are untouched):

| line | row | cells before | escaped pipes |
| --- | --- | --- | --- |
| 55 | `2026-09-18 08:54Z` `F-025, Q27` | 12 | 5 — a quoted four-cell table shape: id, sev, status, one line |
| 64 | `2026-09-18 12:53Z` `Q29/Q31/Q32` | 9 | 2 — a quoted `grep -c` pattern for the `OPEN` state cell |
| 68 | `2026-09-18 15:58Z` `task 4` | 10 | 3 — a quoted `DECISION_PLANE_BACKEND` value naming four backends |

Escaping preserves the rendered text (`\|` renders as `|`), so the summary prose still reads as
written and the F-013 append-only walk's recorded maps (identity = start cell + queue cell; stable
cells = end, commit, tests, mins) are unchanged — re-derived, not assumed: `_row_ids` and
`_stable_rows` return the same values before and after, over the working tree and every revision.

## The suite

Engine `pytest -q --ignore=tests/test_runtime_ui.py` **rc=0, 1146 collected** (57 files; the ignored
file is another session's untracked in-flight work — blocker B10). One regression was added, so the
four `tests/test_docs.py` suite-size pins moved **1145 → 1146** in the same commit.

## Falsifications

Each red on its own assertion; every file restored from a copy of the **fixed** bytes, `md5` compared.

| # | mutation | result |
| --- | --- | --- |
| A | un-escape one content pipe in `ops/BUILD_LOG.md` | `FAILED test_no_lane_artifact_row_has_a_different_cell_count_from_its_header` |
| B | `_build_log_row_key` back to `line.split("\|")` | `FAILED test_the_build_log_reader_splits_on_unescaped_pipes_before_an_identity_cell` |
| C | `_stable_rows` back to `line.split("\|")` | `FAILED test_the_build_log_reader_splits_on_unescaped_pipes_before_an_identity_cell` |

Restored hashes: `ops/BUILD_LOG.md` `9e51f1f33f5712349a31e9b83f5e2cbe`,
`tests/test_docs.py` `1407c1a24eff3a570f07ab2305bc1392`; the final re-run read `rc=0`.

## What this does not show

- **This is a story about shape, not about the prose.** It says the three rows now occupy seven cells;
  it says nothing about whether their summaries are true (that is each row's own commit's business).
- **The `\|` convention is now shared by both logs**, so a reader that splits either on the bare pipe
  will mis-slice. The three positional readers of the build log were widened here; the two shape
  checkers already split on unescaped pipes.
- **No GFM renderer was run.** That `\|` renders as `|` is the GFM spec's claim, not measured here.
  What *is* measured is that the cell count and the identity/stable readers agree on the repaired text.

## Re-run

```sh
.venv/bin/python -m pytest -q --ignore=tests/test_runtime_ui.py   # rc=0, 1146
.venv/bin/python scripts/table_shape.py ops/BUILD_LOG.md          # 0 mismatches / 55 rows
git show 3144f0d:ops/BUILD_LOG.md > /tmp/w17-head.md
.venv/bin/python scripts/table_shape.py /tmp/w17-head.md          # 3 mismatches (negative control)
```
