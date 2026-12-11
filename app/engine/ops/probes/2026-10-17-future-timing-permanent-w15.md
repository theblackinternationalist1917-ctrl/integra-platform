# W15 — the permanent reading for a timing cell stamped in the future

**Question.** W12 found a row of `ops/WORKFLOWS_LOG.md` that stamps a time that had not happened
(`13:00Z -> 13:47Z`, while the commit carrying it is `4a01c8d` at 13:12:16Z) and W14 fixed the guard
that expired with the clock. The remaining question is the **permanent** one: can a row's timing cell be
checked against something that does not move, for every row of every revision, forever?

**Answer.** Yes — the row's stamp against the commit that **carries** it. A row is written before its
commit, so a stamp later than that commit's own time is a time that had not happened when the row was
written. W15 lands it as
`tests/test_docs.py::test_no_timing_cell_records_a_time_later_than_the_commit_that_carries_it`, over
both logs.

**How the reading works.** Per log: walk every revision that touched the file, oldest first
(`git log --format=%H -- <path>`), read that revision's text, and key each distinct **(start cell, end
value) pair** to the committer minute of the first revision carrying it (`git log --format=%H %cI`,
converted to UTC, minute-granular). A key whose end value is later than its carrying minute is an
offender. Keying by **value** rather than by row is the design decision that matters: a corrected end
cell must be judged against the commit that carried *that* value, so an honest replacement does not
inherit the old verdict and a bad value is not erased by a later fix.

The key's width was measured, not assumed: a start cell alone is **not** unique in the build log
(`2026-09-17 22:59Z` four times, `—` seven times), so the pair is the key and the test asserts the pair
identifies one row before the walk relies on it.

**Measured 2026-10-17 (tick W15), 42 revisions of the lane log and 58 of the build log:**

| file | values keyed | offenders | the instances (start -> end, carrying commit) |
| --- | --- | --- | --- |
| `ops/WORKFLOWS_LOG.md` | 42 | 1 | `13:00Z -> 13:47Z` by `4a01c8d` at 13:12:16Z (W12's own row) |
| `ops/BUILD_LOG.md` | 40 | 6 | `16:24Z -> 16:33Z` by `49a2dd8` 16:28:50Z · `17:08Z -> 17:13Z` by `170d380` 17:12:58Z · `17:08Z -> 17:50Z` by `4cae6f1` 17:26:45Z · `18:06Z -> 18:15Z` by `87c8a50` 18:14:17Z · `10:58Z -> 11:05Z` by `1b244e7` 11:03:35Z · `12:53Z -> 13:38Z` by `c69c5a7` 12:58:30Z |

Two of the build log's six are values no reader of the current file can see: `17:50Z` was an
intermediate value the F-004 row carried between `4cae6f1` and `f313492` (which replaced it with the
honest `17:26Z`), and the `18:06Z` row's `18:15Z` is the stamp F-013's remedy **declined to restore**
when that row came back from a deletion with `—` in the end cell. That the reading recovers exactly the
stamps the record already describes as inferred (F-010's rows and F-013's own row) is what makes it
credible rather than novel. All seven are **named** in the recorded maps rather than repaired: their
true ends were never observed, so a replacement would itself be inferred.

**Every revision read back.** 42 + 58 revisions, **no** failed `git show`, no path absent in its own
revision, no empty blob — the walk is over the whole population, which is what lets the guard refuse a
failed read rather than skip it (see the gate finding below).

**Falsifications.** Two sweeps, each restored from a copy and compared by `md5`.

*Hand-built synthetic histories* (`/tmp/wf15-falsify-a.py`: throwaway `git init` repos in `/tmp` with
controlled `GIT_COMMITTER_DATE`, driving the guard's own helpers) — **5/5 legs as expected**:

| leg | input | reading |
| --- | --- | --- |
| A1 | the row's end 15 min after its carrying commit | offender named |
| A2 | the same row with its end before the commit | clean |
| A3 | the end inside the commit's own minute | clean — the stated minute-granular limit |
| A4 | a later commit corrects the future end | the replaced value stays named, the replacement is not |
| A5 | a row whose end cell carries the stamp inside prose | reader read 0, stamped population 1 → the population assertion fires |

*Mutations against the real files* (`/tmp/wf15-falsify-b.py`: the real suite run per leg, file restored
from a copy taken **after** the fix) — **4/4 legs red on their own assertion message**:

| leg | mutation | reading |
| --- | --- | --- |
| B1 | the lane log's recorded value `13:47Z` -> `13:48Z` | `AssertionError … new [('2026-10-17 13:00Z', '2026-10-17 13:47Z')]` |
| B2 | a bogus recorded entry added | `… gone [('2026-01-01 00:00Z', '2026-01-01 00:00Z')]` |
| B3 | the build log's timing reader narrowed by one queue id | `the timing reader read 35 rows of ops/BUILD_LOG.md where the file carries 36` |
| B4 | `_commit_minutes` made to return nothing | `a revision of ops/WORKFLOWS_LOG.md has no readable committer time` |

`tests/test_docs.py` md5 `d017c1a17de8fc37deaa1d7166ad6674` before and after every leg.

**The gate round, and the hole it found in the guard.** One round over this repo's working tree
(`bash ops/codex_review.sh`, `REVIEW_RESULT rc=0 seconds=145 verdict=MINOR
report=ops/reviews/review-20261017T155726Z.md`), no blocking findings. Its **one non-blocking finding**
was real and is fixed in place: *"Historical read failures can produce a passing guard — `_carry_commits`
converts a failed `git show` into `""` and silently skips that revision … Minimal fix: assert that every
historical blob was read successfully before parsing it."* Reproduced with the reviewer's own snippet
(`/tmp/wf15-repro.py`, `_git_in` patched to fail one revision's `show`): before the fix it printed
`PASS despite unread revision 49cf06d`; after it, **RED** with
`ops/WORKFLOWS_LOG.md did not read back at 49cf06d although that revision carries it …`. The fix
distinguishes a read failure from a revision whose path is genuinely absent (a deletion is skipped
knowingly), so it cannot false-fire if a log is ever removed. Because the fix landed after the round
read the diff, that round's verdict describes the pre-fix text: both expressions are in the corrections
log, and no second round was run (the lane's rule is one round, and no blocking finding changed the
diff's shape).

**A self-inflicted defect in the falsification itself (rule 17).** The first cut of leg B1 deleted the
lane map's only entry together with its closing brace, leaving
`WLOG_FUTURE_VS_CARRY_COMMIT_RECORDED = {}` — and an empty `{}` in Python is a **dict**, not a set — so
the leg went red on `TypeError: unsupported operand type(s) for -: 'set' and 'dict'` rather than on the
assertion it names. Red for the wrong reason is not a falsification: the mutation was replaced with a
plausible edit (the recorded *value* changed) and then read the named message. A second cut aborted
safely on its own count assertion (`anchor matched 2 times` — the same key line lives in the clock map
as well), which is the habit that keeps a stale anchor from editing nothing silently. The guard itself
needs no change — both of its maps are non-empty — but a successor emptying either one must write
`set()`, as `BUILD_LOG_FUTURE_TIMING_RECORDED` already does.

**What this does not show.**

- A stamp **inside the same minute** as its carrying commit passes (minute granularity; measured as leg
  A3). A 40-second overshoot is inside the reading, not caught by it.
- A commit whose committer date was rewritten by plumbing rather than read from the clock — the reading
  takes `%cI` at its word.
- An **uncommitted** row's future stamp is not this reading's job: the walk keys values out of the
  history, so a row only a tick has written in the working tree is invisible to it. That half is the
  clock reading in `test_no_timing_cell_records_a_time_that_had_not_happened`; the two together are the
  pair, and neither substitutes for the other.
- No live model call, no app path, nothing rebuilt or packaged: `spend=$0`.

**Re-run lines** (both from the repo root, both free):

```
.venv/bin/python /tmp/wf15-falsify-a.py
.venv/bin/python /tmp/wf15-falsify-b.py
PYTHONPATH=src:tests .venv/bin/python /tmp/wf15-repro.py
```
