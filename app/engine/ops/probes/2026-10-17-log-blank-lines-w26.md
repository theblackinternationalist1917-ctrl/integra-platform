# The lane log's table fragmentation, measured and repaired (W2.6)

**Tick:** W2.6, 2026-10-17 03:36Z–03:43Z, Hermes cron job `7495221d3dcf` (DeepSeek), lease token
`lane-1792208187-78327`.

**Question.** `ops/WORKFLOWS_LOG.md` was queued (row W2.6) as fragmenting into a broken table past
its 9th row. Does it, and does removing the blank lines that sit *between* rows repair it without
altering a single row?

**Answer.** Yes, and yes. Nine blank lines sat strictly between two `|` rows, so GFM ended the table
after row 9 and rendered the remaining 11 rows as a pipe-laden paragraph. Removing exactly those nine
leaves the non-blank content byte-identical and the file renders as one table of 20 rows.

## The measurement

Two readings, both taken against the worktree and against `git show HEAD:ops/WORKFLOWS_LOG.md`
(the negative control — the pre-fix text is the text that must fail):

| reading | before (HEAD **and** worktree) | after |
| --- | --- | --- |
| blank lines strictly between two `\|` rows | **9** (lines 21, 23, 25, 27, 29, 31, 33, 35, 38) | **0** |
| GFM tables / rows in each | **1 table of 9 rows** | **1 table of 20 rows** |
| `table_shape.py` (cell count per row vs its header) | 1 table, 20 rows, 0 mismatches, 0 outside | 1 table, 20 rows, 0 mismatches, 0 outside |
| `\|`-starting lines (header + separator + data rows) | 22 | 22 |
| non-blank lines | 29 | 29 (**identical**) |

So the cell-count checker reads the same `0` on both sides — **it is not the oracle for this defect**,
because it deliberately walks through blank lines. The oracle is the rendering reading (the number of
blank lines *between* rows), and that one reads 9 → 0. The pre-fix text is the negative control: the
same script reads 9 on `HEAD:ops/WORKFLOWS_LOG.md`, so the check can fail.

**A corrected number in the queue row.** W2.6's row says "11 blank lines sit between rows". Measured:
**9** blank lines sit *between rows*; the file carries **11** blank lines in total, the other two
(line 2, after the title, and line 9, between the prose and the table header) being structural and
deliberately kept. The row is corrected in place and this is logged in the corrections log.

## The repair

`/tmp/wf-w26-fixlog.py` (a script file, not a `python -c` one-liner — a cron tick with
`approvals.cron_mode: deny` is refused the latter) deletes a blank line only when the nearest
preceding *and* nearest following non-blank lines each start with `|`. It printed one `DROP` line per
removal, then asserted the non-blank line sequence unchanged before and after (`identical=True`,
29 → 29 lines), and the file went 40 → 32 lines. `git diff --stat` reads `9 deletions(-)` and every
deletion is an empty line. No row's text was touched, so the log's append-only rule (never rewrite or
reorder a row) is not breached.

`shasum -a 256 ops/WORKFLOWS_LOG.md` = `61b50d7c40c3498ae6ce33012e2b45a4c28611883b600f6bb123435bc8f054d8`
measured immediately after the repair, **before** this tick's own row was appended. With that row in it
(appended 03:43Z) the committed file reads **1 table / 21 rows** and 0 blank lines between rows, sha256
`a36395b02f2546e3360dddad1f81a33a65d6f5fce4d6f581d56181cbe24ff6cd`; `git diff --stat` for the whole
change is `1 insertion(+), 9 deletions(-)`.

## What this does not show

- **No automated gate was added.** The property `blank_between_rows == 0` is now true but is not
  asserted anywhere: nothing under `tests/` reads `ops/WORKFLOWS_LOG.md` (measured: `grep -rln
  'WORKFLOWS_LOG' tests/` is empty), and `scripts/table_shape.py` lives in the skill directory, not in
  the repo. A future edit can reintroduce the defect silently — the same hole W2.5's row named. Queued
  as a new row, **W2.7**.
- **`ops/WORKFLOWS_STATE.md` was not touched.** Measured with the same reading it is already clean
  (`blank_between_rows=0`, 3 tables of 23 / 6 / 8 rows), so the fragmentation was the log's alone.
- **The rendering is inferred from the GFM blank-line rule, not from a rendered screenshot** — no
  markdown renderer was invoked. The claim is "a blank line ends a GFM table", which is the rule the
  queue row was written from.
- **Engine suite `rc=0`, 1095 collected / 3 skipped** (`/tmp/wf-pytest.log`, 03:39Z, idle): a
  documents-only change, no test added or removed, so the four `tests/test_docs.py` suite-size pins are
  unmoved. The change touches no source path, so the app gates do not apply.
