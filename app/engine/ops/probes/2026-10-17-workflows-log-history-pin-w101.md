# Probe — this lane's own log pinned against its history (tick W10.1, 2026-10-17)

**Question.** `ops/BUILD_LOG.md` has carried an F-013 walk since that finding: row identities survive
every revision, rows are never dropped or reordered, and the only cell corrections are the named ones.
`ops/WORKFLOWS_LOG.md` — *this lane's* record, and the artifact whose lost row is a whole tick's timing
record — had no such guard. Neither `scripts/table_shape.py` (cell counts) nor
`scripts/table_render_shape.py` (blank lines between rows) can refuse a **replacement**: both read the
file as it now is. Question: how many revisions has the log had, has it ever lost or reordered a row,
and how many of its evidence cells have been corrected?

**Answer.** 36 revisions, **0 lost or reordered rows**, **1 stable-cell correction**, and the working
tree carries every row HEAD does.

## The population and the readings

| reading | value |
| --- | --- |
| revisions of `ops/WORKFLOWS_LOG.md` (`git log --format=%H --`) | **36** (oldest `73aa223`, newest `79bfe65`) |
| row count per revision | 1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 8, 8, 8, 8, 8, 9, 10, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 20, 21, 22, 23, 24, 25, 26, 27 — monotonic, so every revision is a pure append |
| rows lost or reordered, transition by transition | **none** (the recorded map is empty, and the empty map is the reading) |
| stable-cell corrections (end / commits / suite / minutes) | **1** — `2026-10-17 06:30Z` (W2.12): `7679714→000c2ba`, its placeholder commit cell (`<this tick's own write-back commit>`) replaced by the sha that resolves. The row was written before its own commit, as the log requires. |
| rows in the working tree vs HEAD | 27 / 27 |
| escaped pipes in the file | 3 — so cells must be split on **unescaped** pipes only; a bare splitting on the bare pipe mis-slices those rows, which shifts the identity cell and reads as a lost row |

## The guard, and how it was falsified

Four tests in `tests/test_docs.py` (`-k workflows_log`), each red on its own assertion, each file
restored from a copy taken *after* the fix and compared by `md5`:

| mutation (the input the guard reads) | reading |
| --- | --- |
| a committed row deleted from the working tree | rc=**1** — the pre-commit loss gate fires |
| a committed row's minutes cell rewritten in the working tree | rc=**1** — the pre-commit stable-cell gate fires |
| `_wlog_row_ids` blinded (`return []`) | rc=**1** — the history test's *population* assertion fires (every revision must read as carrying rows) |
| `_wlog_stable_rows` blinded (`return {}`) | rc=**1** — the recorded-correction comparison fires |
| restored, `-k workflows_log`, fresh `PYTHONPYCACHEPREFIX` | rc=**0** |
| control, no file touched: `_lost_rows(HEAD ids, HEAD ids with the 08:30Z row dropped)` | names `['2026-10-17 08:30Z']`; identical versions give no losses |
| the restored run **without** a fresh `PYTHONPYCACHEPREFIX` | rc=**1** — the stale-`.pyc` trap: a same-second mutate-then-restore leaves bytecode executing the mutation while the source reads restored |

**The empty loss map is why the population assertion exists.** A recorded map of `{}` compared against
a walk that read nothing would read green — the "gate that only prints its readings" hole one level
down — so the history test asserts that every revision read as carrying rows and that the log grew
across its history, *before* it asserts the map.

## The ledger corrections made in the same write-back

| row | was | is | why |
| --- | --- | --- | --- |
| `W2.10` | `PART DONE` (04:38Z, "blocked on disk (B9)") | `DONE` | B9 resolved 05:39Z and the half it split off, `W2.11`, landed 06:20Z (packaged, installed, failing-check render driven on screen) |
| `W6.3` | `PART DONE` (08:59Z, "the UI-level chat drive is W6.6") | `DONE` | the app-boundary proof it split off, `W6.6`, landed 09:47Z |

Both `PART DONE` marks were honest when written — `W6.3`'s was the reviewer's own minimal fix while the
proof was owed — and neither was re-read after the completing row landed. Both old values are quoted in
`ops/WORKFLOWS_STATE.md`'s corrections log rather than deleted.

## What this does not show

- **The board (`ops/WORKFLOWS_STATE.md`) and `docs/REMAINING_WORKFLOWS_2026-10-16.md` are still
  unpinned against their history** — the same walk, per artifact — and this lane's log has no analogue
  of `test_no_row_ends_before_it_starts`, so an end cell that precedes its start is unguarded here the
  way it once was on `ops/BUILD_LOG.md`. Queued as **W10.2**.
- Only *row* identity, evidence cells and ordering are pinned. Summary prose may still be clarified
  without the gate firing, which is deliberate — it is how `ops/BUILD_LOG.md` is walked.
- Nothing here is about an increment's behaviour: nothing was rebuilt, packaged or installed, and no
  app path was touched.
- The review gate could not run (`rc=1`, Codex usage limit, resets 14:05Z), so the four new tests have
  had no independent round.

## Re-run lines

```sh
cd ~/Documents/Experimental\ Harness
PYTHONPYCACHEPREFIX=$(mktemp -d) .venv/bin/python -m pytest -q tests/test_docs.py -k workflows_log
.venv/bin/python -m pytest -q --ignore=tests/test_runtime_ui.py      # rc=0, 1138 collected / 57 files
```

The per-transition reading was taken by walking `git log --format=%H -- ops/WORKFLOWS_LOG.md`
oldest-first and applying `_lost_rows` / `_wlog_stable_rows` to each consecutive pair. That driver is
`/tmp/wf-w101-control.py` (scratch, not preserved — the helpers it uses are in `tests/test_docs.py`).

**Spend:** $0 — no model was called; every reading here is local git, pytest and file hashing.
