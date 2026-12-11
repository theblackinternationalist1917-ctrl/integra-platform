# W10.2 — this lane's board and plan doc pinned against their history, and the log's timing arithmetic

TICK `7495221d3dcf`, 2026-10-17. Claim taken `12:31:27Z` (token `lane-1792240287-2722`).
Engine suite `pytest -q --ignore=tests/test_runtime_ui.py` **rc=0, 57 files / 1143 collected**.
Gate: **could not run**, `REVIEW_RESULT rc=1 seconds=6 verdict=unknown`
(`ops/reviews/review-20261017T123832Z.md`; the CLI's own body: "You've hit your usage limit …
try again at 10:05 AM" = **14:05Z**), so this landing is **UNGATED over its final text**.

## The question

`ops/BUILD_LOG.md` has carried an F-013-class walk since F-013 — row identity and stable evidence
across the file's whole history, plus a timing-arithmetic reading. W10.1 gave `ops/WORKFLOWS_LOG.md`
the same walk and named what was left (queue row **W10.2**):

1. `ops/WORKFLOWS_STATE.md` — the lane's only memory — had no reading that could refuse a tick which
   **replaced** or **reordered** a row there. `scripts/table_shape.py` and
   `scripts/table_render_shape.py` read the file as it now is, so a queue row overwritten by its
   neighbour's text passes every check this repo had.
2. `docs/REMAINING_WORKFLOWS_2026-10-16.md` — a tick moves a plan row's **State** cell every tick and
   nothing refused a row whose State cell was silently dropped.
3. `ops/WORKFLOWS_LOG.md` had no analogue of `test_no_row_ends_before_it_starts`: an end cell that
   precedes its start records time that did not pass, and was unguarded here.

## The answer

Five tests, all in `tests/test_docs.py`. Every reader is split on **unescaped** pipes
(`re.split(r"(?<!\\)\|", line)`) because `ops/WORKFLOWS_LOG.md` carries three `\|` escapes, and
`line.split("|")` mis-slices every row holding one — the W10.1 porting lesson.

| reading | what it measures | measured before the change |
| --- | --- | --- |
| `_board_row_ids` over `ops/WORKFLOWS_STATE.md` | every row id across the board's three tables (queue, findings, blockers) | 63 ids in the working tree and at `HEAD` |
| 62 revisions of the board | identity survives, in order | counts `14 → 63`, **no id ever lost or reordered**; loss map empty *on purpose* |
| 30 revisions of the plan doc | the 9 plan rows survive, in order | counts all `9`; **no row ever lost**; loss map empty *on purpose* |
| `_plan_empty_states` over 30 revisions + worktree | no plan row's **State** cell is ever empty | **zero** empties |
| `_wlog_timing_rows` over 37 revisions + worktree | end cell vs start cell | 28 distinct rows, **two** carrying a date-less end cell |

**The two abbreviated end cells** are the W2.11 row's `06:20Z` and the W6.1 row's `07:07Z`. Read as
literal strings they look like two impossible rows; read against the start cell's own date they are in
order. The reader completes the abbreviated form and the pair is **recorded** in
`WLOG_ABBREVIATED_ENDS_RECORDED`, so a third one is named rather than silently absorbed. After that
completion: **zero** rows end before they start.

Why each history test asserts the **population** before the map: both maps are empty, and
`losses == {}` reads green whether or not the walk works — a blinded row reader returning `[]` for
every revision would report no losses. So each test asserts that every revision carried rows, and that
the artifact grew (board) or held one stable count (plan doc), *before* asserting the map.

## Falsifications — nine readings, each red on its own assertion, files restored from a copy

`/tmp/wf-w102-falsify.py` and `/tmp/wf-w102-falsify2.py`; each backed up the **fixed** bytes at
mutation time and mutated on top of that copy.

| # | mutation | result |
| --- | --- | --- |
| 1 | the W6.7 log row's end cell `11:40Z` → `11:05Z` | rc=1, names that row under "ends before it starts" |
| 2 | the W10.1 log row's end cell → a bare `12:18Z` | rc=1, third abbreviated end named against the recorded pair |
| 3 | the board's `W11` row id → `W11b` | rc=1, `['W11']` lost against `HEAD` |
| 4 | `_board_row_ids` blinded to `return []` | rc=1, population assertion (`[0, 0, … 0]`) |
| 5 | one plan row's **State** cell blanked | rc=1, `['4: sequential orchestration']` |
| 6 | `_plan_works` blinded to `return []` | rc=1, population assertion |
| 7 | (re-run of 6 after the fix below) | rc=1, same assertion; anchor staleness aborted cleanly the first time |
| 8 | free hand-built control: dropped board row | `_lost_rows(["W1.1","W2.1","W3"], ["W1.1","W3"])` → `['W2.1']`; the empty-map assertion would fire |
| 9 | free hand-built control: dropped plan row and a reorder | `['4: sequential orchestration']` and `['B']` for `["A","B","C"] → ["B","A","C"]` |

Every restore is byte-for-byte: `ops/WORKFLOWS_LOG.md` md5 `80d01ca0ec42d6d75dee7b42ce7e1a59`,
`ops/WORKFLOWS_STATE.md` `bf936a80d6fb03c7f51c3b17de66d7fb`,
`docs/REMAINING_WORKFLOWS_2026-10-16.md` `131462b56b81b04ff46d496557378edc`, both compared against
their backups. Engine runs used a unique `PYTHONPYCACHEPREFIX` per run (the W6.1 stale-`.pyc` class).

## A self-inflicted defect, caught by the sweep in the same tick (rule 17)

The first cut of `_plan_table_rows` was written and documented as returning
`(work, state, evidence)` — and took `cells[1]` for its state cell. The plan doc's table is
`| Work | Required behavior and verification | State |`, so **`cells[1]` is the required-behaviour
cell and the State cell is `cells[2]`**. Mutation 5 — blanking the State cell — read **rc=0**: the
test stayed green under its own mutation, the "gate that only prints its readings" class one level
down, on a cell the docstring named wrongly.

Fixed by reading `cells[2]` for the state and renaming the tuple `(work, required, state)`;
mutation 5 then reads rc=1 with `['4: sequential orchestration']`. It never reached a commit and no
queue row is owed for it — but the reading that established it (a mutation leaving the gate green) is
the only reason it was found, which is why the sweep is run before the commit rather than after.

## What this does not show

- **The maps are empty, and an empty map is only as good as the population assertion beside it.** The
  board walk is over 62 revisions and the plan walk over 30; a checkout with fewer than two revisions
  of either file **skips**.
- **The plan doc's reader is by table position, not by header name.** A future edit that reorders the
  plan's columns would move what `cells[2]` means; the row-count assertion would still hold. The
  header names were read (`| Work | Required behavior and verification | State |`) and the index is
  commented; it is not derived.
- **`_board_row_ids` accepts any first cell shaped like an identifier**, so a *prose* table added to
  the board with an identifier-like first column would join the population. No such table exists
  today (63 ids = the three tables).
- **No app path is touched**, so the app gates do not apply; nothing was rebuilt, packaged or
  installed, so no installed app carries this change.
- **The gate did not run**, so no second vendor's model has read these bytes.

## Re-run lines

```bash
cd ~/Documents/Experimental\ Harness
PYTHONPYCACHEPREFIX=/tmp/wf102-a .venv/bin/python -m pytest -q tests/test_docs.py \
  -k "never_ends_before_it_starts or lane_board or plan_doc"
PYTHONPYCACHEPREFIX=/tmp/wf102-b .venv/bin/python -m pytest -q --ignore=tests/test_runtime_ui.py
.venv/bin/python /tmp/wf-w102-falsify.py        # the nine-mutation sweep (script need not be kept)
```
