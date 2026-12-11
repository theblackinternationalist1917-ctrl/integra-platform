# W2.9 — the named reply ceiling was unreachable when the queue stayed empty

**Measured:** 2026-10-17 04:26–04:4xZ, tick W2.9 (Hermes cron `7495221d3dcf`), harness at `b443634`.
**Spend:** `$0` — no live model call and no provider request was made by this tick.

## The question

W2.4 queued this as a non-blocking finding of the W2.8 re-review, in the reviewer's own words:

> The claim 'an expired ceiling fails as the ceiling' remains false here: `rows.get(timeout=...)`
> raises `queue.Empty` before execution reaches `waiting.message(...)`. … catch `queue.Empty` and
> reach the named timeout failure. The zero-second falsification misses this because it skips the
> loop entirely.

The question for this tick is the one the row sets: is the finding real, is the site **one** site or
a class, and does the named failure actually become reachable once `queue.Empty` is caught.

## The answer

**Real, reproduced, and exactly one site.** The site is `tests/test_runtime_shutdown.py`'s local
`response(ident)` closure, which blocks on a `queue.Queue` the reader thread fills:

```python
while time.monotonic()<deadline:
    row=rows.get(timeout=max(.01,deadline-time.monotonic()))   # ← raised queue.Empty out of the test
    ...
pytest.fail(waiting.message(f'the reply to {ident!r}', seconds))
```

Reproduced by mutating the **input the wait blocks on**, not the assertion (rule 9): the reader
thread was made a no-op so the queue stayed empty for the whole 5 s ceiling, one `stop` parameter
selected so the run costs one ceiling and not three.

| reading | command | result |
| --- | --- | --- |
| before the fix, queue kept empty | `.venv/bin/python -m pytest -q --tb=long tests/test_runtime_shutdown.py -k eof` | `rc=1`, `E _queue.Empty` at `queue.py:209: Empty` — the named failure never reached |
| after the fix, same mutation | same, `--tb=line` | `rc=1`, `E Failed: the reply to 'open' did not arrive within 5 s` at `test_runtime_shutdown.py:62` |
| leak check on the after-run | `grep -cE '^E +(queue\.Empty\|_queue\.Empty\|StopIteration\|IndexError)'` | **0** |
| before/after on the 0-second sweep | every ceiling at 0 s (W2.4's sweep shape) | **green both times** — the loop is skipped on entry, so that mutation is not the oracle at this site |

The fix is the reviewer's minimal one, and it takes the shape this repo already uses one file over
(`tests/test_runtime.py:432`'s `until` catches `queue.Empty` and continues): catch it, `break` to the
named `pytest.fail`, so the failure message derives from the same `seconds` variable the ceiling
does. `tests/test_runtime_shutdown.py` restored from a copy for the "before" run, and the after-state
carries the fix with the repro mutation removed (no `git checkout --` over uncommitted work: the
pre-fix file was copied to `/tmp/wf-shutdown.orig.py`, md5 `60f799e146333ac6efb88a824c22bffd`,
matching W2.4's own recorded restoration value).

## Is it one site or a class?

The row calls it "a hole in W2.4's own sweep rather than a new site", and the enumeration agrees.
`grep -rn '\.get(timeout' tests/` returns **two** sites:

- `tests/test_runtime_shutdown.py:53` — **the hole**; no `except queue.Empty` beside it. Fixed here.
- `tests/test_runtime.py:432` — already `except queue.Empty: continue`, reaching
  `pytest.fail(waiting.message('the runtime answering', seconds))` at the ceiling. Clean.

The other ceiling sites in the class (`tests/waiting.py`'s `reply`, `test_runtime_apple.py:404`,
`test_runtime_local.py:131`, the `test_runtime_shutdown.py:63` started-loop assert) block on a file or
a polled list, not a queue, so `queue.Empty` cannot arise there and each already reaches
`waiting.message(...)`. W2.4's nine-site table is otherwise unchanged.

**The sweep's own gap, corrected in place:** W2.4's falsification greped for `StopIteration` and
`IndexError` only, and its 0-second mutation skips this loop entirely — so its `0 leaks` reading was
true and silent about this shape. `ops/probes/2026-10-17-reply-ceiling-class-w24.md` is corrected
(struck, with this measurement beside it) in three places: the `response` table row, the "five of
them" count (→ six), and a new *The sweep's own hole (W2.9)* section naming the third leak shape a
wait's sweep must assert.

## What this does not show

- **No new permanent gate.** The hole is in a test's own failure *wording*, and it has no natural
  importable seam: `response` is a closure inside the test function. W2.9's remedy is the reviewer's
  minimal fix plus the corrected probe, both landed; a permanent guard would mean lifting the wait out
  of the test, which is a shape change the row did not ask for. The falsification above is the
  evidence, exactly as W2.4 recorded its class.
- **No loaded-cost measurement, and no ceiling resized.** The 5 s ceilings stay at 5 s (W2.4's
  condition 1 reading); this tick adds no measurement that would license a resize.
- **Nothing live was called.** Every wait here is a subprocess over the v2 JSONL contract with a
  scripted shell turn; no provider, no model, no key.
