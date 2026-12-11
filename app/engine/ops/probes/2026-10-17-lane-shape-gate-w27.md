# W2.7 — a shape gate for the lane's two artifacts

**Tick:** W2.7 · lease `lane-1792210663-84435` claimed 04:17:46Z · measured with `date -u` throughout.
**Question:** `ops/WORKFLOWS_STATE.md` and `ops/WORKFLOWS_LOG.md` are edited every tick, and two of the
last three ticks damaged them in a way the suite could not see — W2.5's split row (a literal `|` in a
cell) and W2.6's blank-line fragmentation. Nothing under `tests/` read either file. Can the shape be
made a gate rather than a habit?

**Answer: yes, and it now is.** Both readings exist as importable code in `scripts/`, three tests in
`tests/test_docs.py` assert them over both artifacts, and each reading was falsified against the real
file it guards — not a synthetic one — before the commit.

## The two readings, and why both are needed

| reading | implementation | sees | blind to |
| --- | --- | --- | --- |
| cell count per row, split on **unescaped** pipes | `scripts/table_shape.py` | a row a literal `\|` has split | a table a blank line has fragmented (walks *through* blanks by design, so it reads `0 mismatches` on the fragmented text **and** on the repaired one) |
| blank lines strictly between two rows | `scripts/table_render_shape.py` | a table GFM would end early | a split row that still has the right number of pipes |
| negative control (4 synthetic tables) | `test_the_lane_artifact_checkers_fail_on_the_defects_they_watch_for` | a checker that cannot fail | — |

The blindness is not theoretical; it reproduced in this tick. With a blank line inserted between two
rows of the log:

```
$ python3 scripts/table_render_shape.py ops/WORKFLOWS_LOG.md
ops/WORKFLOWS_LOG.md: pipe_rows=24 blank_between_rows=1 gfm_tables=1 rows_per_table=[0]   # rc=1
$ python3 scripts/table_shape.py ops/WORKFLOWS_LOG.md
ops/WORKFLOWS_LOG.md: tables=1 rows_checked=22 mismatches=0 pipe_rows_outside_any_table=0 # rc=0
```

Same text, two readings, one green and one red. That is why the row's remedy asked for both.

## The committed text, measured before the write-back

```
$ python3 scripts/table_shape.py ops/WORKFLOWS_STATE.md ops/WORKFLOWS_LOG.md
ops/WORKFLOWS_STATE.md: tables=3 rows_checked=42 mismatches=0 pipe_rows_outside_any_table=0
ops/WORKFLOWS_LOG.md: tables=1 rows_checked=22 mismatches=0 pipe_rows_outside_any_table=0
$ python3 scripts/table_render_shape.py ops/WORKFLOWS_STATE.md ops/WORKFLOWS_LOG.md
ops/WORKFLOWS_STATE.md: pipe_rows=48 blank_between_rows=0 gfm_tables=3 rows_per_table=[26, 8, 8]
ops/WORKFLOWS_LOG.md: pipe_rows=24 blank_between_rows=0 gfm_tables=1 rows_per_table=[22]
```

The same two commands, run from the harness skill's own copies of the scripts, print the same four
lines — the ported implementations agree with the ones the record was built on.

## Falsification — twice, against the real artifacts

Each mutation was applied to the live file after copying it aside (`cp`, never `git checkout --`), the
single test was run, and the file was restored from the copy and proved with `cmp` + md5.

| mutation | checker reading | test | restored |
| --- | --- | --- | --- |
| `W1.1` queue row: append ` x \|` (one cell too many) | `MISMATCH line 92 id=W1.1 cells=5 header=4`, rc=1 | `test_no_lane_artifact_row_has_a_different_cell_count_from_its_header` **rc=1**, assertion names the row and the population (`tables=3 rows_checked=42`) | `cmp` ok, md5 `1eaace673f8fcb3d45259a2bade121b8`, test rc=0 |
| log: one blank line before the second body row | `blank_between_rows=1 gfm_tables=1 rows_per_table=[0]`, rc=1 | `test_no_blank_line_splits_a_lane_artifact_table` **rc=1**, assertion carries `pipe_rows=24 gfm_tables=1 rows_per_table=[0]` | `cmp` ok, md5 `1d11dcc8f20b8e3f9a545f4c3918ea08`, test rc=0 |

Both went red on their own assertion, not on an unrelated error, and both readings are printed in the
failure message — a run that examined no row cannot read as green.

## A test expectation this tick got wrong, and what the correction taught

The first version of the negative control asserted that a fragmented table renders as **2** tables
(`rows_per_table == [1, 1]`). It failed: `gfm_tables=1 rows_per_table=[1]`. The checker was right and
the assertion was wrong — a GFM table needs a **header**, and a `|` row under a blank line has none, so
the renderer produces *one* table that has **lost a row**. The assertion now says exactly that
(`gfm_tables == 1 and rows_per_table == [1]`), and `rows_per_table` is what the failure message prints,
because the population a reader sees is the thing the defect costs. Same family as the W2.6 record: the
number that matters is the rendered row count, not the count of blank lines by itself.

## Suite and pins

- Engine `pytest -q` **rc=0** — 1097 passed / 3 skipped / **1100 collected** (progress-line tally from
  the same run's output: `pass=1097 skip=3 fail=0`).
- `--collect-only` re-derivation: 56 files, **1100** tests, matching the four `tests/test_docs.py`
  suite-size pins, which moved 1097 → 1100 in the same commit (`README.md` ×2, `docs/PLAN.md` ×2).
- No app path touched, so no `npm` gate applies; the app tree's only dirty paths are B5's three
  `localModels*` files, which are not this lane's.

## What this does not show

- **A tick can still *write* a malformed row and only find out at the next suite run.** The gate is at
  the commit boundary, not at the edit; a tick that edits the board and then runs `pytest` sees it, and
  one that commits without the suite does not. The lane's rule already requires the suite on every
  commit, so this closes the hole by the rule that exists rather than by a new one.
- **`ops/WORKFLOWS_STATE.md`'s non-table prose is not gated** — a stale count, a wrong sha or a
  contradictory sentence in a paragraph is invisible to both readings. W2.8's own corrections log
  entries are of that kind, and they stay a reader's job.
- **The gate reads the working tree, not the history.** It cannot refuse a rewrite of an *earlier* row
  (the append-only half). `ops/BUILD_LOG.md` has that history walk; these two artifacts do not, and a
  row replaced in place still passes both readings. Queue candidates, not done here.
- **The rendering reading is a model of GFM, not a renderer.** No markdown renderer was run over either
  artifact; `gfm_tables` / `rows_per_table` come from the same blank-line rule the W2.6 repair was based
  on.

Re-run:

```
cd ~/Documents/Experimental\ Harness
python3 scripts/table_shape.py ops/WORKFLOWS_STATE.md ops/WORKFLOWS_LOG.md
python3 scripts/table_render_shape.py ops/WORKFLOWS_STATE.md ops/WORKFLOWS_LOG.md
.venv/bin/python -m pytest -q tests/test_docs.py -k lane_artifact
```

Gate: `REVIEW_RESULT rc=0 … seconds=48 verdict=READY report=ops/reviews/review-20261017T042218Z.md`
(the reviewer's own suite read UNVERIFIED — its sandbox dies at `tests/conftest.py:23` on
`security create-keychain`; its targeted run of the three tests passed and its `--collect-only`
independently counted 1100).
