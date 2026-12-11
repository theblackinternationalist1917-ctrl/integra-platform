# Probe — the pipe-in-a-cell defect in the board (W2.5)

**Question.** Queue row W2.5 records that two rows of `ops/WORKFLOWS_STATE.md` carry a literal `|`
inside a cell and split into more cells than their table's header has. Does the defect exist as
described, is it pre-existing, does the fix hold, and are there siblings?

**Answer.** Yes, yes, yes, and no: F2 split into **6** cells and B7 into **5** where each table's header
has **4**; the **same check on `HEAD:ops/WORKFLOWS_STATE.md` reads identically** (2 mismatches), so no
committed row was altered by the tick that found it; both rows are now reworded so the board reads
**0 mismatches over 36 rows**; and the same check over `ops/WORKFLOWS_LOG.md`'s tables reads
**0 mismatches over 20 rows** — ~~over 9 rows~~ (see *A weak reading, corrected* below: the first
checker stopped at the log's blank lines and saw only 9 of 20 rows), so the class was confined to those
two rows.

## Method

Split each table row on **unescaped** pipes — `re.split(r"(?<!\\)\|", line)`, dropping the two outer
empties — and compare each row's cell count against its own table's header. The script is
`/tmp/wf-w23-cells.py` (throwaway; its body is this section's rule).

| file | before | after |
| --- | --- | --- |
| `ops/WORKFLOWS_STATE.md` (working tree) | F2 6 cells, B7 5 cells, header 4 — 2 mismatches / 36 rows | 0 mismatches / 36 rows |
| `ops/WORKFLOWS_STATE.md` (`HEAD`) | F2 6 cells, B7 5 cells, header 4 — 2 mismatches / 36 rows | unchanged at probe time (the fix was uncommitted) |
| `ops/WORKFLOWS_LOG.md` (working tree) | 0 mismatches / **20** rows (blank-line-tolerant checker); the first checker read only 9 | 0 mismatches / 20 rows |

## The two rows, and the rewording

- **F2** (line 125) — its evidence cell used `|` as a separator between two readings, so the literal
  was not the point. Reworded to `and`: `before "coverage: keepgoal ready = True"` and
  `"unknown deps reported: False"`; after `"ready = False"` and
  `"unknown_dependencies = {'keepgoal': ['missinggoal']}"`.
  (The original put one unescaped `|` in each of the two quotes, which is what split the row.)
- **B7** (line 154) — its cell named a shell pipeline: `a "ps … | grep" left "pending_approval"`
  became `a "ps" piped to "grep" left "pending_approval"`. Reworded rather than escaped: a backslash
  inside a code span is not a reliable escape across renderers (CommonMark does not process backslash
  escapes inside backticks), while the wording change is unambiguous everywhere.

## A second, smaller defect found while landing this

The W2.5 row itself cited the two rows as **"F2 (line 124) and B7 (line 153)"**. Measured with `sed`,
`awk 'NR==…'` and `grep -n` — all three agree — F2 is line **125** and B7 line **154**: the citation
was off by one, taken from `read_file`'s numbering, which reads one lower than `sed`/`awk`/`grep` on
this file. Corrected in the row in place, with the measurement named in this probe.

## A weak reading, corrected: blank lines in the log hid 11 of its rows

The first checker walked a table body only while the next line started with `|`. `ops/WORKFLOWS_LOG.md`
carries **11 blank lines** interspersed between rows from W2.2a onward (the file's own drift; `HEAD` has
them too), so the walk ended after **9** of its **20** rows. The reading "0 mismatches / 9 rows" was
therefore a **weak oracle**: it was green because it could not see eleven rows, and it would have read
the same on a log whose split row lay past that point — the very failure this probe exists to catch, one
level down. The checker now continues through blank lines; on the full population,
`ops/WORKFLOWS_LOG.md` is **20 rows / 0 mismatches** and `HEAD` is **19 rows / 0 mismatches**. The
conclusion survives — the pipe class was confined to F2 and B7 — but only this reading establishes it.

The blank-line fragmentation is a **rendering** defect of its own: a blank line ends a markdown table, so
the log renders as a pipe-laden paragraph past its 9th row. It is **queued as W2.6**, not fixed here
(rule 3: one item per tick).

## Falsification

The check is the assertion, and the pre-fix text is its negative control: the **same script** run on
`HEAD:ops/WORKFLOWS_STATE.md` reports the 2 mismatches, so the green reading after the edit is the
edit, not a checker that cannot fail. (A checker that always printed 0 would have printed 0 on HEAD.)

## Re-run

```
python3 /tmp/wf-w23-cells2.py ops/WORKFLOWS_STATE.md      # blank-line tolerant, 36 rows
git show HEAD:ops/WORKFLOWS_STATE.md > /tmp/wf-w23-head.md && python3 /tmp/wf-w23-cells2.py /tmp/wf-w23-head.md
python3 /tmp/wf-w23-cells2.py ops/WORKFLOWS_LOG.md        # 20 rows, 0 mismatches
```
`/tmp/wf-w23-cells.py` is the first (weak) checker — it stops at a blank line; the log reads it as
9 rows. Prefer `cells2.py`.

## What this does not show

- **No automated gate guards this board's table shape.** Nothing in `tests/` reads
  `ops/WORKFLOWS_STATE.md` (grep rc=1), so the defect was found only by tick W2.4's own manual shape
  check, and a future edit can reintroduce it silently. This probe is the reading, not a test.
- The fix is **documentation only** — it changes what a reader sees, not any program's behaviour, so
  it cannot be confirmed by the engine or app suites.
