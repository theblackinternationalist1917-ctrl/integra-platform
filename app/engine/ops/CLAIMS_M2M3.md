# Claim audit — M2/M3 (the demo host)

Same instrument as `ops/CLAIMS_M1.md`: attack **claims**, not diffs. The M2/M3 surface is
`src/demo_agent/{loop,providers,tools}.py` — 1,151 lines with **5 gate reviews and no audit
findings between them** — plus `decision_plane/adapters/inline.py`.

Two of these claims carry M4's validity rather than M2/M3's correctness: the **seam** ("`plane=None`
and `plane=<a DecisionPlane>` run *identical code*") is what makes the plane-on/plane-off comparison a
measurement of the plane rather than of two programs, and "the four wire requirements are enforced by
tests, not by comments" is the shape that has already failed three times in this project (the A-1
legacy branch, the F-014 floor, the F-017 read test — each a claim its own test could not see).

Scope: the demo host and its adapters, the tests that guard them, and the committed records. Read
anything; write nothing except the report. Read-only probes are in scope and welcome. **No live or
paid API calls** — the stub provider and the fixture transports only.

**Method, and the two shapes that pay.** Reproduce the claim, or falsify it with a concrete
reproduction. Then ask the second question, which is the one that has found every real defect in this
project so far: *does the test that guards this claim actually fail when the claim is broken?* Mutate
the enforcement, run the test, restore the file (hash-verified), and report which test caught it. A
green suite under a mutation is a finding, whatever the claim says.

## The claims

**C-101 · the seam runs identical code.** "`plane=None` and `plane=<a DecisionPlane>` run *identical
code* — the same prompt assembly, the same turn loop, the same tool dispatch, the same record. The
only difference is whether one `evaluate()` fires at turn start and one line is added to the system
prompt" (`loop.py` docstring, README M2 row, PLAN M2). *Falsify by:* driving both arms with identical
scripted responses and comparing the records; and blowing up a component of the plane path to see
whether the plane-off arm notices.

**C-102 · non-invasive by construction.** The one line goes at the **end** of the system prompt,
after the tool roster, so a host caching the prompt prefix keeps its cache; the roster stays
byte-identical between plane states (`loop.py:321`, `adapters/inline.py`). *Falsify by:* checking the
roster is byte-identical and that exactly one line is added — and by making it two.

**C-103 · "enforced by tests, not by comments" (the four wire requirements).** Each of the four is
claimed to have a test: `x-opencode-session` mandatory; a non-default `User-Agent`; `name` absent
from `role: "tool"` messages; `reasoning_content` echoed back on a tool-call assistant message
(`providers.py` header). *Falsify by:* removing each enforcement in turn and checking that a test
fails. Four removals, four verdicts.

**C-104 · M3's execution rule.** "Every tool result is followed by one `post_tool()` judgment, and
**loop code — never the model — executes the action it chose**: `retry_same` is re-run in the loop
with the same arguments and no extra model turn" (PLAN M3, README M3 row). *Falsify by:* counting the
provider's calls and the plane's calls in a run whose tool fails once and recovers — the retry must add
zero model turns — and by routing `retry_same` through the model instead of re-running it in code.

**C-105 · one directive line.** `retry_new_args`, `different_tool` and `escalate_model` are "executed
by adding one `[recovery=<action>]` directive line to the message the model reads next, since code
cannot invent arguments or name a better tool" (PLAN M3). *Falsify by:* checking the model sees
exactly one added line per directive-bearing recovery, and that a `retry_same` recovery adds none.

**C-106 · the stop actions stop.** "`ask_user` and `abort` stop the run and leave the policy's own
reasons in the record" (PLAN M3). *Falsify by:* checking `record.stopped` is set, that the reasons
survive, and that no further model turn is taken.

**C-107 · no vendor SDK in the package.** "There is deliberately no `anthropic` or `openai` import
anywhere in this package" (`providers.py`), and `decision_plane` must stay installable without one.
*Falsify by:* importing the package with the SDKs' names poisoned in `sys.modules`.

**C-108 · the hostile tools are hostile.** `tools.py`'s table names the failure shape each tool exists
to produce (`flaky_network` fails-then-succeeds unchanged; `rate_limited` 429; `read_missing_path`
ENOENT; `needs_credentials` 401; `broken_upstream` 500 config error). *Falsify by:* calling each and
comparing its `digest()` record against the shape claimed — and checking each is actually registered.

**C-109 · the plane's own call count.** Implied by C-101 ("one `evaluate()` fires at turn start") and
C-104 ("one `post_tool()` judgment per tool result"), and load-bearing for M4 because the plane's
calls are the cost the plane-on arm is charged for. *Falsify by:* counting the loop's plane calls per
event with a recording transport, then firing `evaluate()` twice and seeing whether anything notices.

## Results from the operator pass (codex was out of credits for the independent one)

- **C-101/C-102** — `test_plane_off_and_plane_on_are_the_same_code_path` and
  `test_the_plane_contributes_exactly_one_line_at_the_end_of_the_prompt` exist and are load-bearing
  for the line count: making the guidance two lines fails the second test. Making `evaluate()` fire
  twice at turn start is **not** caught — see C-109 / **F-021**.
- **C-103 — REPRODUCED, four for four.** Each enforcement was removed in turn and each removal failed
  a test that names it: `x-opencode-session` and the `User-Agent` both fail
  `test_session_header_and_non_default_user_agent_are_sent`; dropping the `name` strip fails
  `test_the_payload_actually_sent_has_no_name_on_tool_messages`; dropping the `reasoning_content`
  echo fails `test_reasoning_content_is_echoed_back_on_a_tool_call_turn`. This is the strongest form
  of the claim — the one that has failed three times elsewhere — and here it holds.
- **C-104 — REPRODUCED and measured.** In a run where `fetch` fails once and recovers:
  `{"turn_start": 1, "post_tool": 2}` plane calls, 2 tool attempts, 2 model calls. The retry adds
  zero model turns. Routing `retry_same` to the model instead of re-running it in code fails
  `test_retry_same_is_re_run_in_code_and_costs_no_model_turn`.
- **C-107 — REPRODUCED.** With `openai` and `anthropic` replaced in `sys.modules` by objects that
  raise on any attribute access, `demo_agent.providers`, `demo_agent.loop`, `decision_plane` and
  `decision_plane.adapters.inline` all import. No vendor SDK is touched on the import path.
- **C-108 — REPRODUCED, with one correction.** Six of the seven hostile shapes match the table, and
  the important one matches exactly: `search` reports `is_empty=True` with a non-zero exit code, i.e.
  a correct empty result, not a failure. `broken_upstream` produces **503**, not the 500 the table
  claimed — corrected, and the semantic difference is worth knowing, since 503 reads as retryable
  while the tool exists to prove that retrying it is waste. The table also named *implementations*
  while the registry registers them under ordinary names (`fetch` → `FlakyNetwork`, `open_doc` →
  `read_missing_path`, …); that mapping is now in the module docstring. See **F-022**.
- **C-109 — FALSIFIED.** Firing `evaluate()` twice at turn start leaves all **335** tests green.
  **F-021**, fixed.
- **C-106 — REPRODUCED.** `ask_user` and `abort` are guarded hard: refusing to record the stop fails
  `test_ask_user_stops_the_run_instead_of_asking_the_model_again`,
  `test_a_stop_ends_the_rest_of_the_tool_call_batch` and `test_abort_from_the_plane_stops_the_run_too`,
  and the tests assert both halves — `record.stopped` carries the policy's action, and the provider
  is not asked again (`len(provider.calls) == 1`).
- **C-105 — HALF FALSIFIED.** Making the directive **two lines** left all 428 tests green: the tests
  assert the line is *present*, never how many were added. **F-024**, fixed by pinning the count.
  The presence half is well guarded (`test_every_handed_back_action_has_a_directive` and the three
  action-specific tests).
