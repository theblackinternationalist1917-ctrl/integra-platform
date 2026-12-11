# W13 — `ops/BUILD_LOG.md`'s identity reader was blind to 7 of its 55 rows

Measured 2026-10-17 13:41–13:53Z (tick W13, DeepSeek). Read-only measurement script:
`/tmp/wf14-measure.py` (stdlib only, no repo state touched).

**Question.** W12 diagnosed that `BUILD_LOG_ROW` — the regex `_row_ids`, `_stable_rows` and both
history walks key a row on — cannot see the rows written before F-010's remedy, and left it open.
How many rows does that reader miss, and what does widening it do to the recorded maps?

**Answer.** The file carries **55** data rows (`|`-starting lines less header and separator) and the
reader returned **48**. The seven it could not see are exactly the rows whose start cell is `—` with
their only stamp in the end cell. Widening identity to the cells that are never legitimately
rewritten — the start cell *as written* plus the queue cell — reads **55 of 55**, and both recorded
maps are **unchanged** over the file's whole history, so no new exception needed recording.

## The reading, before and after

| reading | before | after |
| --- | --- | --- |
| `|`-starting lines in `ops/BUILD_LOG.md` | 57 | 57 |
| data rows (less header and separator) | 55 | 55 |
| ids `_row_ids` reads | **48** | **55** |
| ids `_stable_rows` reads | **48** | **55** |
| revisions walked | 57 | 57 |
| loss map over the history | `{('2026-09-17 18:06Z', 'F-004'): ['87c8a50→221253e']}` | **identical** |
| stable-cell corrections over the history | the two documented transitions | **identical** |

The seven rows (all 2026-09-18), by queue cell:

| first cell | end stamp | queue cell |
| --- | --- | --- |
| — | 2026-09-18 07:51Z | F-010 (build-log timing guard) |
| — | 2026-09-18 07:58Z | M2/M3 claim audit (F-021, F-022) |
| — | 2026-09-18 08:33Z | — (diagnosis, from the M2/M3 pass) |
| — | 2026-09-18 08:50Z | F-023, F-024 (foundations consolidated) |
| — | 2026-09-18 09:00Z | F-025 (the refit that the data refused) |
| — | 2026-09-18 10:36Z | F-027 (found while the third pass ran) |
| — | 2026-09-18 11:20Z | Q22/Q24 (the clean third pass) |

## Falsifications (each red on its own assertion, every file restored from a copy with md5 compared)

Script `/tmp/wf14-falsify2.sh`; the fixed bytes are copied at mutation time, never `git checkout --`.

| # | mutation | node | reading |
| --- | --- | --- | --- |
| A | `_build_log_row_key` stops keying the unstamped rows (the pre-W13 reader) | population test | **rc=1**, `assert 48 == 55` |
| B | one of the seven unstamped rows deleted from the file | pre-commit loss walk | **rc=1**, row `('—', 'F-025 (the refit that the data refused)')` |
| C | a stamped row deleted (the control) | pre-commit loss walk | **rc=1**, the stamped row named |
| D | a timing cell changed to `2099-01-01 00:00Z` | timing guard | **rc=1**, the new stamp named |
| E | the row recording W12's exception loses the stamp it records | timing guard | **rc=1**, the `missing` pin fires |

Every mutation restored byte-for-byte (`md5` before == after); the restored suite reads **rc=0**.

## The second defect, found while falsifying (W14)

`test_no_timing_cell_records_a_time_that_had_not_happened` compared `seen == recorded` against the
clock, and the one instance W12 recorded stamps `13:47Z` while the commit carrying that row
(`4a01c8d`) is stamped `13:12:16Z`. So the test was green only while the clock sat behind `13:47Z`:

| when | reading |
| --- | --- |
| W12's commit (`2a9dd81`, 13:36Z) | green |
| this tick's first `pytest` of `tests/test_docs.py`, 13:47Z | green |
| same command, 13:48Z | **rc=1**, `gone [('2026-10-17 13:00Z', '2026-10-17 13:47Z')]` |
| `git worktree add /tmp/wf14-head HEAD` + the same file | **rc=1** — so it is HEAD's, not this tick's |

Fixed in the same commit: the mapping is `seen - recorded` (no *new* inferred stamp) and the recorded
instance is pinned the other way — its row must still be a row of the file, so the exception cannot be
checked against a row that was rewritten.

**A reading that was not taken:** the *permanent* form of that claim is the row's stamp against the
commit that **carries** it. An earlier draft of this probe bounded a row by the sha in its own commit
cell — that cell names the row's *source* commit, not the carrying one, so that reading flagged
**42** rows of the two logs, nearly all of them legitimate. The permanent reading needs the F-013
walk (first revision containing the row) and is queued as **W15**.

## What this does not show

- **Nothing was rebuilt, packaged or installed.** This is a test-side change only; no product
  behaviour moved. The app repo was not touched, so its gates do not apply.
- **The reader is now complete over *these* two logs' conventions, not over any future one.** A
  build-log row written with a third form of absent start cell would be unread again, and the
  population assertion in `test_the_build_log_row_reader_sees_every_row_the_file_carries` is what
  would say so rather than the walks reading clean.
- **`ops/BUILD_LOG.md` is not shape-checked for cell counts.** Measured while doing this: three of
  its 55 rows split into 9, 10 and 12 cells where the header has 7 (unescaped pipes inside cells),
  and `test_no_lane_artifact_row_has_a_different_cell_count_from_its_header` reads only
  `ops/WORKFLOWS_STATE.md` and `ops/WORKFLOWS_LOG.md`. Queued as **W17**.
- **The gate did not run** (Codex usage-limited, resets 14:05Z), so this lands UNGATED.

Re-run: `cd ~/Documents/Experimental\ Harness && python3 /tmp/wf14-measure.py` (read-only) and
`bash /tmp/wf14-falsify2.sh`.

## Completion (tick W13, 2026-10-17 14:41Z)

The item's code landed **before** this tick: `490f914` was committed at **13:54:45Z** by an attempt that then expired holding the lease — its lock mtime 13:41:50Z, never refreshed, never released; `TAKEOVER reason=stale_lease age=2988s` at 14:31:38Z — leaving this probe and the gate stub untracked, with no board row, no log row and no `## Next` paragraph. This tick re-measured the core reading from the committed code (the reader keys **55 of 55**; `_row_ids` and `_stable_rows` both **55**; unkeyed rows **0**), ran the gate over `490f914` — **`MINOR`, no blocking**, 88 s, `ops/reviews/review-20261017T143527Z.md` — and wrote the board rows (**W13 DONE**; **W14 DONE**, in the same commit; **W15** and **W17** OPEN), the log row, the `## Next` block and the corrections entries. The gate's one non-blocking finding (the commit cites a queue row W15 that did not exist) is closed by writing that row. spend=$0.
