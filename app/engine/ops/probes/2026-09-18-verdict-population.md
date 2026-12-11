# The verdict's population, and how big a difference has to be

Owner: operator session, 2026-09-18. Status: recorded; README corrected in the same commit.

## What was wrong

F-027 (fixed `4033223`) was that the verdict was computed over a subset the table did not print.
The fix prints **both** populations, which revealed a second, larger problem: the **whole-arm** table
and the **matched-pair** table disagree, sometimes in sign, and the prose in `README.md` was written
off the whole-arm table while the verdict uses matched pairs.

| metric | whole arm | matched pairs (the verdict's population) |
|---|---|---|
| glm r3 success with irrelevant context | 91.2 -> 91.2 (flat) | **93.9 -> 90.9 (-3.0)** |
| qwen r3 task success | 84 -> 83 (-1.0) | 90.1 -> 89.0 (-1.1) |
| qwen p1 task success | 75 -> 79 (**+4**) | 90.1 -> 87.7 (**-2.5**) |

qwen's first pass flips sign between the two populations. The matched population is the fair one:
the arms run different task sets otherwise, so a whole-arm delta compares different tasks.

## Measured run-to-run spread of the on-minus-off delta — two passes, *not* identical code

**Corrected 2026-09-18 (B-3).** This section previously called the two passes "identical code". They are not: the
first-pass artifacts carry **no code stamp at all** (`m4-glm.jsonl`/`m4-qwen.jsonl` rows have no `code` key, measured),
and the second ran at its own stamped revision under a policy edited six minutes after the first pass's runners
started. Their upstream error rates differed by an order of magnitude (13–18% against 48–63%). The floor therefore
conflates a policy change, provider availability and genuine run-to-run variance — from **n = 2**. It is left in place
because its direction is conservative (an inflated floor hides effects rather than inventing them), and every
`SPREAD_POINTS` value that rests on it is named in `bench/report.py`. A third, clean pass now exists (`m4-r3`).

Derived by rendering the four committed first/second-pass artifacts through `bench/report.py` and
reading the matched-pair tables (the population the verdict uses). Max of the two providers:

| metric | p1 delta | p2 delta | spread (points) |
|---|---|---|---|
| task success rate | +2.3 / -2.5 | 0.0 / -2.7 | **2.3** |
| success with irrelevant context | -3.5 / -7.4 | -12.6 / -18.2 | **10.8** |
| wrong tool with irrelevant context | +3.4 / +3.7 | 0.0 / +9.1 | **5.4** |
| wrong tool/skill rate | 0.0 / -1.2 | -2.0 / -8.1 | **6.9** |
| spurious tool load rate | -10.0 / -11.1 | -10.0 / -20.0 | **8.9** |
| unnecessary recovery on healthy tools | +3.3 / +13.8 | +3.3 / +3.7 | **10.1** |
| LLM calls / task | -0.9 / -1.2 | -0.5 / -0.6 | **0.6** |
| run error, plane failure, host failure | 0.0 | 0.0 | **0.0** |

## What survives, read on that population

- **Efficiency is resolved.** Calls/task fall in all six provider-passes (-0.5 to -1.2 against a
  0.6 spread). Spurious tool load falls in five of six (-10 to -20 points).
- **Quality is a small, mostly unresolved cost.** Task success: glm +2.3, 0.0, +2.0; qwen -2.5,
  -2.7, -1.1 — resolved as a regression only for qwen (both earlier passes exceed the 2.3 spread).
  The irrelevant-context slice: -3.5, -12.6, -3.0 and -7.4, -18.2, +3.3 — resolved as a regression
  in the two second passes, unresolved in the clean third.
- **The recovery defect is fixed:** 0.0 in all four third-pass arm-readings, from +13.8 in qwen's
  first pass.
- **The clean pass is the cleanest evidence and it is not a win:** glm pays 3.0 points on the slice
  for a 0.68 call/task saving; qwen pays 1.1 points of task success for 1.10 calls/task and 16.6
  points of spurious tool load.

**B-4 reconciliation.** This probe says the clean pass "is not a win" and the report generated from the same run
said QUALITY WIN. Both were committed. The guard added as F-032 settles it: a resolved move must be at least two tasks,
so the single-task spurious-tool difference no longer decides anything and the rendered verdict now reads
INCONCLUSIVE, agreeing with this probe.

**Attribution corrected (2026-09-18).** The paragraph above said the earlier review's finding came from the whole-arm
table. It did not: it came from direct row inspection of the recovery metric (25 of 33 flagged recoveries followed
`ok=False`), before the whole-arm/matched distinction existed. The finding was adopted, the metric changed twice, and
the defect now reads 0.0 across all four third-pass arm-readings. The substance stands; only the provenance was wrong,
and this repository treats provenance claims as findings.

**B-1/F-032.** The clean pass's only resolved-looking move was `qwen`'s spurious-tool rate, one task on a small

denominator. A point spread cannot gate a metric whose quantum exceeds it, which is why `_outcome` now also requires
at least two tasks.

## The workload the floors are based on (F-032)

The floors are not numbers picked by an operator. Each spread is converted into **tasks** at the metric's own
denominator — `spread_points * denominator / 100` — and floored at two, because a spread smaller than one task
cannot be distinguished from zero:

| metric | denominator @100 | one task | measured spread | floor |
|---|---:|---:|---:|---:|
| task success | 100 | 1.0 pt | 2.3 pt | **3 tasks** |
| success with irrelevant context | 33 | 3.0 pt | 10.8 pt | **4 tasks** |
| unnecessary recovery | 29 | 3.4 pt | 10.1 pt | **3 tasks** |
| wrong tool | 83 | 1.2 pt | 6.9 pt | **6 tasks** |
| spurious tool load | 10 | 10.0 pt | 8.9 pt | **2 tasks** (spread below one task, so the floor applies) |
| plane failures | — | — | 0.0 pt | **1 task** (no noise to beat) |

**Stated workload: 1000 runs per day.** At that scale these slices hold ten times these denominators, one task is
0.10-1.00 points instead of 1.0-16.7, and a 5-point effect at two sigma needs 150 runs per arm for task success,
about 440 for the irrelevant-context slice, 500 for recovery, 1450 for spurious tool load — under two days of
traffic for every metric. So the mechanism is sound; **the benchmark's 100 tasks and 6-33 task slices are the
underpowered part**, and the honest reading of every verdict below is bounded by that.

Applying the derived floors to the committed passes, **as the reports render them at HEAD** (each
report is re-derived from its own artifact by `tests/test_benchmark.py`): the clean third pass reads
**EFFICIENCY WIN at equal quality on both providers** — glm 0.68 and qwen 1.10 fewer model calls per
task against the 0.63 spread, with the flat net cost and, for glm, the worse p95 tail named as
counterweights; the second pass reads **INCONCLUSIVE** (glm) and **QUALITY WIN** (qwen, on spurious
tool load with two tasks moving); the first reads **EFFICIENCY WIN** (glm) and **LOSS** (qwen). No
pass resolves a quality effect on both providers; the only effect that resolves everywhere — model
calls per task — is what carries the clean pass, and it reaches the verdict because F-031 was fixed
at `30ab248`.

**Superseded reading, kept as history.** Until `30ab248` the efficiency branch tested net cost and
p50 only, so the clean pass printed *INCONCLUSIVE on both providers* and this paragraph ended "is not
yet expressible in a verdict (F-031)". That is exactly what F-031 recorded and why the branch was
rebuilt. The verdicts above are the rendered ones; nothing here is a re-measurement.
