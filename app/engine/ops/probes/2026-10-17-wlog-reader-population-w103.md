# W10.3 — this lane's log guard read 29 of the file's 38 rows, and the board recorded the reader's number

TICK `7495221d3dcf`, 2026-10-17. Claim taken `13:02:31Z` (token `lane-1792242151-14953`, verified by
comparing `parts[1]` of `ops/.build.lock` — the first field is the epoch, not the token; a check on
`fields[0]` reports `OWNS False` on a lock you hold).

## The question

W10 is the standing check that "the records stay true as the work lands". Reading it found a record that
was **not** true, and the reason was one step upstream of the record — in the code that reads it.

## The reading

`ops/WORKFLOWS_LOG.md` carries **38 data rows** (`rows_per_table [38]` from `scripts/table_render_shape.py`,
`rows_checked 38` from `scripts/table_shape.py`, and 38 `|`-starting lines past the header and separator).

The two row readers committed by W10.2 in `tests/test_docs.py` both returned **29**.

| reading | value | how |
| --- | --- | --- |
| data rows in the file | **38** | `|`-starting lines, less header and separator |
| `_wlog_row_ids(text)` (W10.2's identity reader) | **29** | through `WORKFLOWS_LOG_ROW` |
| `_wlog_timing_rows(text)` (W10.2's timing reader) | **29** | through `_WLOG_ROW` |
| rows either pattern cannot match | **9** | the nine rows whose start stamp is `HH:MM:SS` |
| the assertion meant to catch a differing population | **green** | both readers share the pattern, so they shrank together |

Both patterns were the same literal:

    re.compile(r"\|\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}Z)\s*\|")

which requires `HH:MMZ`. Nine rows carry a **seconds**-resolution start stamp —
`2026-10-16 22:54:15Z`, `23:20:53Z`, `23:27:21Z`, `2026-10-17 00:04:12Z`, `00:12:18Z`, `00:32:26Z`,
`00:45:59Z`, `00:55:38Z`, `03:11:19Z` — and a regex wanting `Z` straight after the minutes does not match
them. The guard test then asserted

    assert len(rows) == len(_wlog_row_ids(text))

i.e. one blinded reader against another blinded reader, which is green **because both are blind the same
way**. This is the class W2.5 measured on a walk that stopped at the first blank line (`0 mismatches / 9
rows`), one level down: here the walk is *complete* — it simply cannot see nine rows, and the check that
would have noticed was written against the wrong population.

## What the record inherited

W10.2's probe (`ops/probes/2026-10-17-lane-history-pins-w102.md`, line 36) reads

> `_wlog_timing_rows` over 37 revisions + worktree | end cell vs start cell | **28 distinct rows**

and the board's pinned reading repeated it: "37 revisions and the working tree, 28 rows". The file carried
**37** rows then (38 now, after this tick's own row). 37 − 9 = **28**: the recorded count was the
*reader's*, not the file's. W10.2's state-file count (63 rows) is right; its log count is the reader's
number wearing the file's name. Corrected in place in `tests/test_docs.py` and in the board's pinned
reading.

## The fix

1. Both copies of the pattern widened to accept an optional `:SS` —
   `(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?Z)`. Both were changed in one pass: fixing one and leaving
   its twin is the documented-mirror half-fix the harness skill names.
2. The population assertion now reads **the file**, not the mirror reader:
   `_wlog_file_rows(text)` returns `|`-starting lines less header and separator, the assertion compares
   the reader's population to that, and the failure names the rows it could not parse.
3. The stale comment above `_WLOG_ROW` is corrected in place with both values.

`BUILD_LOG_ROW` (line 265) carries the identical literal but is **not** affected by this hole: measured
`ops/BUILD_LOG.md` — 55 data rows, 48 matched by the old pattern and 48 by the widened one, so no row
there carries a seconds stamp. It reads 48 of 55 for some other reason, which is a different question and
is **not** fixed here (it is another artifact's guard; it is recorded, not guessed at).

## The falsifications — three, each red on its own assertion, files restored from a copy

| # | mutation (the input the reader reads) | reading |
| --- | --- | --- |
| A | **old** pattern + one of the nine hidden rows' end cell set to `00:00:01Z` | **rc=0 GREEN** — the guard cannot see a row that ends before it starts |
| B | **fixed** pattern + the same mutated log | **rc=1 RED** — `AssertionError: a row of this lane's log ends before it starts, which records time that did not pass` |
| C | **fixed** pattern + a start stamp neither pattern matches (`2026-10-17 00-32-26Z`) | **rc=1 RED** — the population assertion fires: *"it read 37 rows where the file carries 38 data rows"* |
| D | fixed pattern, both files restored | **rc=0 GREEN** |

A is the finding: the mutation is invisible to the code as committed. B is the fix biting on the same
input. C is the population assertion biting, which is the half that makes a future escape visible rather
than able to shrink the walk silently. Every mutation restored `ops/WORKFLOWS_LOG.md` and
`tests/test_docs.py` from a `/tmp` copy, md5 compared before and after (`log 3c2b9f3b7209…`,
`test_docs 24ac30eb97a7…` — the *fixed* bytes, per the W6.5 lesson). C's first mutation was a **bad
mutation, not a green fix**: `00:32:26Z` → `00:32Z` is still matched by the widened pattern, so it proved
nothing and was replaced.

Over the whole history — 38 revisions of the log plus the working tree, **762 timing rows** walked with
the widened pattern — **zero** rows end before they start, so the fix does not turn any committed row into
a false offender.

## The other half of W10's check

- The four suite-size pins and `docs/PLAN.md` read **1143** in both places it names a count (lines 491,
  697), which equals `pytest --collect-only -q` here (**57 files / 1143 collected**): true.
- Each of the nine plan rows has a non-empty State cell; the rows an increment moved carry their landed
  ticks (row 3 → W2.3h/W2.11, row 5 → W5.1/W5.2, row 6 → W6.1…W6.7/`ced0497`); rows 4 and 7–10 read
  `Pending`, matching the board. Row 3 reads `In progress` although the board's W2.1/W2.2/W2.3 rows call
  increment 3's halves complete — **not** corrected here: W2.3's own row names live-model behaviour as
  **not established** ("no model called"), so the row's `In progress` is justified by a link this lane
  cannot close, and closing an increment is the operator's call, not a tick's.

## What this does not show

- The widened pattern still cannot order a row whose **start** carries seconds against an **end** written
  to the minute in the same minute (`00:55:38Z` vs an end of `00:55Z` reads as in-order where the end
  precedes the start). No such row exists today; the residual is named rather than claimed closed.
- `ops/BUILD_LOG.md`'s 48-of-55 is **not explained** here — measured, recorded, not diagnosed.
- The gate did not run over these bytes (below), so no reviewer has judged them.

## Gate and spend

`REVIEW_RESULT rc=1 scope=working tree head=Experimental Harness@239e0ce Integra GUI@f902c09 seconds=5
bound=420 timed_out=no dirty=no verdict=unknown report=ops/reviews/review-20261017T131021Z.md`. A direct
probe of the same CLI at `13:05:37Z` read the CLI's own body: *"You've hit your usage limit … try again at
10:05 AM"* = **14:05Z**. So this change lands **UNGATED** over its final text. spend=$0 — no live call.
