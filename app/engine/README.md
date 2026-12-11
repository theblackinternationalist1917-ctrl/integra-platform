# Decision Plane

A fast structured decision layer that sits **underneath** an agent loop, backed by
[TypeSafe](https://docs.typesafe.ai)'s Jev model.

- The reasoning LLM keeps open-ended cognition: planning, coding, synthesis, generation.
- Jev answers bounded atomic judgments — typed probabilities; workflow thresholds need task-specific evaluation.
- Ordinary code owns control flow and turns judgments into deterministic actions.

This is **not** another agent framework. It is a plane you drop under an agent you already
have, to move repeated bounded decisions out of the expensive reasoning loop.

---


The production **Integra runtime v2** now lives in `src/integra_runtime`, separate from the historical demo. Start it with `integra-engine` or `python runtime.py`. See [runtime configuration and protocol](docs/RUNTIME_V2.md) and [standalone packaging](docs/RUNTIME_PACKAGING.md). Both applications independently speak the same runtime contract; each product bundles its own engine.

## The one idea

**One state, sent once, judged many ways.** Jev ingests `state` once and evaluates every
question in parallel against it, so an extra *question* costs input tokens and barely any
latency, while an extra *request* costs a whole round trip and re-sends the state.

So the unit is an **agent event**, not a decision:

```
agent event
    -> project the state code already has
    -> collect every policy registered for that event
    -> union their questions into ONE battery
    -> ONE Jev request
    -> each policy reads the shared answers, pure code decides
```

Measured here on `jev-1.13.0` (see `docs/PLAN.md` for the full table):

| questions in one request | p50 latency (3 recorded repeats) | $ per judgment |
| --- | --- | --- |
| 1 | 294 ms | $0.0000161 |
| 25 | **221 ms** | **$0.0000015** |

Latency does not rise with question count in that live sample. Both latency and `$` are
recomputable from `traces/m0-batching.jsonl` with `bench/trace_report.py`; the fixture journal
separately preserves every request/response. Cost per judgment falls 10.5×.

---

## Quick start

```bash
python3 -m venv .venv && .venv/bin/python -m pip install -e '.[dev]'
.venv/bin/python -m pytest          # at least 1735 tests, no API key, no network needed
```

Tests replay recorded fixtures. To run anything live, put a key in `.env`
(gitignored, never overrides an explicit `export`):

```bash
cp .env.example .env    # then fill in TYPESAFE_API_KEY
```

```python
from decision_plane import default_plane, project_turn_start, TURN_START, FakeTransport

plane = default_plane(FakeTransport())   # deterministic synthetic answers (no model, no
                                         # fixture): no key, no network. from_env() goes live.
ev = plane.evaluate(TURN_START, project_turn_start(
    user_message="Make me a deck for the board meeting.",
    roster={
        "pptx-author": "Create new PowerPoint presentations",
        "docs-author": "Write and edit documents",
    },
    candidates=[{"id": "p1", "text": "Last quarter: revenue up 4%."}],
))
print(ev.only.summary())   # route=... skill=... escalate  [one request, 10 judgments]
```

`tests/test_docs.py` compiles this block and re-runs it against a capturing transport, so
the `10` above cannot drift from the wire.

---

## Layout

| path | what it is |
| --- | --- |
| `src/decision_plane/plane.py` | `Policy`, `DecisionPlane.register/evaluate`. **One request per event.** |
| `src/decision_plane/specs/` | The question batteries — `pre_turn.py`, `post_tool.py`, and the vault host's `vault_turn.py`, `before_write.py` |
| `src/decision_plane/policy.py` | Answers + facts -> `Decision`. Pure. Every threshold in `THRESHOLDS`. |
| `src/decision_plane/state.py` | State projection and the **budget guard** (64k / 32k limits) |
| `src/decision_plane/batch.py` | Budget check, wire conversion, the single `system_one()` call |
| `src/decision_plane/transport.py` | Live / Recording / Replay / Fake. Fixture rows carry a `kind`: absent = `ok`, `error` = a transport refusal, `refused` = never sent |
| `serve.py`, `src/decision_plane/wire.py`, `client.py` | The plane as a subprocess, the stdio contract (**one JSON line per request**), and the reference client. `tests/test_serve.py` asserts the server and the in-process plane decide identically on every recorded row |
| `src/decision_plane/hooks.py` | The policies the package ships, and their state projections — `pre_turn`/`post_tool`, plus `vault_turn`/`before_write` for a vault host |
| `src/decision_plane/trace.py` | One **append-only** JSONL row per call — state hash, questions, answers, decisions, tokens, latency, `$`. A policy whose `decide` raises after the request was answered still leaves a row (`error` set, `decisions` empty), so a paid call is never lost to a bug. `DecisionPlane(on_trace=...)` |
| `src/decision_plane/backends/` | A second judgement backend: any OpenAI-compatible endpoint, so a Jev key is not a prerequisite. Returns answer-shaped data so the same `validate_answers` boundary applies, never defaults a distribution, and declares no price. Labelled `unmeasured` on every trace row and wire line |
| `src/decision_plane/spike.py` | Live contract check + the batching curve |
| `src/decision_plane/adapters/hermes.py` | Read-only Hermes 0.15.x adapter: verifies the installed prompt seam and prepares one-line session guidance without importing or modifying Hermes |
| `bench/tasks.yaml`, `bench/run.py`, `bench/report.py` | 100-task M4 corpus, resumable live/fake/replay runner, and honest per-provider report |
| `bench/triage_*.py`, `bench/trace_report.py` | Failure-triage corpora/evaluation and reproducible M0 trace summary |
| `docs/PLAN.md` | **Full plan, findings, milestones. Read this before changing anything.** |

---

## Current state

**M0 through M3 are complete. M4's two-provider live benchmark is recorded twice, and both runs
return the following verdicts: the clean third pass is an EFFICIENCY WIN on both providers at equal quality (0.68 and 1.10 fewer model calls per task against a 0.63 spread, with the flat net cost and the worse p95 tail named as counterweights), the second reads INCONCLUSIVE/QUALITY WIN and the first EFFICIENCY WIN/LOSS. No pass resolves a quality effect on both providers; the floors that decide that are derived from the measured spread converted into tasks (F-032) — reported as one (honesty rule 3). Two review
rounds found the metric driving it was mis-defined twice over: it counted the plane reacting
correctly to genuinely failed calls, and then (corrected) counted recoveries the plane's own
verdict had justified. Corrected again, the rate falls several-fold, the verdicts stand on other
grounds — over the provider/task pairs both arms completed — and the residual is *consistent with*
one fixed policy bug awaiting a re-run, not proof that every case was that bug. M5's read-only
Hermes adapter is complete.**

| milestone | state |
| --- | --- |
| M0 de-risk: contract, batching curve, triage gate | **done** — results in `docs/PLAN.md` |
| M1 core plane | **done** — `trace.py` records one append-only row per call behind `DecisionPlane(on_trace=...)` (at least 1735 tests) |
| M2 agent loop + two providers | **done** — `demo_agent` ReAct loop with a `plane=` seam, one provider boundary carrying two vendors of record, a nine-tool registry, and the inline adapter |
| M3 tool-result event wired into a loop | **done** — every tool result gets one `post_tool()` judgment *until the recovery budget is spent* (past it the plane is not consulted at all), and *loop code* executes the recovery: `retry_same` re-runs the tool in code with no model turn, the actions needing information code cannot invent are handed back as one directive line, and `ask_user`/`abort` stop the run |
| M4 benchmark | **done three times; the clean third pass is an EFFICIENCY WIN on both providers at equal quality — fewer model calls per task, no cheaper, worse tail — and no pass resolves a quality effect on both (F-032).** 100 labelled tasks × two arms × `qwen3.8-max` and `glm-5.3`, 200 live rows per provider. The **first pass** (`m4-report-firstpass.md`) is unstamped and ran under a policy edited six minutes after its runners started. The **stamped re-run** (`m4-report.md`, rows at `eee47cb`) ran under the shipped policy but into a degraded upstream at 48% / 63% run errors, so only its *direction* is usable. Consistent across all four provider×run combinations: plane-on cuts LLM calls/task (2.88→2.19, 3.08→1.98, 1.86→1.62, 1.57→1.35) and drives spurious tool load to **0%**. **The unnecessary-recovery metric was mis-defined twice and is now joined to the plane's own verdict, and the verdict is computed only over the provider/task pairs both arms completed** (Q26, `R-001`–`R-003`) — see below for what the corrected numbers say |
| M5 Hermes adapter | **done** — read-only integration verified against `hermes-agent` 0.15.2 at `~/hermes-env` |

**Known limitations**

- **The unnecessary-recovery metric counted the plane working — twice — and is now joined to
  the plane's own verdict.** The first definition flagged any non-accept recovery on a task whose
  designated tool was not *rigged* to fail; 25 of its 33 flagged recoveries followed a call with
  `ok=False` (the plane reacting to a real failure, scored against it). Conditioning on
  `tool_call.ok` fixed those and left **eight** — of which `task-026` (`R-001`) was not
  unnecessary either: a wrong `read_file` came back `ok=true`, the plane judged it `contradicts`
  and escalated, then `write_file` succeeded, which is the plane working. The metric now joins
  each call to the `Recovery` row the plane wrote about it and counts a recovery as unnecessary
  only where the plane's **own verdict** was `satisfies` and the call succeeded. The rates are
  **3.3%** plane-on for `glm-5.3` in both runs, 3.3% for `qwen3.8-max` in the stamped re-run and
  **13.3%** for `qwen3.8-max` in the first pass, against 0.0% plane-off everywhere.
- **That residual is the Q23 path, and neither committed artifact contains the Q23 fix.** The
  corrected metric flags only `satisfies`-verdict recoveries on successful calls — `task-019`
  fired it on all four provider×run combinations — and `04b6219` (Q23) landed after every row in
  both artifacts was recorded. So the honest statement is that the residual is *consistent with*
  that one policy bug and that **no committed report can say it goes to zero**; a re-run can
  (Q24). The earlier claim here, that *every* residual case was one policy bug, was wrong: it
  generalised from the Q23 example to eight cases that do not share its path, and `R-001`
  produced `task-026` as the counter-example.
- **The quality metrics move more between two passes than the plane moves them.** Same code, same
  100 tasks, run twice per provider:

  | plane-off → plane-on | glm pass 1 | glm pass 2 | qwen pass 1 | qwen pass 2 |
  | --- | --- | --- | --- | --- |
  | task success rate (whole arm) | 79→84 | 47→47 | 75→79 | 33→32 |
 | task success rate (matched pairs — the population the verdict uses) | +2.3 | 0.0 | −2.5 | −2.7 |
  | success with irrelevant context | 85.3→82.4 | 47.1→41.2 | 73.5→**76.5** | 26.5→20.6 |
  | spurious tool load rate | 10→**0** | 10→**0** | 10→**0** | 20→**0** |
  | LLM calls / task | 2.88→2.19 | 1.86→1.62 | 3.08→1.98 | 1.57→1.35 |
  | unnecessary recovery on healthy tools | 0.0→3.3 | 0.0→3.3 | 0.0→13.3 | 0.0→3.3 |
  | run error rate (any source) | 13→14 | 48→49 | 18→**14** | 63→63 |

  ### How big a difference has to be before it counts

A metric counts as moved only if its matched-pair delta exceeds the **run-to-run spread of that same
delta between two passes of identical code** — measured, not assumed, and derived in
`ops/probes/2026-09-18-verdict-population.md`. Those spreads run from 0.0 points (run errors, plane
failures) to 10.8 points (the irrelevant-context slice); task success is 2.3 and model calls per task
is 0.6. The rule is applied symmetrically, so a spread wide enough to excuse a loss is also wide
enough to excuse a win, and every move below the spread is printed as unresolved with the yardstick
beside it. Implemented in `bench/report.py` (`SPREAD_POINTS`, `REQUIRED_TASKS`, `_outcome`). **The floors are workload-based:** each spread is
converted into tasks at the metric's own denominator and floored at two (a spread smaller than one task cannot be told from zero), giving
2 tasks for the small slices and 3-6 for the large ones. At the stated workload of 1000 runs per day the same slices hold ten times those
denominators, where one task is 0.10-1.00 points instead of 1.0-16.7, and a 5-point effect at two sigma becomes decidable in
150-1450 runs per arm — hours to under two days of traffic. The benchmark's small slices are the underpowered part, not the mechanism.

**F-031 is closed** (`30ab248`, docs `656ae39`). The gap this section used to record was real: the
efficiency branch tested net cost and p50 latency, and with a flat-rate provider net cost is 0.0 on
both arms, so the branch could not fire and a pass at equal quality with fewer calls read
INCONCLUSIVE rather than a win. The branch now rests on the call saving — the largest effect the
project has — and the figure it prints is derived from the same two cells the table prints, so the
reader can do the subtraction themselves.

Two passes of identical code differ by **32 points** on task success in the same arm (whole-arm), and the
  irrelevant-context slice's sign **flips** between passes (qwen pass 1 favours the plane by 3.0).
  What holds in all four passes is the efficiency reading — spurious tool load goes to **0.0%**
  every time, calls per task fall every time, and the recovery residual is 0.0%→3.3% except in one
  pass — while the quality differences are the same order of magnitude as the run-to-run spread of
  the baseline. The LOSS verdict stands as recorded, on the run that was scored and under its own
  matched-pair caveat; what this table forbids is quoting its **effect sizes** (5.9 points on the
  slice, 13.3% on one recovery reading) as though the plane were shown to cause them. It also says
  what to do next. A threshold refit is **not** justified: the unnecessary-recovery numerator is
  1–4 cases over 100 tasks, so fitting a threshold to it would be fitting provider variance. The
  cheap step is a clean re-run against a healthy upstream (Q22/Q24) — pass 2's baselines were
  measured with 48–63% of runs erroring.
- **The clean re-run landed, and the quality picture is mixed, not lost.** `m4-r3` (400 rows,
  **99 and 91 of 100 matched pairs**, 3.8% run errors, the same `thresholds:6599ce499101`):

  | metric | glm off → on | qwen off → on |
  | --- | --- | --- |
  | task success rate (whole arm) | 91→**94** | 84→83 |
 | task success rate (matched pairs — the population the verdict uses) | +2.0 | −1.1 |
  | spurious tool load rate (whole arm) | 10→10 | 20→**10** |
  | success with irrelevant context | 91.2→91.2 | 88.2→**91.2** |
  | wrong tool with irrelevant context | 8.8→8.8 | 11.8→14.7 |
  | **unnecessary recovery on healthy tools** | 0.0→**0.0** | 0.0→**0.0** |
  | LLM calls / task | 3.28→**2.60** | 3.20→**2.17** |

  Two things follow. **The recovery residual is gone** — 0.0% on all four provider-runs, which is the
  re-run the README said could settle whether the Q23 path was the whole of it, and it was. And across
  three passes, read on the matched pairs the verdict actually uses, the *quality* reading is a small cost rather than a wash (task success: glm +2.3, 0.0, +2.0; qwen −2.5, −2.7, −1.1), while the *efficiency* reading is a call-count saving, not a cost saving: model calls per task fall 0.5–1.2 against a 0.6 point run-to-run spread, while net cost is unchanged (both arms are flat-rate) and the p95 tail is worse where the verdict names it (glm's clean pass, matched pairs: 26818→33194 ms; qwen's tail is *not* worse — 43929→40966 ms — so its verdict names the flat cost alone). The whole-arm numbers above are not the verdict's population and can differ in sign: qwen's first pass reads +4 there and −2.5 here
  against a *consistent* efficiency gain (calls/task down in all six provider-runs; spurious load 0% or
  halved). The verdicts read an efficiency win at equal quality in the clean pass and split in the earlier ones, and `F-027` explains why that is not yet the whole
  story: the glm verdict names a metric its own table shows equal, so it is not derivable from what a
  reader can see.
- **The plane could redirect a run without bound, and that is now capped (Q25).** On
  `task-039`, plane-off finished in 2 turns and 3.7s; plane-on spent all 8 turns, 14 tool calls,
  **126.7s** and 11× the tokens, and never finished — 12 consecutive redirects. `max_same_retries`
  bounds identical re-runs of one call and never bounded redirection across different calls.
  `DEFAULT_MAX_RECOVERIES = 3` now does; past it the plane stops being consulted and the run
  continues unguided, degrading toward plane-off rather than toward a stopped run.

- **The verdict no longer rests on an un-attributable artifact.** The first pass ran under a
  policy edited six minutes after its runners started and nothing in the file said so. Q19
  closed that: every row carries its revision, a `THRESHOLDS` hash and a *code-only* dirty flag,
  and `report.render` refuses an artifact spanning two code states. The stamped re-run under
  `eee47cb` **reproduces the LOSS on both providers**, so the finding is not an artefact of the
  stale policy — but that run hit a degraded upstream (48% / 63% errors, 97 and 126 rows of 200),
  so its absolute rates are not quotable. Direction is evidence there; magnitude is not.
- Live provider errors are **retained as failed runs** in both artifacts, never retried until a
  favourable sample appears. Q20 fixed the verdict logic, which previously checked quality
  regressions *before* whether the arms had seen different error rates. The verdict is now computed
  only over the **provider/task pairs both arms completed** (`R-001`): a pair either arm errored on
  is evidence for neither arm, so it is excluded and the exclusion is printed, rather than
  "explained" by an aggregate error rate. That matters most for the stamped re-run, where 49
  (`glm-5.3`) and 63 (`qwen3.8-max`) of 100 pairs never completed in both arms — its verdict rests
  on 51 and 37 matched pairs, so it is directional evidence and nothing more. The first pass
  completes 85 and 81 of 100, and on those matched pairs both providers still read worse plane-on.
  This replaced a 2% tolerance on float *rates*, which could not see *which* pair had errored: it
  credited an error on one arm as an explanation for a gap on the other, and equal counts over
  disjoint tasks read as matched evidence. Each report now stamps a hash of the renderer's own
  source (`R-003`) and prints the matched-pair count per provider.
  `bench/run.py --resume --retry-errors` reruns both arms of every affected
  pair **once upstream is healthy** — it was not healthy for the re-run — and the first-pass
  files must be preserved first, because availability is itself evidence.
- The sealed triage holdout remains 20 cases, so one case is 5 points. Three committed live
  repeats reproduce 80% acceptable and 60–65% exact recovery, with median/p95/max raw
  answer-signal spread of 0.01/0.05/0.11. Treat the range as evidence of direction, not a
  high-precision population estimate. The development corpus was expanded from 30 to 64
  cases; `h_clean_lint` was fixed using only those new development analogues.

The irrelevant-context slice was sharpened after [Tamara Tran's note on using Jev to score
and compact tool-call context](https://x.com/tamarajtran/status/2100694549362553153). This
MVP measures per-candidate keep/drop guidance while preserving the host's cached prompt
prefix; it does **not** claim to physically compact an entire transcript yet.

---

## Things that look wrong but are deliberate

Read this before "fixing" them.

**The token estimator has a `+280` constant.** It is not padding. A Jev request carries a
fixed overhead independent of content: 556 characters billed 383 tokens, an impossible 1.45
chars/token. Fitted on 34 live readings and checked on the 21 held-out ones, `actual ≈ 268 +
chars/4.83`. That formula is quoted as what the fit looked like, not as the guard: re-derived
against the recorded calls it runs up to ~50 tokens low inside the 556–3,109-character range
it was fitted over, and ~800 tokens low at the largest request recorded, so the shipped
estimator is deliberately more conservative than it. The first version of this file had no
intercept and under-read **every single live call**, by 55% at one question. A budget guard
that reads low is not a guard. `tests/test_budget_calibration.py` asserts the estimate never
falls below real billed usage — and asserts it on billed calls outside the span the
constants were fitted over, from a 91-character state to a 30,000-character one
(`tests/fixtures/estimator_range.json`, recorded live for exactly that reason). If Jev's
tokenizer changes, that is the test that fails.

**Fixtures store the request, not just the response.** Without it there is no way to check
the estimator against real usage, which is exactly how the bug above survived its own unit
tests. Every unit test used the estimator to check the estimator.

**`satisfies` has an `empty` option that looks redundant.** Without it, a correct empty
result (a `grep` that matched nothing) has nowhere to go: it does not *contain* what was
asked for, but it is not partial, unrelated, or an error either. Jev answers the question
as written, so the omission forced correct results into wrong boxes at 0.57 confidence.
The docs warn about this directly: *"include a no-match outcome when nothing may fit."*

**Failure diagnoses compete on margin, not absolute thresholds.** Jev ranked a rate-limit
failure as retry-unchanged-helps 0.58 with its nearest rival at 0.24 — right answer, leading
more than 2:1 — and a hard 0.60 cutoff filed it under "nothing fired". Absolute bars survive
only for the *safety* overrides, where a false negative is expensive — plus one low
floor on the leader's own confidence (0.35), so a wide margin among negligible values is
not read as a decision.

**Jev is never asked to parse an error.** `digest()` extracts exit code, exception type,
HTTP status, retry count and whether arguments changed; Jev judges only what those facts
*mean*. Passing raw text to `project_tool_result` raises, and so does a record missing any
`digest()` field: the boundary is the field set itself, not the presence of a `text` key,
because a bare `{"text": ...}` carries the prose and none of the facts (F-002,
`tests/test_hooks.py`). This split is the whole point — extraction is pattern matching,
significance is judgment.

**Speculative questions are sent and then ignored.** Gated questions always go in the
request and are only *read* when their premise holds. A second round trip costs ~100× what
asking speculatively does.

---

## Honesty rules for any result reported from here

These are not style preferences; the project's argument depends on them.

1. **Label provenance.** Benchmarked / verified shape / related precedent / our extension.
   `docs/PLAN.md` keeps these in separate columns. Carry a source's caveats with its number.
2. **Report latency and cost net**, charging the plane's own ~150 ms and spend against it.
3. **A cost win with a quality drop is a loss**, and is reported as one.
4. **Never evaluate against a baseline fitted on the same cases.** The regex baseline in
   `bench/triage_eval.py` scores 87% on the dev set it was written against and 45% on the
   held-out set. `--set dev` deliberately refuses to print a gate verdict.
5. **Do not tune on the held-out set.** It is evaluated once. If you tune against it, it is
   a dev set and there is nothing honest left to report.

---

## License

MIT.

For native Linux engine builds, shell isolation and CPU inference, see [Linux runtime packaging](docs/LINUX.md).
