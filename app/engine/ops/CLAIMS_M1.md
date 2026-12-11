# Claim audit — the M1 core

You are auditing **claims, not a diff.** The M4/M5 code has had eight gated review rounds and a
dedicated external audit; the M1 core has had essentially none (1 review across `policy.py`,
`batch.py`, `state.py`, `questions.py`, `tools.py` — ~1,234 lines). Every number this project
reports is derived from these modules, so a defect here moves results silently.

**Scope:** `src/decision_plane/{policy,batch,state,questions,plane,trace,transport,hooks}.py`,
`src/demo_agent/tools.py`, and the tests that guard them. Read anything; write nothing except
your report. Read-only probes are in scope and welcome (`PYTHONPATH=src .venv/bin/python -c …`,
`.venv/bin/python -m pytest`, `git log/show`). **No live or paid API calls** — fixture/replay
paths only. Do not modify, stage or commit anything.

**Method.** For each claim: reproduce it, or falsify it with a concrete reproduction (command,
input, output). A claim that survives must still say what you tried. The most valuable finding
is a claim whose *test* does not exercise the case it claims to guard — that is how a
verdict-changing hole in `bench/report.py` survived seven rounds of review: the legacy test
popped the very field that would have tripped it. Look for that pattern deliberately.

**Report** (write to the path given on the command line):

```
# Claim audit — M1 core
audited: <files>  |  suite: <real pytest result>

## Claims falsified
### C-00N · <the claim, quoted> — FALSIFIED
- where: `path:line`
- claim as written: "<quote, with its source: README/PLAN/docstring/test name>"
- evidence: <the command and its actual output>
- why it matters: <what a reader would wrongly believe>
- minimal fix: <the smallest change that restores the claim>

## Claims reproduced, with what was tried
### C-00N · <claim> — REPRODUCED
- evidence: <command + output>

## Claims not decided
- <claim>: what would be needed to decide it.

## Verified
- the suite result, and anything else you actually ran.
```

## The claims

**C-001 · `plane.py` — one request per event.** "Unions every registered policy's questions for
an event into **one** battery, fires **one** request, hands each policy the shared answers"
(README:84, PLAN:156). *Falsify by:* registering two policies on one event and counting
transport calls; checking that a duplicate question id across policies raises rather than
silently merging or overwriting.

**C-002 · `batch.py` — the single call and its accounting.** "Validate budget, convert specs to
wire form, issue **one** `system_one()`, normalize the response, account tokens/latency/$"
(PLAN:157). *Falsify by:* comparing the accounted tokens/latency/$ against what the transport
actually returned and billed; checking the accounting when the response is malformed, empty, or
carries more choices than asked for.

**C-003 · `batch.py` / README table — the batching curve.** "Cost per judgment falls 10.5×"
(1 → 25 questions) and the p50 latencies in the README table. *Falsify by:* recomputing both
from the committed `traces/m0-batching.jsonl` with `bench/trace_report.py` and comparing against
the README's numbers — the README claims they are recomputable, so a mismatch is the finding.

**C-004 · the token estimator.** `actual ≈ 268 + chars/4.83`, fitted on 55 live readings, and
`tests/test_budget_calibration.py` "asserts the estimate never falls below real billed usage"
(README:192). *Falsify by:* testing the assertion against the recorded fixtures' real `usage`
for shapes the fit never saw — very short requests, a single question, a very long instruction —
and checking the claimed direction (never below, i.e. an over-estimate is allowed, an
under-estimate is not).

**C-005 · `state.py` — the budget guard.** "Enforces the 64k/32k budget and **fails loudly**,
never silently truncates. This is where context rot is prevented" (PLAN:154). *Falsify by:*
constructing states at, just under, and just over each limit and checking that over-limit
*raises* rather than truncating, and that the projection does not silently drop required paths.

**C-006 · `questions.py` — specs are pure data, and gates work.** "Pure data — no vendor
coupling in a spec" and "Gated questions always go in the request and are only *read* when
their premise holds" (README:164, PLAN:155). *Falsify by:* checking that a gated question whose
premise fails is not read by a policy while still being sent; checking that a spec cannot smuggle
a callable/vendor object through its fields.

**C-007 · `policy.py` — pure, all thresholds in one dict.** "Pure functions … **All thresholds in
one `THRESHOLDS` dict** … No LLM, fully unit-testable" (PLAN:158). *Falsify by:* grepping for
numeric literals used as decision boundaries outside `THRESHOLDS`; checking purity (no I/O, no
time, no randomness) by inspection and by calling every `decide` twice with equal inputs.

**C-008 · `policy.py` — the margin rule.** "Failure diagnoses compete on margin, not absolute
thresholds … Absolute bars survive only for the *safety* overrides" (README:151). *Falsify by:*
finding a diagnosis decided by an absolute bar that is not a safety override — or a margin rule
whose margin is not actually a margin (e.g. compared against a constant rather than the rival's
value).

**C-009 · `policy.py` — the two fitted changes.** Q16 accepts a clean exit (exit 0, no exception,
no HTTP failure) at diffuse confidence; Q23 stops `needs_more_info` from vetoing a `satisfies`
verdict. Both were *fitted on dev cases* and neither touched the sealed holdout (rules 4 and 5)
-- but that shorthand hid a real distinction: Q23 came out of M4 `task-019` across all four
provider×run combinations, i.e. the *benchmark* corpus, not a dev case.
*Falsify by:* checking the code and the tests for anything derived from the holdout corpus, and
checking the Q16 escape hatch cannot accept a call that actually failed (non-zero exit, an
exception, an HTTP error) — the truth of "a clean exit is deterministic evidence the tool ran".

**C-010 · `tools.py` + `hooks.py` — the digest boundary.** "Jev is never asked to *parse* an
error. `digest()` extracts exit code, exception type, HTTP status, retry count and whether
arguments changed … Passing raw text to `project_tool_result` raises, and so does a record
missing any `digest()` field: the boundary is the field set itself, not the presence of a `text`
key, because a bare `{"text": …}` carries the prose and none of the facts" (README:156, F-002).
*Falsify by:* passing a bare `{"text": …}`, a record missing each field in turn, and a record
whose fields are present but of the wrong type — each must raise, and nothing may reach the
transport.
