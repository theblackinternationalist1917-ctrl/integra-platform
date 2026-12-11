# The reply-ceiling class — every site's predicate checked, the class closed (W2.4)

**Measured:** 2026-10-17 03:12–03:24Z, tick W2.4 (Hermes cron `7495221d3dcf`), harness at `f2c8775`.
**Spend:** `$0` — no live model call and no provider request was made by this tick.

## The question

W2.4's row: *"The 5 s reply ceiling is a class, not a site."* `587a62d` fixed one site (a 5 s wall
under a 7.6 s demo `goals.plan`) and recorded the class as **not** closed, naming
`tests/test_runtime.py:428`, `tests/test_runtime_shutdown.py:48,63` as unchecked, and W2.3g added
`tests/test_runtime_local.py:131` as a fourth. Two things have to hold at every such site, and the
row only asked about the first:

1. **the ceiling sits above the operation's own cost** (a wall under the program reddens an idle box);
2. **an expired ceiling fails *as* the ceiling** — naming what was waited for — and never as the
   `StopIteration` a `next(...)` fallback raises, the `IndexError` from `[...][-1]` on an empty list,
   or a message-less `assert` on the next line.

## The answer

**Every predicate in the class was checked (nine sites, not four), and condition 2 failed at five of
them.** ~~five~~ **CORRECTED (tick W2.9, 2026-10-17): six.** The `response` site at
`test_runtime_shutdown.py:47` was recorded here as *named* and therefore passing; it was named but
**unreachable**, and the 0-second sweep below could not see it because that mutation skips the loop
entirely. A grep for the shape found more sites than the row named:

```
$ grep -rn "monotonic() *+ *[0-9]" tests/
tests/test_runtime_shutdown.py:48:        deadline=time.monotonic()+5
tests/test_runtime_shutdown.py:63:        deadline=time.monotonic()+5
tests/test_runtime.py:428:        limit=time.monotonic()+5
tests/test_runtime_apple.py:346:        limit = time.monotonic() + 20
tests/test_runtime_apple.py:404:            limit = time.monotonic() + 20
tests/test_runtime_planning.py:213:        limit = time.monotonic() + 5
tests/test_runtime_goals.py:151:        limit = time.monotonic() + 60
tests/test_runtime_local.py:94:        limit = time.monotonic() + 20
tests/test_runtime_local.py:131:        answered, limit = set(), time.monotonic() + 20
```

| site | waits on | ceiling | expiry produced (before) |
| --- | --- | --- | --- |
| `test_runtime.py:427` `until` | the runtime answering (subprocess) | 5 s | `pytest.fail('Runtime did not answer')` — named, ceiling unstated |
| `test_runtime_shutdown.py:47` `response` | a reply by id (subprocess) | 5 s | `pytest.fail('Response timed out')` — named, id unstated — ~~so condition 2 passed at this site~~ **CORRECTED (tick W2.9, 2026-10-17): condition 2 failed here too.** `rows.get(timeout=…)` raised `queue.Empty` *before* the named failure was reached, so a queue that stayed empty for the whole ceiling read as *the machine produced nothing* rather than as the ceiling expiring. Measured with the reader thread muted: before `E _queue.Empty`; after `E Failed: the reply to 'open' did not arrive within 5 s`, **0** `queue.Empty`/`StopIteration`/`IndexError` leaked. Fixed in `tests/test_runtime_shutdown.py` (catch `queue.Empty` → `break` to the named failure). This is the **sixth** failing site, not the fifth — see *The falsification*. |
| `test_runtime_shutdown.py:63` started loop | the shell turn's `started` file | 5 s | **message-less `assert` on a missing file** |
| `test_runtime_planning.py:210` `ask` | a reply by id (demo, no model) | 5 s | **`next(...)` → `StopIteration`** |
| `test_runtime_goals.py:144` `ask` | a reply by id (demo `goals.plan`) | 60 s | **`next(...)` → `StopIteration`** |
| `test_runtime_apple.py:343` `ask` | a reply by id (fake Apple helper) | 20 s | named, id unstated |
| `test_runtime_apple.py:398` `turn` | the auto build's `done` event | 20 s | **message-less `assert`, then `[-1]`/`next()`** |
| `test_runtime_local.py:91` `ask` | a reply by id (fake llama server) | 20 s | named, id unstated |
| `test_runtime_local.py:131` loop | the auto build's `done` event | 20 s | **message-less `assert`, then `[-1]`/`next()`** |

**Condition 1 — checked, no ceiling sits under its program's measured cost.** Idle costs on this box,
each operation run alone three times:

| operation | measured (wall clock, 3 runs) | its ceiling |
| --- | --- | --- |
| `test_runtime.py::test_real_server_protocol_and_callbacks` | 2.23 / 1.66 / 1.38 s | 5 s |
| `test_runtime_local.py::test_an_auto_build_on_a_local_model…` | 3.59 / 2.33 / 2.42 s | 20 s |
| `tests/test_runtime_local.py`, whole file | 8.45 s | — |

The two 5 s ceilings were therefore **left at 5 s**: 5 s is above the 1.4–2.2 s they wait on, and no
reading anywhere has one of them expiring. Resizing them without such a reading is the "nudging until
green" the skill names. What would license a resize is stated under *what this does not show*.

**Condition 2 — fixed at all five failing sites**, by one shared definition, `tests/waiting.py`:
`reply(rows, ident, seconds)` is the single wait, `message(what, seconds)` is the single wording, and
the two inline loops (which must drain host requests while waiting) use `message` so their failure
reads the same. The failure message derives from the same variable the ceiling does, so a changed
ceiling cannot leave a lying message. Two build-output assertions that had been latent crashes now
name the product claim: `assert proposals and proposals[-1] == 'Start here.md', f'the build proposed
{proposals!r}'` — so a build that stops before proposing reads as the claim it is instead of as
`IndexError`.

## The falsification

Every ceiling put at **0 s** (`tests/waiting.py`'s reply limit, `seconds = 5 → 0` in `test_runtime.py`
and both `test_runtime_shutdown.py` sites, `seconds = 20 → 0` in `test_runtime_apple.py`, and
`set(), 20 → set(), 0` in `test_runtime_local.py`), the six files run, files restored from copies:

```
pytest rc=1
failures: 12
failures naming the ceiling: 12          (every one)
StopIteration/IndexError raised: 0       (the two grep hits are source-comment lines in tracebacks)
restored byte-for-byte: waiting.py=d4911eff  test_runtime.py=67c0cf36
  test_runtime_shutdown.py=60f799e1  test_runtime_planning.py=9b18cea2
  test_runtime_goals.py=7c1cf108  test_runtime_apple.py=78222b3c  test_runtime_local.py=1a56cc20
```

Script: `/tmp/wf-w24-falsify.py`; it prints one confirmation per mutation (a mutation that silently
does not apply is this lane's own recorded defect). Re-run:
`.venv/bin/python /tmp/wf-w24-falsify.py` from the harness root. Mutation log `/tmp/wf-w24-mutation.log`.

### The sweep's own hole (W2.9, 2026-10-17)

The 0-second sweep **is not the oracle for this class at every site**, and this is the reading that
establishes it. At `test_runtime_shutdown.py`'s `response`, `seconds = 0` makes
`while time.monotonic()<deadline` false on entry, so the loop is **skipped** and the named
`pytest.fail` is reached without ever calling `rows.get`. The sweep therefore read *green* at a site
whose real expiry produced `queue.Empty`. Both readings, measured on the same site:

| mutation | before the fix | after the fix |
| --- | --- | --- |
| all ceilings at 0 s (this probe's sweep) | named failure — **green**, loop skipped | named failure — **green**, loop skipped |
| the reader thread muted, ceiling left at 5 s | `E _queue.Empty` (rc=1) | `E Failed: the reply to 'open' did not arrive within 5 s` (rc=1) |

So the second row is the mutation a *wait* needs, and the leak pattern the sweep greps for must name
**three** shapes, not two: `StopIteration`, `IndexError`, and `queue.Empty`. Re-run, from the harness
root, with the reader muted at `tests/test_runtime_shutdown.py:44`:

```
.venv/bin/python -m pytest -q --tb=line tests/test_runtime_shutdown.py -k eof
```

`queue.Empty` was the only site of this shape in `tests/` without a `except queue.Empty` beside it
(`grep -rn "\.get(timeout" tests/` → `test_runtime_shutdown.py:53` (the hole) and
`test_runtime.py:432`, which already catches it and continues to its named failure); the other four
ceiling sites reach `waiting.message(...)` through a plain assert or `waiting.reply`, so a queue is
not involved. **What this leaves undecided:** whether a *fourth* leak shape exists that neither this
grep nor the sweep produces — the enumeration is by observed failure type, not by proof, and the
next such site must be found the same way (mutate the input the wait actually blocks on).

## What this does not show

- **It does not reproduce W2.3g's failure, and it does not support W2.3g's attribution of it.**
  W2.3g's reading was `IndexError` at the proposal-path index. That requires a `done` event to have
  arrived with no proposals behind it — i.e. **a build that stopped early, not an expired ceiling**;
  an expired ceiling would have raised the loop's own assert first, and the idle cost here is 2.4 s
  against a 20 s wall. Six concurrent copies of `tests/test_runtime_local.py` were run as a load probe
  at 03:13:58Z: **6/6 rc=0**, so contention at that level did not reproduce it. Its true trigger is
  **unreproduced**, and the W2.4 queue row's sentence "hard-codes a 20 s wall whose `[...][-1]` raises
  `IndexError`" is corrected in the state file: the wall was not the mechanism. What this tick *does*
  establish is that the next occurrence names the claim (`the build proposed []`) instead of raising.
- **No loaded-cost measurement.** The ceilings are justified against idle measurements only; the one
  recorded loaded datum in the lane's history is W2.3g's (a local auto build past 20 s under the full
  suite). A *stated workload* that would license resizing the two 5 s ceilings is the full engine
  suite on this box with those tests in it — not run here, because the suite reading at W2.3g took
  ~870 s under load, which is past a tick's ceiling.
- **No model chose anything.** Every wait here is a host/dispatch reply, a demo provider, or the fake
  llama / fake Apple helper. Nothing in this record says anything about a live provider.
