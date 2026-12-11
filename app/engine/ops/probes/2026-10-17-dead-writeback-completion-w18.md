# Completing the dead W15 tick's write-back (tick W18, 2026-10-17)

**Question.** A lease was held by a dead attempt (`TAKEOVER reason=stale_lease age=3228s` at
16:31:01Z, the predecessor's lock mtime **15:37:13Z**, never refreshed, no `hermes cron run`,
pytest or package process alive on the machine). Its tree carried uncommitted edits to this
lane's own artifacts. Is that work complete, and is the `tests/test_docs.py` change it made
after its commit **real**?

**Answer.** The item is a dead attempt's write-back, not a fresh queue row. The attempt had
committed its test (`5f5f8ea`, 16:04:46Z) and left the write-back uncommitted: this board's
W15 entries, the W15 log row, and a `tests/test_docs.py` fix written at 16:09:42Z (after a
pytest run at 16:08:55Z), then silence. The fix is real, it repairs a red suite, and its own
comment over-claimed — which this tick corrected in place.

## The dead attempt's tree, as read (before any write)

| path | mtime (UTC) | what it is |
| --- | --- | --- |
| `ops/WORKFLOWS_LOG.md` | 16:07:52Z | the W15 row, appended |
| `ops/WORKFLOWS_STATE.md` | 16:07:52Z | Last updated, the W15 queue row, B10 re-measured, a pinned reading, Next, two corrections entries |
| `tests/test_docs.py` | 16:09:42Z | the carry-walk floor: `keyed >= population` → `keyed >= population - uncommitted` |
| `.pytest_cache/v/cache/nodeids` | 16:08:55Z | a pytest run at 16:08:55Z |

`git log -1 --format=%cI 5f5f8ea` = `2026-10-17T12:04:46-04:00` = **16:04:46Z**; the commit's
`--stat` is `README.md`, `docs/PLAN.md`, the W15 probe, the gate report and `tests/test_docs.py`
— so the test landed and the write-back did not.

## The reading: why the fix is needed

Both runs are the single test
`tests/test_docs.py::test_no_timing_cell_records_a_time_later_than_the_commit_that_carries_it`,
each with its own `PYTHONPYCACHEPREFIX`.

| file under test | rc | message |
| --- | --- | --- |
| HEAD's committed `tests/test_docs.py` (the fix removed) | **1** | `AssertionError: the carry walk keyed 42 values for ops/WORKFLOWS_LOG.md, fewer than the 43 rows the file carries` — `assert 42 >= 43` |
| the working tree's (the dead attempt's fix) | **0** | — |

The working tree carries **43** rows of the lane log: the 42 the history keys plus the dead
attempt's own W15 row, which no revision carries yet — a row is written before its commit, so
the committed floor is red on the very write-back it accompanies. The fix subtracts the rows
whose start no revision carries; the file restored byte-for-byte (`cmp`) either side.

## The reading that corrected the fix's comment

The comment claimed: *"a **committed** row whose timing cell was edited in the working tree …
is neither keyed nor counted as uncommitted, and the floor below fails."* Two mutations say
otherwise:

| mutation | rc | which assertion fired |
| --- | --- | --- |
| `_carry_commits` truncated to 5 values (a materially short walk) | **1** | the **offenders** assertion: `gone [('2026-10-17 13:00Z', '2026-10-17 13:47Z')]` — not the floor |
| the W12 row's end cell `13:37Z` → `13:39Z` in the working tree, the carry-walk test alone | **0** | none — green |
| the same edit, the whole `tests/test_docs.py` | **1** | `test_the_workflows_log_never_replaces_a_committed_rows_evidence_cells` |

So the floor's own force is narrow (it catches a walk that keyed materially fewer values *while
still reproducing the recorded offender set*), a materially short walk is caught earlier by the
offenders reading, and an edited committed cell is caught by the **stable-cell walk** — the
class is gated, just not by that floor. The comment now states exactly this. Every mutation was
restored from a copy with `md5`/`cmp` verified.

## What this does not show

- No app path was touched, so the app gates do not apply and were not run.
- Nothing was rebuilt, packaged or installed; the installed app is unchanged by this tick.
- The dead attempt's *other* claims were not re-derived beyond its own tests: the write-back's
  prose (the corrections entries, the pinned reading, the Next paragraph) is landed as written,
  with only the fix's comment, the doubled date in its pinned entry, and the §"Landing (tick
  W18)" clause changed.
- Whether the session that owns the 11 modified GUI paths is alive is **not established**: cold
  mtimes are not proof of dead (a session mid-turn writes nothing). B10 stands.

## Re-run lines

```sh
cd ~/Documents/Experimental\ Harness
PYTHONPYCACHEPREFIX=/tmp/pyc-a1 .venv/bin/python -m pytest -q \
  'tests/test_docs.py::test_no_timing_cell_records_a_time_later_than_the_commit_that_carries_it'
.venv/bin/python -m pytest -q --ignore=tests/test_runtime_ui.py     # rc=0, 1147 collected
```
