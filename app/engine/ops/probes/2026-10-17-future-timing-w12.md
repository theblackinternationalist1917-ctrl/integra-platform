# W12 — a timing cell may not record a time that had not happened

**Question.** Both of this repo's log timing readers compare a row's end against its own
start. Can either see a row whose end is stamped *ahead of the clock*?

**Answer.** No. Measured 2026-10-17 (tick W12, lease 13:31:05Z), and the record carried one
such row when this tick started.

## The row

`ops/WORKFLOWS_LOG.md`, the W10.3 row, as committed in `4a01c8d`:

| cell | value |
| --- | --- |
| start | `2026-10-17 13:00Z` |
| end | `2026-10-17 13:47Z` |
| mins | `~46` |

The commit that carries the row (`4a01c8d`) is stamped **13:12:16Z** (`git log -1 --format=%cI`),
and this tick's first clock read was **13:31:05Z** — so the end the row records was 35 minutes
ahead of the clock when the row was committed, and still 16 minutes ahead when this tick read it.
`ops/WORKFLOWS_STATE.md`'s own `Last updated` line repeated the same unmeasured stamp (`13:44Z`).

## The readings, on that input

| reader | reading |
| --- | --- |
| `_wlog_timing_offenders` (end < start) | **empty** — `13:47Z` is after `13:00Z` |
| `test_no_row_ends_before_it_starts` | **green** |
| new `_future_timing_cells` (end > now) | `{('2026-10-17 13:00Z', '2026-10-17 13:47Z')}` |

So the only reading that existed was the one that cannot see this, which is why the row was
committed. The same sweep over every revision of both logs found **exactly this one** pair —
two hits, which are the same row in the working tree and in `4a01c8d`.

## The fix

`tests/test_docs.py`: `test_no_timing_cell_records_a_time_that_had_not_happened`, over both
`ops/WORKFLOWS_LOG.md` and `ops/BUILD_LOG.md`, minute-granular, with the population asserted
first (every data row must carry a stamp in one of its two timing cells, or "no impossible
stamp" is a claim about the rows the reader happened to parse — W10.3's hole, one log over).
The one committed instance is **named** in `WLOG_FUTURE_TIMING_RECORDED` rather than the row
being repaired: its true end was never observed, so a replacement number would itself be
inferred. Both values are registered in the board's corrections log.

The BUILD_LOG half also reads the seven rows written before F-010's remedy, whose start cell
is `—` and whose only stamp sits in the end cell — `BUILD_LOG_ROW` keys a row by its start
stamp and cannot see them at all (48 of 55, the debt W10.3 recorded as undiagnosed). This
reading sees all 55 because it takes whichever of the two cells carries a stamp; the identity
reader's blindness is **not** fixed here and is queued as its own row.

## Falsifications

Each red on its own assertion; every file restored from a copy of the **fixed** bytes, md5
compared (`1b93ba702bfe43e78274d25aaaef91d5`, `71e13d27fa8937f5a5501da96c0fb368` before and
after), restored run green.

| # | mutation | reading |
| --- | --- | --- |
| A | the recorded pair removed from `WLOG_FUTURE_TIMING_RECORDED` | rc=1, names the real pair |
| B | a fabricated row stamped `23:00Z -> 23:59Z` appended | rc=1, names the new pair |
| C | a row's two timing cells blanked to `—` | rc=1, the population assertion |

Re-run: `bash /tmp/wf-w12-falsify.sh` (the script; scratch, not committed) or, for one case,
`.venv/bin/python -m pytest -q tests/test_docs.py -k timing_cell_records`.

## What this does not show

- **The state file's prose stamp is not guarded.** `Last updated` is prose, not a table row;
  the new reading sees tables only. This tick corrected that line by hand, with the basis
  named in it.
- **Minute granularity.** A stamp inside the current minute is not refused — the clock a tick
  reads and the clock the suite runs on agree to the minute often enough that refusing it
  would redden honest rows.
- **The row is not repaired.** The W10.3 row still carries `13:47Z` / `~46`; it is named in the
  map, and a repair would be a stable-cell correction that the log's own corrections map would
  have to name by transition.
- **It does not diagnose `_row_ids`' blindness to the seven `—`-started BUILD_LOG rows** beyond
  showing that a stamp-taking reader sees them all.
