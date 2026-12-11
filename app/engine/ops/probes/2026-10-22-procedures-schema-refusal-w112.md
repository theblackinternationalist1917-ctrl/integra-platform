# W11.2 — a procedure store that reads as a dictionary but holds no history is refused

Increment 10, durable procedure store. Engine-only slice; no host call, no rebuild, no package.

## The question

`load()` refused a file that was not JSON and a value that was not a dictionary. Does it refuse a
file that *decodes* to a dictionary whose collections are missing or null — and does a mutation
against such a file write nothing?

## The reading that opened it

The gate's round 2, `ops/reviews/review-20261022T085231Z.md`, quoted its own reproduction:

```
PYTHONPATH=src .venv/bin/python - <<'PY'
from unittest.mock import patch
from integra_runtime import procedures_protocol as p
with patch('pathlib.Path.exists', return_value=True), patch(
    'pathlib.Path.read_text', return_value='{"procedures": null, "evidence": []}'
):
    print(p.load().to_dict())
PY
```

Observed then: `{'procedures': {}, 'evidence': []}` — a clean empty history for a file that had lost
every version it held, because `Procedures.from_dict` defaults a missing collection to empty. A
subsequent proposal then receives version 1.

That is the same silent reset as unreadable JSON, one layer in: the bar for adopting a *first* version
is weaker than the bar for beating the one in use, so starting from empty is an upgrade nobody asked
for.

## The fix

`load()` validates what it is about to trust: `procedures` must be a record of lists of records and
`evidence` a list, or a `ProceduresError` naming the file is raised. The round-2 fix was on disk
uncommitted when this tick claimed the lease; this tick landed it (`95b2d5c`) with the regression the
reviewer asked for.

## The regression, and the gate's finding against its first draft

`tests/test_runtime_procedures_wire.py`'s corruption test now walks three damaged shapes —
`{"procedures": null, "evidence": []}`, `{"evidence": []}`, and a history whose versions are not
records — and requires a refusal that names the file, a proposal that writes nothing, and the bytes
left exactly as found.

The gate's round 1 over this slice (`review-20261022T091042Z.md`) was **NEEDS_WORK** with one blocking
finding, and it was right: the loop reused the request ids `i1` and `p3`, and `ask()` answers from the
accumulated output by matching the id, so the later shapes were asserted against the *first* reply that
carried those ids. The reviewer's probe read `PASS despite inspect accepting all 3 damaged JSON
shapes`. Each iteration now has its own ids, and the same mutation reads red on `bad-read-0`.

## Measured

| reading | value |
| --- | --- |
| reviewer's round-2 reproduction, current tree | `ProceduresError: … does not carry a history (procedures is NoneType, evidence is list)` |
| focused file, `--noconftest tests/test_runtime_procedures_wire.py` | `rc=0`, **13 passed** |
| falsification: schema guard deleted from `load()` | `rc=1`, `AssertionError: ('{"procedures": null, "evidence": []}', {… 'id': 'bad-read-0', 'ok': True …})` |
| restore | `md5 e81b69f3c5e8e53d6b9d9372bac91389`, `cmp` identical, `rc=0`, 13 passed |
| engine full suite | `rc=1`, **one** failure: `tests/test_docs.py::test_suite_size_claims_match_the_suite` — README/PLAN claim 1371, the tree collects **1384** |
| collected (before and after this slice) | **1384** — no test function added, so the count did not move |
| gate over the slice, round 2 | `verdict=MINOR`, no blocking (`ops/reviews/review-20261022T091324Z.md`); suite **UNVERIFIED** in the reviewer's sandbox (`security create-keychain`) |

## What this does not show

- **The doc-pin failure is not this slice's and not repaired here.** The four `N tests` claims read
  1371 in the working tree; HEAD's README reads 1322; the tree collects 1384. Both files
  (`README.md`, `docs/PLAN.md`) carry another session's uncommitted edits, so staging them would land
  that session's work — the pins are left for the owner of that diff, and this slice adds no test
  function, so it moved no pin in either direction.
- **No host behaviour moved.** Nothing in the app calls the procedure store yet, so no packaged
  evidence exists for this slice and none is claimed; nothing was rebuilt, packaged or installed.
- **The concurrency property is pinned by `test_two_proposals_racing_are_both_kept`, not re-measured
  here** — it landed with the round-1 fix in `eea1f19`, and this tick's focused run exercises it.

## Re-run

```
cd "/Users/anonymous/Documents/Experimental Harness"
PYTHONPYCACHEPREFIX=/tmp/pyc PYTHONDONTWRITEBYTECODE=1 .venv/bin/python -m pytest --noconftest \
  tests/test_runtime_procedures_wire.py -q
```
