# AUDIT FINDINGS — the build lane's worklist

> **The build lane reads this FIRST every tick and fixes every `OPEN` item before starting
> new queue work.** Findings are written by the audit lane and are stable: ids are never
> renumbered, never reused, and a fixed finding is marked `FIXED <sha>` rather than deleted.

Status values: `OPEN` · `FIXED <sha>` · `WITHDRAWN <reason>` · `ACCEPTED` (deliberate, with
the plan section that says so).

**The summary table above is the ONE place status lives.** The detail sections carry no
status token, on purpose: in the first tick the table said `FIXED deea780` while the detail
heading still said `OPEN`, and a builder that trusted the detail would have redone the work.
When you change a status, change the table. If a status and the code disagree, the code wins
and the table is wrong.

Severity: `high` = a stated result is not reproducible or a milestone claim is false;
`medium` = gap between claim and artifact, or a test that cannot fail;
`low` = hygiene, naming, doc drift.

Source: audit `a8a20ec` (`gpt-5.6-sol`, whole tree, 13 commits, 410 s, verdict
`SIGNIFICANT`). Every finding below was **re-checked by the audit lane before entry** — the
verification column is what we reproduced ourselves, not what the auditor asserted.

Source: audit `280bda5` (`gpt-5.6-sol`, `a8a20ec..HEAD`, 7 commits, 280 s, rc 0, verdict
`SIGNIFICANT`). F-002/F-003/F-004/F-005 re-confirmed; F-001 and F-006 re-verified as fixed;
F-007 and F-008 are new. The auditor's F-007 was entered at **low**, not the medium it
claimed — the reasoning is in the finding.

Source: audit `49a2dd8` (`gpt-5.6-sol`, `280bda5..HEAD`, 9 commits, 410 s, rc 0, verdict
`SIGNIFICANT`, dirty=no). F-004 came back: the auditor re-tested the extracted lease library
and found two interleavings the concurrency test does not force. Both were reproduced here
independently, by driving `ops/lease.sh` itself, before the table was changed. F-005, F-007
and F-008 were re-confirmed unchanged; F-001, F-002, F-003 and F-006 were re-checked and
still hold. No new id was needed this time — every finding the auditor raised was a re-test
of an existing one.

Source: audit `4cae6f1` (`gpt-5.6-sol`, `49a2dd8..HEAD`, 4 commits, 590 s, rc 0, verdict
`SIGNIFICANT`, dirty=no). Three new ids came out of it — F-009 (stale lease description in
the standing instructions), F-010 (a build-log completion time that was in the future when
committed) and F-011 (Q15–Q17 still labelled `[BLOCKED]` against a blocker table that says
they are unblocked); each was re-derived here before entry, and the second and third were
raised by the audit lane rather than by the auditor (F-011 also carried by the unaccounted
`audit-4da4729.md` report, whose text is still not a source). **F-004 went back to `OPEN`**:
the auditor produced a *three*-contender interleaving in which two contenders both return
successful acquisition, and it reproduced here in full — the two interleavings the previous
fix targeted are genuinely closed and pinned, the hand-back window the fix itself
acknowledged as a residual is not. F-005, F-007 and F-008 were re-confirmed unchanged by
measurement; F-001, F-002, F-003 and F-006 were re-checked and still hold.

Source: audit `d75780d` (`gpt-5.6-sol`, `4cae6f1..HEAD`, 6 commits, 305 s, rc 0, verdict
`MINOR`, dirty=yes — untracked-file dirt only, see the tick log in `ops/AUDIT_STATE.md`). One
new id from it — F-012, the README quick start calling a synthetic transport "fixture replay",
entered at low after the transport's code and the block's real output were both re-read here
(the auditor's cited console line is **not** what the block prints; the finding records exactly
what did reproduce). Its two other reports — F-010 and F-011 — were true of the snapshot but
are fixed at `f313492`, committed two minutes after the snapshot, so they needed no new id;
both fixes were re-read here rather than taken on the commit message. A second id, F-013, was
raised by this lane and not by the auditor: a completed tick's `ops/BUILD_LOG.md` row was
**replaced** rather than appended. F-004 was re-verified as genuinely fixed by running
`ops/lease_test.sh` here (`rc=0`, `ALL PROPERTIES HOLD`); F-005, F-007, F-008 and F-009 were
re-confirmed by measuring their own evidence; F-001, F-002, F-003 and F-006 were re-checked and
still hold.

Source: **audit `15014f9` did not run** — pre-step `rc=1` after **2 s**: codex returned its usage
limit verbatim ("try again at 6:21 AM") into `ops/findings/audit-15014f9.jsonl` and
`ops/findings/audit-15014f9.md` is a four-line `FAILED TO PRODUCE A REPORT`. So the range
`d75780d..15014f9` (**69 commits**) stays unaudited; this is **"auditor unavailable"**, never a
clean audit and never a broken lane, and no id was raised *by* the auditor this tick — there is
nothing of its own to verify. The suite at HEAD is **429 passed, 0 failed** (this lane's own run,
3.76 s, keyless and offline), recorded because a failed audit must not hide the suite's state.
F-025 was raised by **this lane** and is the only `OPEN` finding. Every earlier finding was
re-checked for currency: F-001…F-024 all read `FIXED` in the table, with **0** `OPEN` rows before
this entry.

Source: **audit `84adcd3` did not run either** — pre-step `rc=1` after **378 s**. This was not a
2-second refusal: codex worked the range for six minutes (counted the fixture entries, ran
`pytest`, re-rendered both M4 reports, re-derived a verdict with the report's own `_success`) and
then died on the usage limit — `item_41` / `turn.failed`: *"You've hit your usage limit … try
again at **Sep 20th, 2026 10:47 AM**"* — so `ops/findings/audit-84adcd3.md` is a four-line
`FAILED TO PRODUCE A REPORT` and the range `d75780d..84adcd3` (**80 commits**) stays unaudited.
**Auditor unavailable**, never a clean audit and never a broken lane. A run that produced no report
is not a source for any id: its transcript *asserts* two gaps, and both were instead re-derived by
**this lane** from its own measurements (F-028, F-029), on the same footing as F-013/F-025/F-026 —
so no entry below rests on the failed run's say-so. The suite at HEAD is **430 passed, 0 failed
(3.3 s)**, this lane's own keyless offline run, recorded because a failed audit must not hide the
suite's state. **F-027 was re-checked and is still reproducible** (note appended to its detail).

Source: **audit `656ae39` did not run either** — pre-step `rc=1` after **3 s**: a pure refusal, not
a worked range. `ops/findings/audit-656ae39.jsonl` holds one `thread.started`, one `turn.started`,
then `error`/`turn.failed` carrying codex's message verbatim (*"You've hit your usage limit …
try again at **Sep 20th, 2026 10:47 AM**"*), and `ops/findings/audit-656ae39.md` is the four-line
`FAILED TO PRODUCE A REPORT`. So the range `d75780d..656ae39` (**101 commits**, up from 80) stays
unaudited, this is **"auditor unavailable"** — never a clean audit and never a broken lane — and a
3-second refusal asserts nothing, so **no id comes from it**: there is no assertion of its own to
verify or downgrade. The suite at HEAD is **433 passed, 0 failed (6.86 s)**, this lane's own run,
keyless (`TYPESAFE_API_KEY` and `OPENCODE_GO_API_KEY` both absent from this process's environment)
and offline, recorded because a failed audit must not hide the suite's state. The table held **0
`OPEN` rows** before this entry (F-001…F-035 all `FIXED`), so there was no open finding to
re-check; the newest `FIXED` entries were spot-checked for currency instead — F-032's guard is
real at `bench/report.py:464-478`, F-031's efficiency branch at `:493-504`, F-033's headline at
`README.md:103`, and every sha the recent rows cite resolves (`git cat-file -e`).

| id | sev | status | one line |
| --- | --- | --- | --- |
| F-001 | high | FIXED deea780 | M0 latency spread and the 80% triage run are not reproducible from committed evidence |
| F-002 | medium | FIXED 8535e96 | `project_tool_result` accepts raw text; the code-extracts/Jev-judges boundary is unenforced |
| F-003 | medium | FIXED a610aab | A replay is now exercised, but nothing pins replay determinism, and no test asserts the gated questions were *sent* |
| F-004 | medium | FIXED a240711 | Lease is one file claimed with a single atomic `ln` and every mutation of it now runs under a mutation guard, so a contender mid-check-then-act refuses rivals instead of racing them |
| F-005 | low | FIXED 243668a | README quick start did not compile and misstated the battery size |
| F-006 | low | FIXED deea780 | README and PLAN say "M1 onward not started" while their own tables say M1 is mostly done |
| F-007 | low | FIXED 28b3be6 | A call the transport answered leaves no trace row if a policy's `decide` raises |
| F-008 | low | FIXED 243668a | The batching table printed latency figures no committed artifact backs; the caveat sat in the paragraph below it |
| F-009 | low | FIXED 243668a | The standing audit instructions still describe the retired directory lease, so the documented BUSY check can never fire |
| F-010 | low | FIXED 618403c | `ops/BUILD_LOG.md` records timing cells written ahead of the event — five rows, and a test now refuses a sixth |
| F-011 | low | FIXED f313492 | Q15–Q17 are still labelled `[BLOCKED]` in the queue while the blocker table says they are unblocked |
| F-012 | low | FIXED 09c2d9b | The README quick start calls `FakeTransport()` a fixture replay; that transport is synthetic and never opens a fixture |
| F-013 | medium | FIXED 09c2d9b | A completed tick's `ops/BUILD_LOG.md` timing row was overwritten by the next tick instead of appended, so the append-only record lost the `a240711` tick |
| F-014 | medium | FIXED 1bbcf09 | The diagnosis rule is a margin *and* a 0.35 floor, while three places said absolute bars survive only for the safety overrides — and deleting the floor left the suite green |
| F-015 | medium | FIXED 03792b3 | `normalize()` accepts an empty answer set, an unasked answer id and a choice outside the criteria as a successful batch; a malformed but billed response raises after `send()` with no result object, so its tokens and latency leave accounting |
| F-016 | medium | FIXED 790ed9c | README says the estimator was fitted on 55 live readings; the fit used 34 and checked on 21, and the quoted formula predicts 1,128 tokens for the longest recorded request where 1,424 were billed |
| F-017 | medium | FIXED c548e4e | The gating test does not test reads — it asserts the final decision only, so an implementation that eagerly read and discarded every gated answer would stay green; and a `QuestionSpec` accepts a callable that `to_wire` then carries toward transport |
| F-018 | low | FIXED 1bbcf09 | "All thresholds in one `THRESHOLDS` dict" is narrower than that: `exit_code == 0` and `http_status < 400` are decision boundaries outside it |
| F-019 | medium | FIXED 132a491 | Q16's escape hatch accepts a call the host calls failed: `exit_code == 0` with a non-empty `stderr` is accepted at diffuse confidence, indistinguishable from a clean exit |
| F-020 | medium | FIXED 132a491 | The digest boundary checks that fields are *present*, never that they are the right *type*; a hand-built record with `retry_count="many"` reaches transport |
| F-021 | medium | FIXED e92edc6 | The loop's own plane call count is unpinned: firing `evaluate()` twice at turn start left all 335 tests green, while M4 charges the plane-on arm for exactly those calls |
| F-022 | low | FIXED f6bc2ca | `tools.py`'s hostile-tool table claimed `broken_upstream` produces 500 (it produces 503) and named implementations rather than the registry names a reader will look for |
| F-023 | high | FIXED f1b5991 | The sealed-holdout triage gate could not be replayed against the current code — the fixtures are re-recorded live and the gate re-run: PASS on all three passes, the published table reproduced exactly |
| F-024 | medium | FIXED f1b5991 | A `[recovery=…]` directive could be made **two** lines with all 428 tests green — the tests assert the line is present, never how many were added |
| F-025 | medium | FIXED 50b8f21 | The M4 verdict's quality effect sizes are within run-to-run variance: two passes of identical code differ by 32 points on task success and the irrelevant-context slice flips sign, so no threshold refit is justified |
| F-026 | low | FIXED 058a824 | The summary table's F-020 row lost its one-liner to F-021's row at `79eb6ee` — one finding unreadable, another reading as its neighbour's — filed by the lane as F-025, renamed here because this session had already used that id |
| F-027 | high | FIXED 4033223 | The report's verdict was not derivable from its own table: it compared counts over a subset the table did not display, so the clean third pass was filed as LOSS while its visible table read flat-to-positive — the subset is now printed beside it (the magnitude/noise half is queued as Q29, the operator's call) |
| F-028 | low | FIXED 9b086c4 | README's M3 row and PLAN's M3 text said *every* tool result gets one `post_tool()` judgment, unqualified, while the loop stops consulting the plane entirely once the recovery budget is spent |
| F-029 | low | FIXED 9b086c4 | `docs/PLAN.md`'s file table said `tests/fixtures/` holds 55 recorded requests+responses; the four fixture files hold 178 unique entries |
| F-030 | medium | FIXED 6d9f768 | The M4 quality prose was read off the whole-arm table while the verdict is computed on matched pairs; the two differ in sign for qwen's first pass (+4 whole-arm, -2.5 matched), so the published reading was not the verdict's population |
| F-031 | medium | FIXED 30ab248 | The verdict has no way to express "same quality, fewer calls": the efficiency branch tests `net_usd` and `wall_p50` only, and on the flat-rate providers `net_usd` is 0.0 for both arms, so it can never fire. The clean pass saves 0.68 and 1.10 calls per task (spread 0.6) and reduces neither net cost nor the p95 tail, so it lands on INCONCLUSIVE |
| F-032 | high | FIXED bc45661 | The clean pass's only resolved-looking move was `qwen`'s spurious-tool rate: one task on a six-task denominator, where one task is 16.7 points against an 8.9 point spread, so the gate could never have failed it. `_outcome` now also requires a move to be at least two tasks and prints the count beside the points. **Residual:** a two-task move still decides a verdict, and every verdict now prints its count so that is visible — an explicit minimum-effect rule remains an operator decision |
| F-033 | medium | FIXED bc45661 | `README.md`'s headline and milestone table still said both runs return LOSS and M4 was "done twice", 75 lines above a correct statement, contradicting the three committed reports; two rows of the first-pass table also mixed whole-arm and matched-pair figures unlabelled (F-030's failure mode recurring inside F-030's fix), and the matched rows lost the table's indent |
| F-034 | medium | FIXED bc45661 | `ops/probes/2026-09-18-verdict-population.md` called its spread table "identical code, two passes"; the first-pass artifacts carry no `code` stamp at all (measured) and the second ran at its own stamped revision, so the floor conflates a policy change, provider availability and variance from n=2. Caption corrected, direction noted as conservative, and the probe's attribution of an earlier review to the whole-arm table corrected — that review reached its finding by direct row inspection of the recovery metric |
| F-035 | low | FIXED bc45661 | The probe concluded "it is not a win" about the clean pass while the report generated from the same run said QUALITY WIN; both were committed and a reader could not tell which was right. F-032's guard settles it — the rendered verdict now reads INCONCLUSIVE, agreeing with the probe |

---

Source: **claim audit** — brief `ops/CLAIMS_M1.md`, instrument `ops/claim_audit.sh`, report
`ops/audits/claim-audit-m1-core-20260918T072246Z.md`. Not an audit of a diff: eight gate rounds
had attacked *changes*, so this pass attacked the *written claims* the M1 core makes — run
because `policy.py`, `batch.py`, `state.py`, `questions.py` and `tools.py` (~1,234 lines) had one
gate review between them while every number this project reports is derived from them.

It falsified **seven of ten** claims. One — F-014 — was reached independently by the operator
pass and the auditor (C-008, the diagnosis floor), which is the strongest kind of entry this
board carries. The other six are **F-015…F-020**, and none of them is a documentation slip alone:
three are missing validation on the request/response boundary, one is a test that cannot fail,
and two are claims the code does not implement. Two leads came back **clean** and are recorded
here so nobody re-chases them: the budget guard estimates a synthetic payload rather than the
wire form, yet stays above real billed usage on all 89 recorded requests (tightest margin 68
tokens), and `state.py` raises at both budget boundaries with no truncation or mutation.

The report was clobbered on the first run by the instrument's own `-o`, which was given the same
path the agent had been told to write to; it is restored from the run's event log, kept beside it
as the evidence for that claim, and the script no longer does that. **Every finding below was
re-derived here before entry** — where a reproduction is the auditor's rather than ours, the
entry says so.

### F-001 · high · M0 result ranges are not reproducible from committed evidence

- where: `docs/PLAN.md:258` (batching table), `docs/PLAN.md:283` (75–80% range), `src/decision_plane/transport.py:101`
- claim: the batching curve comes from "3 repeats", and two held-out runs scored 80% and 75%.
- **our verification:** `tests/fixtures/spike.json` holds **5 entries with keys
  `answers, model, request, usage`** — one per distinct request shape, and **no latency
  samples at all**. `RecordingTransport` keys on a fingerprint of `(state, questions, model)`,
  so repeats overwrite each other. The committed artifacts therefore cannot reproduce a
  latency distribution or a repeat-to-repeat spread. `triage.json` (30) and
  `triage_holdout.json` (20) have the same key set — no per-run record either.
- what is reproducible: token/cost points (usage is stored) and a single holdout replay,
  which prints `GATE: PASS`. The 75–80% *range* and the 0.01–0.04 spread are our own
  claims with nothing behind them in the repo.
- why it matters: honesty rules 1 and 2 (`README.md`) require a measured claim to carry its
  evidence. This is exactly the class of claim the audit lane exists to catch.
- to settle it: commit append-only per-run observations (latency + usage + answers, one row
  per repeat) and derive the documented table from that artifact — or remove the ranges.
  **`trace.py` (Q1 in `ops/BUILD_STATE.md`) is the natural home for this and should be
  built to record repeats, not just the last call.** Do not "fix" this by re-running live
  and pasting numbers back; the artifact has to exist.
- **fix (deea780):** both halves of that remedy, minus the live half. `trace.py` now writes
  one **append-only** JSONL row per call — event, `sha256` state hash of canonical JSON,
  outgoing questions, answers, decisions, tokens, latency, `$` — so repeats accumulate as
  separate rows instead of overwriting each other; `tests/test_trace.py` pins it (two calls
  on one fixture leave rows `seq` 1 and 2). The documentation no longer asserts what the
  repo cannot reproduce: the batching table's latency columns are labelled uncommitted (its
  token/`$` columns stand, being reproducible from `tests/fixtures/spike.json`), and the
  triage table now states the replay's own figures — 75% / 60% / 60%, 5 of 20 misrouted,
  `GATE: PASS` — with the "75–80%" range and the 0.01–0.04 spread **withdrawn as claims**.
- **remainder (queued as Q17):** the ranges come back only from a live re-record through
  `TraceWriter` into `traces/*.jsonl`. Blocked on `TYPESAFE_API_KEY`.
- **audit re-check (`280bda5`) — both halves of the fix landed, one residue filed as F-008:**
  (a) the append-across-calls property *is* pinned by a test: `tests/test_trace.py:92`
  (`test_two_calls_on_one_fixture_leave_two_rows_not_one`) evaluates the same fixture twice
  through one `TraceWriter` and asserts `[r["seq"] for r in rows] == [1, 2]`, with the state
  hash identical on both rows; `tests/test_trace.py:112` adds the reopen case, asserting
  `path.read_text().startswith(before)` so the first row cannot be rewritten. `TraceWriter`
  implements it with `open("a")` plus `self._seq = len(read_jsonl(path))` at construction
  (`trace.py:146-155`). All of it passes in the 98-test suite, which we ran. (b) the two claims
  the finding named are genuinely withdrawn (`PLAN.md:301-304`, `README.md:110-115`) and the
  replacement figures reproduce from the committed replay — verified independently here:
  holdout → 45/75/+30, 10/60/+50, 35/60/+25, five named misroutes, `GATE: PASS`; dev → 87%
  baseline / 83% Jev, which is what `PLAN.md:308-309` cites. The residue is that the *batching
  table's* latency columns were relabelled in prose rather than marked in the table, and
  `PLAN.md:283` still restates the 126–267 ms band — filed as **F-008** (low) rather than
  reopening this one.

### F-002 · medium · Raw tool output bypasses the normalization boundary

- where: `src/decision_plane/hooks.py:49` (`project_tool_result`)
- claim: "Jev is never asked to parse an error"; passing raw text raises.
- **our verification:** passed both `result="text: Traceback: RuntimeError"` (a string) and
  `result={"text": "Traceback: RuntimeError"}` (a bare dict) — **both returned a
  `DecisionState`**. The function only tests `"text" in result`; a string satisfies `in`
  by substring, and nothing checks the `digest()` field set.
- why it matters: the split "code extracts facts, Jev judges significance" is the stated
  basis of the M0 failure-triage result. As shipped, a caller can hand Jev a raw traceback
  and every test stays green.
- to settle it: reject non-mappings and mappings missing the `digest()` field set, with
  tests for a raw string, a bare `{"text": ...}`, and a complete record.
- **audit re-check (`280bda5`):** reproduced unchanged. `PYTHONPATH=src .venv/bin/python`
  passing `result="text: Traceback: RuntimeError"` and `result={"text": "Traceback:
  RuntimeError"}` both returned a `DecisionState`. The guard is still `if "text" not in
  result` at `src/decision_plane/hooks.py:57` (the function starts at :49): a string
  satisfies `in` by substring, and no `digest()` field is checked.
- **fix (`8535e96`):** the check is now the `digest()` **field set**, not membership of
  `"text"`. `specs/post_tool.py` derives `DIGEST_FIELDS = frozenset(digest())` from a real
  call — so the two cannot drift and a field added to `digest()` is required at the
  boundary on that same commit — and `hooks.project_tool_result` rejects a non-`Mapping`
  with `TypeError` and a mapping missing any of those fields with `ValueError` (the message
  names the missing fields). `tests/test_hooks.py` is the proof, 14 tests: the raw string,
  five other non-mappings, the bare `{"text": ...}` dict, a record missing exactly one
  field, an empty dict, and the `post_tool()` convenience path the triage eval uses — all
  rejected; a complete record accepted, with extra fields allowed. One test asserts the
  sent state carries the *extracted* facts (`exception_type`, `exit_code`,
  `has_traceback`) end to end through `FakeTransport`. **Ten of the 14 fail against the
  pre-fix function** (re-ran them with `git checkout HEAD~1 -- hooks.py`: the two cases the
  audit reproduced plus the partial-record and empty-dict cases), so the test tests it.
  `README.md`'s "passing raw text raises" now also states the field-set rule. Suite 112.

### F-003 · medium · Pytest does not enforce the recorded-fixture contract

- where: `README.md:47`, `docs/PLAN.md:361`, `tests/test_budget_calibration.py:29`
- claim: the suite replays fixtures, proves replay determinism, and asserts speculative
  questions were sent but not read.
- **our verification:** `grep -RIn "ReplayTransport" tests/` → **0 matches**. No test ever
  constructs a `ReplayTransport`, so nothing fails if replay breaks. The speculative-gating
  test builds an `AnswerView` by hand — it asserts a *decision* about answers, never that
  the request contained the question.
- why it matters: audit rule 2 (does the test test it?) — deleting the replay path or an
  omitted speculative question would leave all 89 tests green.
- to settle it: an end-to-end replay test asserting an identical `Decision` for the same
  fixture, plus an assertion on the **outgoing request** that the gated questions are present.
- **audit re-check (`280bda5`):** the first half no longer reproduces. `tests/test_trace.py:45`
  now constructs a `ReplayTransport`, and four tests in that file evaluate a replayed fixture
  end to end (they pass in the 98-test suite) — so "no test ever constructs one" is spent.
  The second half does still reproduce: no test compares two replayed `Decision`s for
  equality (the two-call test at `tests/test_trace.py:92` asserts `seq`, the state hash and
  that *some* latency reading exists, nothing more), and no test asserts the outgoing request
  carried the gated significance questions — `tests/test_policy.py:99` still hand-builds an
  `AnswerView` and asserts only a decision *about* the answers. `docs/PLAN.md:388` states the
  missing assertion as a requirement in so many words: "assert `failure_class` is *not read*
  when `satisfies != "error"`, and that it was still *sent*". So a dropped gated question, or
  a replay that returns varying-but-valid answers, still leaves all 98 tests green.
- note: the replay half landed in `deea780` and the build lane did not record it as a fix;
  the residual above is what keeps this finding live. `tests/test_plane.py:48` shows the
  house pattern for the missing assertion (`t.calls[0]["questions"]`).
- **fix (`a610aab`):** both halves, as tests, on a **recorded** fixture — `tests/test_replay.py`,
  6 tests. (1) **Determinism:** one fixture is replayed twice through one plane and the two
  `Decision`s must be equal (`first.decisions == second.decisions`), the trace rows must
  agree (`decisions` and `state_hash`), and — so the oracle is not the call compared to
  itself — the replayed decision is separately checked against `decide_post_tool()` run over
  the fixture's own recorded answers. **Falsified:** a `ReplayTransport` that returns a
  mutated answer on the second call (patched in and reverted) fails this test and only this
  test — `1 failed, 5 passed`. (2) **Sent, not just read:** `CapturingReplay` records the
  outgoing request, and the seven gated questions are asserted present in it when the
  verdict is `satisfies` (where `failure_class` must stay `None`) *and* when it is `error`
  (where the gate opens and `failure_class` must be read). The pin is a hand-written
  `PINNED_GATED` contract — a set derived only from `specs.post_tool.build()` shrinks with
  the battery and can never fail; **falsified:** deleting `WRONG_TOOL` from the battery
  fails the pinned-set equality and the wire assertion (reverted). The wire half is
  asserted over `FakeTransport`, which has no fixture fingerprint to hide a missing
  question behind. The "not read" half still lives in `tests/test_policy.py:99` over a
  hand-built `AnswerView`; that test was already correct and is untouched. Suite 118.

### F-004 · medium · Audit lease acquisition was not atomic

- where: `ops/audit.sh:26-38` (as audited)
- **our verification:** read the code — `[ -f "$LOCK" ]` … then `date > "$LOCK"`: two runs
  could both pass the check before either wrote. Real TOCTOU.
- fix: the lease is now a **directory** acquired with `mkdir` (atomic test-and-set), with
  stale takeover re-attempted through the same atomic call, and the release in a `trap`.
  Verified: a second invocation while the lease is held prints
  `AUDIT_SKIP reason=audit_in_flight` and exits 12 without touching the report.
- note: the build lane's `ops/.build.lock` stays a plain file — only one build tick fires
  per hour and it is capped at 35 minutes, so a concurrent build cannot arrive. The file is
  a marker for the audit lane, not a mutex. Rationale recorded in `ops/README.md`.
- **audit re-check (`280bda5`):** two problems, both reproduced here.
  (1) **The recorded fix SHA does not exist.** `git show -s --oneline 81ad27d` →
  `fatal: ambiguous argument '81ad27d': unknown revision or path not in the working tree`.
  The commit that actually rewrote the lease is `592ebee` ("fix(ops): atomic audit lease
  (F-004) + record the first audit's findings").
  (2) **Two windows in `ops/audit.sh:34-54` are still not atomic.** Reproduced by driving
  that exact function text (lines 34-54, verbatim) against a temp lease path: (a) the winner
  runs `mkdir` and writes `started` with a *separate* command, so a contender that reads the
  directory inside that window gets `cat` failure → epoch 0 → `AGE=1789658985s`, declares a
  milliseconds-old lease stale and `rm -rf`s it — it printed `AUDIT_TAKEOVER
  reason=stale_lease` and returned 0, i.e. it took over a live lease; (b) in the stale path
  `rm -rf "$LOCK"` is unconditional, so a contender that passed the age check before a
  successor re-acquired removes that successor's fresh lease and both then hold it — which
  falsifies the comment at `ops/audit.sh:44-45` ("we lose cleanly rather than sharing the
  lock"). Window (a) is one shell command wide and (b) needs two contenders inside the same
  window, so this is a narrow race rather than a routine failure; the harm when it lands is
  exactly what the lease exists to prevent — two auditors writing
  `ops/findings/audit-<sha>.md`.
- half that is genuinely fixed (at `592ebee`): `mkdir` as test-and-set does close the
  original check-then-write window, and the fresh, not-stale path now prints
  `AUDIT_SKIP reason=audit_in_flight ...` and exits 12 without touching the report.
- **fix (`1f8dc63`, operator):** all three defects closed, and the mechanism moved into
  `ops/lease.sh` so it can be tested on its own instead of inside a script that runs a
  two-minute audit. (1) a missing or unreadable `owner` file now means **fresh**, never
  stale, so a contender cannot steal a lease that is mid-acquisition; (2) takeover renames
  the dead lease aside with `mv` — atomic, so exactly one contender can win it — and never
  deletes a path it did not just take possession of; (3) release checks the ownership token,
  so a slow run cannot free a successor's lease. `ops/audit.sh` now sources the library
  rather than embedding a fourth hand-rolled copy.
- **evidence (`ops/lease_test.sh`, exit 0):** 8 contenders over a stale lease → exactly 1
  winner; over a fresh lease → 0; over a mid-acquisition lease with no `owner` file → **0**;
  over no lease → exactly 1; a non-owner cannot release; the owner can. Plus, end to end:
  `bash ops/audit.sh` with a fresh lease held prints `AUDIT_SKIP reason=in_flight age=0` and
  exits 12.
- **on the fabricated sha:** `81ad27d` was written by the *operator*, not the build lane, and
  it does not exist. Corrected to `592ebee` in the tick log with a note rather than silently.
  The audit lane's habit of running `git show` on every cited sha is what caught it — that
  check should stay.
- **re-check (`49a2dd8`) — two interleavings survive the rewrite, both reproduced here.**
  Sourcing `ops/lease.sh` and delaying the one syscall each defect sits behind (the lease is
  a real directory under `mktemp -d`; nothing in the repo is touched):
  (1) **A slow contender renames a fresh successor's lease.** Contender B passes the age check
  on a stale lease and pauses before its `mv`; contender A completes its takeover and owns the
  lease; B resumes, `mv`s A's *live* directory aside, deletes it and installs itself —
  observed `A_RC=0 OWNER=A`, `TAKEOVER reason=stale_lease age=2000s`, `B_RC=0`,
  `FINAL_OWNER=B`. Both contenders return success; one owns a directory the other has just
  deleted. (2) **An old owner's delayed release removes a live successor.** A's
  `lease_release` reads `owner` = A, pauses before its `rm -rf`; B takes over the (stale)
  lease; A resumes and removes B's fresh lease — observed `B_RC=0`, `OWNER=B`,
  `A_RELEASED`, `FINAL=MISSING`. This one falsifies the header comment at
  `ops/lease.sh:15` ("a slow run could release a successor's lease. Fixed: release checks the
  token"): the check exists, the window between the check and the `rm` is what stays
  unguarded.
- **why the concurrency test does not catch either (`ops/lease_test.sh`, exit 0 here,
  `ALL PROPERTIES HOLD`):** all six properties still pass — 8 contenders over a stale lease →
  exactly 1 winner; fresh → 0; mid-acquisition with no `owner` file → 0; no lease → 1; a
  non-owner cannot release; the owner can. Neither vulnerable interleaving is forced: every
  race the test runs starts all contenders at the same point, so no contender ever reads an
  age and then acts on it *after* a successor has acquired. That is a coverage gap, not a
  broken test — which is precisely why the fix claim outran the artifact.
- **harm, and why the severity is unchanged:** the lease exists so that two auditors cannot
  write `ops/findings/audit-<sha>.md` at once; both windows end with two apparent holders and,
  at worst, a report overwritten mid-write. It needs a contender paused between two
  statements — one that does not pause wins in microseconds — so this is a narrow race rather
  than a routine failure. Medium, not high: no stated *result* is falsified, and no committed
  report is known to have been clobbered by it.
- **to settle it:** takeover must act on the identity of the lease whose age it read, not on
  the path — re-check the `owner` token after the `mv` and hand the directory back if it
  changed — and release must re-confirm ownership after the check; or acquire and release have
  to be single atomic operations. Either way both interleavings need a deterministic barrier
  test, which is what is missing from `ops/lease_test.sh` today. TEST.
- **fix (`28d3d74`, build tick 2026-09-17 17:08Z):** the lease is now an **identity**, not a
  path, and every mutation goes through one atomic `mv` followed by a re-check of what that
  `mv` actually moved. (1) `lease_acquire` snapshots the owner line, renames the stale lease
  aside, and compares the token inside what it moved with the token it judged — a mismatch is
  exactly the auditor's first interleaving (a successor acquired while the contender was
  deciding), so the directory is renamed back with `mv -n` and the contender exits 12 without
  deleting anything. (2) `lease_release` renames the lease aside *under its own token*,
  re-checks that what it is holding is still its own, and only then `rm -rf` — it can no
  longer delete a path it did not just take possession of, which is what falsified the old
  `ops/lease.sh:15` comment. (3) After a stale takeover the path is briefly free, so whoever
  wins the following `mkdir` owns it — atomic too, so at most one contender holds the lease in
  every interleaving.
- **evidence (`ops/lease_test.sh`, exit 0, `ALL PROPERTIES HOLD`):** the six raced properties
  still hold (8 contenders over a stale/no lease → exactly one winner; fresh and
  mid-acquisition → none; non-owner cannot release; owner can), and the two interleavings the
  auditor reproduced are now forced **deterministically** instead of being left to timing: the
  test pauses one contender on the exact syscall each defect sat behind (`mv` in the takeover,
  `rm` in the release) behind a barrier that only fires when the test says go. Run against the
  pre-fix library the same file **fails both** with the auditor's own observations —
  `A_OWNER=fast-A FINAL_OWNER=slow-B B_RC=0` and `B_RC=0 FINAL_OWNER=none`; against the fix,
  `B rc=12 SKIP reason=lease_replaced` and the successor still owns its lease. Integration:
  `bash ops/audit.sh` with a fresh lease held still prints `AUDIT_SKIP reason=in_flight age=0`
  and exits 12; `pytest` unchanged at 118 (this tick touched `ops/` only).
- **residual, stated rather than hidden:** the hand-back window needs a *third* contender to
  re-create the path between the `mv`-aside and the restore. The restore is `mv -n`, so it can
  never clobber a fresh lease; if the path is occupied the lease is left on disk and reported
  as `LEASE_ORPHAN path=… reason=hand_back_failed` rather than deleted. Closing it needs a
  compare-and-swap primitive the shell does not have.
- **doc drift closed in the same commit:** `ops/README.md` said the lease directory holds
  `started`; it holds `owner` (`<epoch> <token>`), and the section now states the identity rule
  the tests pin.
- **second fix (`a221cf5`), because the first one was not enough and the test said so:** the
  tick's first commit (`28d3d74`) kept the lease a *directory*, claimed with `mkdir` and then
  published by a separate write of `owner`. Re-running `ops/lease_test.sh` against it flaked —
  `8 contenders over a stale lease` produced **2 or 3 winners**, not 1 — and a debug run
  printed `lease.sh: cannot create <lock>/owner: No such file or directory`. The cause is
  that publish is a *second* syscall: between a contender's `mkdir` and its write, another
  contender's eviction `mv` moves the fresh, still-ownerless lease aside and back, so the
  creator can return 0 having published nothing (a phantom holder) while a third contender
  claims the free name and holds it too. Two holders, reached routinely with 8 contenders, and
  it was there in the pre-`F-004` version as well — the *existing* half-1 property was a
  timing accident that had simply never been run against a loaded box.
  So the lease is now a **file** holding `<epoch> <token>` claimed with **one `ln`** (atomic
  test-and-set that brings the token into the namespace with the claim), reads use the shell
  builtin `read` instead of forking `awk` (one fork per read is milliseconds between judging
  and acting, which is what made the eviction races wide), and eviction/release are unchanged
  in shape: one `mv`, then re-check what it moved. A legacy directory lease is still read and
  taken over, so a crashed run on the old form cannot wedge the lane. The `stale` race is now
  **8/8 runs with exactly one holder**, and the remaining 25-iteration `mv -n` hand-back is the
  only residual, as above.
- **how the falsification is run (both fixes):** `git show 49a2dd8:ops/lease.sh > /tmp/orig.sh
  && LEASE_LIB=/tmp/orig.sh ops/lease_test.sh` → all nine raced properties **pass** on the
  pre-`F-004` library (including the two the audit says hold) and both interleavings **fail**
  with the auditor's own readings (`A_OWNER=fast-A FINAL_OWNER=slow-B B_RC=0`;
  `B_RC=0 FINAL_OWNER=none`) — i.e. the failures are the two defects, not a changed setup.
- **re-check (`4cae6f1`) — the two named interleavings are genuinely closed; the acknowledged
  residual is not, and it produces two holders. Full re-measurement this tick:**
  (a) *the fix is real and the test can fail.* `bash ops/lease_test.sh` on the current library
  → `rc=0`, `ALL PROPERTIES HOLD` (9 raced properties + both barrier interleavings).
  `git show 49a2dd8:ops/lease.sh > /tmp/orig_lease.sh && LEASE_LIB=/tmp/orig_lease.sh
  ops/lease_test.sh` → `rc=1`, and both interleavings fail **with the auditor's own readings**
  (`A_OWNER=fast-A FINAL_OWNER=slow-B B_RC=0`; `B_RC=0 FINAL_OWNER=none`) while all 9 raced
  properties still pass. So both halves of the remedy landed and the test tests them.
  (b) *the second commit was necessary, and the build lane's own account of it is
  understated, not overstated.* Running the current test against `28d3d74`'s library
  (`git show 28d3d74:ops/lease.sh`) **10 times: 9 of 10 runs failed**, with `winners=2, 2, 3,
  3, 3, 4` over the stale lease — i.e. the `mkdir`-then-publish form routinely admitted 2–4
  holders, not the "2 or 3" the fix note records. The `ln` form is 1 winner in every run.
  (c) *the integration claim holds.* With this tick's own audit holding a real lease, a second
  `bash ops/audit.sh` printed `AUDIT_SKIP reason=in_flight age=534` and exited **12** without
  touching the report. The lease on disk is a 40-byte **file**: `1789667237
  audit-92439-1789667237-31592`.
  (d) *the residual, reproduced in full here.* Driving `ops/lease.sh` verbatim with a
  counted barrier on the wrapped `mv` (B pauses before its eviction `mv`; while it is paused A
  takes the stale lease over in full; B resumes, `mv`s A's **live** lease aside, detects the
  identity mismatch and pauses again before its hand-back `mv -n`; C claims the then-free name
  while B is still paused). Observed, exactly as the auditor reported:
  `A: rc=0 owner=fast-A` → `B moved a live lease aside, path free=yes` →
  `C: rc=0 owner=late-C` → `LEASE_ORPHAN … reason=hand_back_failed`;
  `both_A_and_C_returned_success=yes`, `FINAL_OWNER=late-C`, `A_token_still_at_path=no`,
  orphan left on disk still owned by `fast-A`. A never learns it lost the lease (its later
  `lease_release` finds C's token and no-ops), so two auditors run and write the same
  `ops/findings/audit-<sha>.md` — the exact harm the lease exists to prevent. The coverage gap
  is confirmed: every race in `ops/lease_test.sh` starts its contenders at the same instant
  and only the *two*-party hand-back is forced, so nothing in the repo asserts exclusivity
  through this window; the fix note's own residual text ("the lease is left on disk … rather
  than deleted") describes the orphan but does **not** name the second live holder, which is
  the part that matters. Severity stays **medium** and the table goes back to `OPEN`: it needs
  three contenders with one paused inside the check-then-act pair, so it is narrow, and no
  committed report is known to have been clobbered by it.
- **to settle it (revised):** the remedy above is not enough — identity re-checks close the
  two-party case, but the hand-back *leaves the name free*, so a third arrival wins it by
  design. Either make the eviction+restore a single step that never exposes the name (rename
  the lease aside only under a claim that already holds the name, or restore before reading),
  or make the displaced holder *detect* that its lease moved and abort. It needs a
  deterministic three-contender test that pauses before the eviction **and** before the
  hand-back and then asserts that A and C cannot both return success. TEST.
- **fix (`a240711`, build tick 2026-09-17 18:06Z):** the third remedy, and the one that does
  not depend on a window being narrow. Rather than widen the identity re-check, the
  judge-and-act pair is taken off the race: **every mutation of a lease — eviction and
  release — now runs under a mutation guard** (`ops/lease.sh`), a second file claimed with
  the same single atomic `ln` and holding `<epoch> <pid> <token>`, and the staleness judgment
  is **re-made inside it**. A guard whose recorded pid is still alive cannot be stolen
  (`kill -0`), so a contender that judged a stale lease and then finds the guard held is
  refused — `SKIP reason=guard_in_flight`, exit 12 — instead of acting on a judgment that has
  gone stale. The name can only be freed *inside* a critical section, and a contender that
  slips into a freed name simply becomes the holder while the section's owner loses cleanly
  (`SKIP reason=lost_takeover_race`), so no interleaving ends with two successful
  acquisitions: the auditor's three-contender case now has **one** rc=0 (the paused
  contender, which owns the lease) and two rc=12 refusals.
- **evidence (`ops/lease_test.sh`, rc 0, `ALL PROPERTIES HOLD`, 5 consecutive runs):** all
  nine raced properties still hold, and the two interleavings are now forced deterministically
  with three contenders and a barrier on the first `mv` — which on this library is inside the
  guarded section. `LEASE_LIB=<pre-fix> ops/lease_test.sh` **fails both**, and does so with
  the auditor's own readings: against `49a2dd8`'s library, interleaving (1) prints
  `WON=2` with `A_RC=0 B_RC=0 FINAL_OWNER=slow-B` — two contenders returning success, the
  exact harm the finding names — and against `a221cf5`'s library `A_RC=0 B_RC=12` with
  `A_OWNER=fast-A` while B was still inside its check-then-act pair. Interleaving (2) fails
  against both with `B_RC=0 B_OWNER_AT_PAUSE=successor-B` (a rival holding a lease its
  predecessor was mid-way through releasing), and the `49a2dd8` library additionally fails it
  as `the barrier never fired` (its release path had no `mv` to pause on, which is itself the
  defect). Test-only honesty note: the new interleaving (1) is three contenders, not two —
  A and C both arrive while B is paused, and the assertion is the one the finding asks for,
  `WON==1`, plus `FINAL_OWNER=slow-B`.
- **integration re-probed:** with a fresh lease held by this tick, `bash ops/audit.sh` prints
  `AUDIT_SKIP reason=in_flight age=0` and exits **12**; no guard or claim file is left behind
  (`ls -d ops/.audit.lock.d*` → nothing). `pytest` unchanged at **118 passed** (this tick
  touched `ops/` only).
- **residuals, stated rather than hidden (all in `ops/lease.sh`'s header, none of them a
  second live holder):** (1) a release that cannot take the guard retries ~0.5 s and then
  gives up *without deleting anything* (`LEASE_RELEASE_SKIP reason=guard_in_flight`), so a
  lease can outlive a tick that was refused — the next tick takes it over as stale instead of
  two lanes racing; (2) reclaiming a guard whose owner has *crashed* still needs the `mv`
  aside, so it has a narrow window of its own, but only a dead-pid or hour-old guard is
  reclaimable and the reclaim never deletes a guard it did not just move; (3) the guard is a
  `*<lock>.guard*` file, so a killed tick can leave one — inert, like a claim file, and
  reclaimed by the same dead-pid path.

### F-005 · low · README quick start does not compile

- where: `README.md:57-66`
- **our verification:** compiling the fenced block fails —
  `':' expected after dictionary key` — because of the literal `...` inside the `roster`
  dict. Separately, `len(build(roster, 1))` is **10**, not the 12 the comment claims.
- to settle it: a runnable mapping and the correct count, ideally pinned by a doc smoke test.
- **audit re-check (`280bda5`):** both halves reproduce. Compiling the README's only `python`
  fence gives `SyntaxError: ':' expected after dictionary key` at the
  `roster={"pptx-author": "Create new PowerPoint presentations", ...}` line (`README.md:66`).
  And running the example as written — `default_plane(FakeTransport())`, the README's own
  args — sends **10** judgments in that single request, not the 12 the trailing comment
  claims (8 without the one `candidates` entry the example passes, so the comment is wrong
  for the example either way). No doc smoke test exists.
- **re-check (`49a2dd8`):** unchanged, re-measured here. `README.md` has exactly one `python`
  fence; `compile()` on it → `SyntaxError: ':' expected after dictionary key` at fence line 6,
  which is `README.md:66` (the `roster={…, ...}` literal). Running the block's own call —
  `default_plane(FakeTransport())` with the README's args — puts **10** questions on the wire
  (`t.calls[0]["questions"]`), against the "12 judgments" in the comment at `README.md:69`.
  Both halves live; no doc smoke test has landed.
- **re-check (`4cae6f1`):** unchanged, re-measured. README still has exactly **one** `python`
  fence; `compile()` of it → `SyntaxError: ':' expected after dictionary key` at fence line 6
  = `README.md:66`. The example call still sends **10** questions — measured twice, with the
  README's roster and with the one-entry roster, both `10` — against "12 judgments" at
  `README.md:69`. Nothing in `49a2dd8..4cae6f1` touched `README.md` (the range is `ops/` only),
  so there was no unrecorded half-fix to miss.
- **fix (`243668a`, build tick 2026-09-17 20:34Z):** both halves, plus the test that keeps
  them. The fence now uses `FakeTransport()` (keyless, with a comment saying to swap in
  `from_env()` for live) and a two-entry roster — the literal `...` is gone, so it compiles —
  and its comment reads **10**, which is what the block puts on the wire (measured: 10 with
  either roster, 8 without the `candidates` entry). `tests/test_docs.py` compiles every
  `python` fence in the README **and executes the quick start**, against a capturing
  `FakeTransport` monkeypatched into `decision_plane`, asserting
  `len(calls[0]["questions"]) == int(<the number in the comment>)` — so the prose and the
  wire cannot drift apart again. **Falsified:** against HEAD's README the compile test fails
  with the auditor's own `SyntaxError: ':' expected after dictionary key`, and with only the
  fence repaired (comment left at 12) the count assertion is the one that fails —
  `README claims 12 judgments; the block sends 10`. The same file also pins the four
  `N tests` claims (README ×2, `PLAN.md` ×2) to `len(request.session.items)`: this tick's own
  edit moved the suite 118 → 123 and the test reported `the suite is 123 tests; these claims
  disagree: ['README.md: 118 tests', …]` until they were updated — the F-006 failure mode,
  caught by the doc test rather than by the next audit. Suite 123.

### F-006 · low · Milestone status contradicts itself

- where: `README.md:90`, `docs/PLAN.md:3`
- **our verification:** both headers read "M1 onward not started"; both milestone tables
  describe M1 as "mostly done — `trace.py` still missing".
- to settle it: state M1 as mostly complete (one module missing) and M2 onward as not
  started, in both files.
- **fix (deea780):** both files now read "M0 complete, M1 complete — M2 onward not started",
  and both milestone tables state M1 **done**. "Complete" rather than "mostly complete"
  because the missing module (`trace.py`) landed in the same tick, which is what removed the
  contradiction rather than restating it.
- **audit re-check (`280bda5`):** confirmed fixed, and the two halves now agree with each
  other. `README.md:94` reads "M0 complete, both gates passed. M1 complete. M2 onward not
  started." and its table (README.md:98-103) says M1 **done**, M2/M3/M4/M5 "not started";
  `docs/PLAN.md:3` says "M0 complete, M1 complete (2026-09-17). M2 onward not started." and
  §Part 3 (PLAN.md:339-397) marks M0 and M1 ✅ DONE with M2-M5 ⬜ NOT STARTED. No header
  contradicts its own table now. The one number carried in that status line — "(98 tests)" —
  is real: `.venv/bin/python -m pytest -q` → **98 passed**.

### F-007 · low · A call the transport answered leaves no trace row if a policy raises

- where: `src/decision_plane/trace.py:76` (`Trace`), `src/decision_plane/plane.py:152-155`
- claim (auditor): `Trace` has no observed-outcome field and no correlation mechanism, and
  `on_trace` fires only after every decision succeeds, so paid calls that end in a policy
  error go untraced; the scoped plan promised `(…, outcome, …)`; "this makes the M1-complete
  documentation outrun the artifact".
- **our verification — the mechanical half reproduces:** a policy whose `decide` raises after
  a successful `FakeTransport` call gives `transport_calls=1`, `trace rows=0`. The cause is
  legible in `plane.py`: `decisions = {…}` (:152), `Evaluation(...)` (:153), `on_trace(...)`
  (:154) — a raise in `decide` skips the sink. And `Trace.__dataclass_fields__` has no
  `outcome` (fields: `seq, recorded_at, event, state_hash, state, questions, answers,
  decisions, battery, model, fingerprint, input_tokens, estimated_tokens, latency_ms, usd`).
- **downgraded medium → low, and one half dropped.** The auditor's cited claim is
  `PLAN.md:152`, but its evidence was `git show a8a20ec:docs/PLAN.md`. The **current**
  `PLAN.md:152` records `(event, state, questions, answers, decisions, tokens, latency, $)` —
  `outcome` was dropped from that row in `deea780` — and `grep -rn outcome docs/PLAN.md
  README.md` returns only prose about the `satisfies` Choice. So there is no live
  doc-vs-artifact contradiction on `outcome`; that half of the finding is a stale citation.
  We also could not reproduce "traces cannot … produce M4 success metrics": `docs/PLAN.md`
  §Part 4 takes success from the benchmark's own task outcomes (`bench/run.py`, Q12, not yet
  built), not from a trace field. What is left is the narrow hole above, and it belongs at
  low: no stated claim is violated, and the append-only rows of every earlier event survive a
  crash — only the in-flight event's paid work is lost.
- to settle it (deliberately narrow): give `TraceWriter` a way to record an in-flight event
  whose `decide` raised — an error-named row with empty `decisions` — so cost and latency
  evidence cannot silently lose a paid call. TEST.
- **re-check (`49a2dd8`):** reproduces unchanged, by the same shape of one-liner. A policy
  registered on `DecisionPlane(t, on_trace=…)` whose `decide` raises *after* a successful
  `FakeTransport` call gives `transport_calls=1`, `trace rows=0`, `trace file exists=False` —
  the raise in the `decisions` comprehension at `plane.py:151` skips the sink at `:153-154`.
  `Trace.__dataclass_fields__` still carries no `outcome` and no error-named row field (15
  fields: `answers, battery, decisions, estimated_tokens, event, fingerprint, input_tokens,
  latency_ms, model, questions, recorded_at, seq, state, state_hash, usd`). Nothing in the
  range touched `trace.py` or `plane.py`, so no half-fix landed unrecorded.
- **re-check (`4cae6f1`):** reproduces unchanged, re-measured. A `Policy(name="boom",
  event=TURN_START, questions=<pre_turn's>, decide=<raises RuntimeError>)` registered on
  `DecisionPlane(FakeTransport(), on_trace=TraceWriter(path))` gives
  `transport_calls=1`, `trace rows=0`, `trace file exists=False` — the raise in the `decisions`
  comprehension at `plane.py:151` still skips the sink at `:153-154`, and
  `Trace.__dataclass_fields__` still has no `outcome` and no error-named field (15 fields, same
  list). The range touched only `ops/`, so no half-fix landed unrecorded.
- **fix (`28b3be6`, build tick 2026-09-17 22:47Z):** exactly what the remedy asks for, and
  the exception still reaches the caller. `Evaluation` gained an `error` field (`None` on
  every ordinary row) and `DecisionPlane.evaluate` now runs the `decisions` comprehension
  inside a `try/except`: on a raise it emits the event through the same `_sink` the success
  path uses — `Evaluation(event, {}, batch, payload, to_wire(battery), error="BoomError: …")`,
  built from the *same* `BatchResult`, so tokens/latency/`$` are the batch's own numbers —
  and only then re-raises. `Trace` gained the matching `error: str | None = None` field, so
  the row is an ordinary row: same `state_hash`, same `questions`, same `fingerprint`, same
  `$`. Nothing had to change in `TraceWriter` (`getattr(evaluation, "error", None)`), so a
  caller with its own `on_trace` sink keeps working and rows written before the field still
  read back.
- **evidence (`tests/test_trace.py`, 2 new tests, suite 123 → 125):**
  `test_a_policy_that_raises_after_an_answered_call_still_leaves_a_row` registers the
  shipped tool-result battery with a `decide` that raises `BoomError` on
  `DecisionPlane(FakeTransport(), on_trace=TraceWriter(path))` — the finding's own shape —
  and asserts the raise is re-raised, `len(transport.calls) == 1` (the call *was* paid for),
  and that exactly one row exists with `decisions == {}`, `error` naming `BoomError`,
  `input_tokens > 0`, `usd > 0`, `latency_ms > 0` and its own `state_hash`.
  `test_the_error_row_is_one_row_among_the_good_ones_and_nothing_is_rewritten` interleaves
  good call / failing call / good call and asserts `seq == [1, 2, 3]` with only the middle
  row error-named — append-only holds through the failure. **Falsified against the pre-fix
  tree:** `git checkout HEAD -- src/decision_plane/plane.py` and re-running just those two →
  `2 failed`, the second with the finding's own reading (`assert [1, 2] == [1, 2, 3]`, i.e.
  the failing call left no row); `plane.py` was restored from a copy and the suite is green.
- **docs moved in the same commit:** `README.md`'s `trace.py` layout row and `docs/PLAN.md`'s
  module table now carry `error` in the recorded tuple, and §Part 4's trace bullet states the
  property as a requirement. The four `N tests` claims moved 123 → 125 — the doc test caught
  it in-tick, which is the F-005/F-006 failure mode covered rather than repeated.
- **residual, stated:** a raise inside `ask()` itself (budget or transport error) still leaves
  no row, because there is no `BatchResult` to record. The finding is about a call the
  transport *answered*, and a request that never completed has no cost to lose; if a
  transport can bill a partial exchange that is a new finding, not this one.

### F-008 · low · The batching table still prints latency figures no committed artifact backs

- where: `docs/PLAN.md:265-267` (the table), `docs/PLAN.md:283` (the band restated), `README.md:39-42`
- claim: F-001's fix says the documentation "no longer asserts figures the repo cannot
  reproduce" — but the table sits in a section headed **MEASURED**.
- **our verification:** the withdrawal itself is real. `PLAN.md:301-304` and `README.md:110-115`
  both state that the "75–80%" range and the 0.01–0.04 spread are withdrawn as claims, and the
  figures that replaced them reproduce exactly:
  `PYTHONPATH=src:bench .venv/bin/python bench/triage_eval.py --set holdout --replay` prints
  45% / 75% / +30, 10% / 60% / +50, 35% / 60% / +25, the same five named misroutes, and
  `GATE: PASS`. What is *not* withdrawn is the latency table: `PLAN.md:265-267` still prints
  `p50 ms` and `min–max` columns (1 q → 185 / 126–267 …), `PLAN.md:283` still uses the band as
  a reading ("run-to-run variance at n=1 (126–267 ms) exceeds any trend"), and the section
  header still says "**(MEASURED)** (measured 2026-09-17, `jev-1.13.0`, live)". The only
  committed artifacts are `tests/fixtures/{spike,triage,triage_holdout}.json`, whose key set is
  `[answers, model, request, usage]` for 5 / 30 / 20 entries — **no latency sample anywhere**.
  The caveat is in the paragraph *under* the table, not on it.
- why it matters: this is F-001's failure mode one layer out — a reader who quotes the table,
  or the sentence at :283, walks away with a number the repo cannot produce. Low rather than
  high because both files do say in prose that the latency columns are uncommitted; the doc
  does not claim they are reproducible.
- to settle it: mark the latency columns uncommitted in the table itself (or take the band at
  :283 out of the measured reading), so the table alone cannot be quoted without its caveat.
  TEST (the same doc smoke test F-005 asks for would cover it).
- **re-check (`49a2dd8`):** reproduces unchanged, re-inspected here. All three committed
  fixtures still carry exactly `['answers', 'model', 'request', 'usage']` — 5 / 30 / 20
  entries, no latency sample in any of them — and `find traces -maxdepth 2 -type f` returns
  nothing, so nothing in the range supersedes them. `docs/PLAN.md:265-270` still prints the
  `p50 ms` and `min–max` columns (including the `185` / `126–267` row) under the
  **MEASURED** header at `PLAN.md:258`, and `PLAN.md:283` still reasons from the band. The
  caveat paragraph at `PLAN.md:272-281` is real and does say the latency columns are not
  reproducible — the point stands that the table does not carry it, and a reader who quotes
  the table alone walks away with a number this repo cannot produce. (The `$` and token
  columns do reproduce from `tests/fixtures/spike.json` `usage`.)
- **re-check (`4cae6f1`):** reproduces unchanged, re-inspected. All three committed fixtures
  still carry exactly `['answers', 'model', 'request', 'usage']` — 5 / 30 / 20 entries, no
  latency sample anywhere — and `find traces -maxdepth 2 -type f` is still empty.
  `docs/PLAN.md:258` still heads the section **MEASURED**, `:265-267` still print the `p50 ms`
  and `min–max` columns (the `185` / `126–267` row included), and `:283` still reasons from the
  band ("run-to-run variance at n=1 (126–267 ms) exceeds any trend"). The caveat paragraph at
  `:272-281` is real and does say the latency columns are not reproducible — the point stands
  that the table does not carry it.
- **fix (`243668a`, build tick 2026-09-17 20:34Z):** the caveat is now in the tables
  themselves. `PLAN.md:265` reads `p50 ms (uncommitted) | min–max (uncommitted)` (the
  `$`/token columns are untouched — they *are* reproducible from `tests/fixtures/spike.json`)
  and `README.md:34` reads `p50 latency (uncommitted)`; the `:283` reading now carries
  `(126–267 ms, uncommitted, same caveat as the two columns above)`, so the band can no longer
  be quoted as a measurement. `tests/test_docs.py::test_no_latency_figure_is_quoted_without_its_caveat`
  pins both tables by their **first header cell** and the band line, so the marker cannot be
  dropped by a later edit. It is not a blanket "any header mentioning p50" because `PLAN.md`
  also sketches M4's *report* table (`| **net wall-clock p50 / p95** |`, empty until the
  benchmark runs) — that one carries no figure and needs no caveat. Falsified against HEAD:
  `PLAN.md: | questions | p50 ms | min–max | …` and `README.md: | questions in one request |
  p50 latency | …`.

### F-009 · low · The standing audit instructions still describe the retired directory lease

- where: `ops/AUDIT_STATE.md:19-20` (procedure, read first every tick), `ops/audit.sh:29`
- claim (auditor): operational documentation reflects the token-file lease introduced by
  `a221cf5`; instead `AUDIT_STATE.md` tells the operator to inspect a directory and a `started`
  file, and `audit.sh` still calls the library "directory + ownership token".
- **our verification:** both citations are exact, and the consequence is worse than "stale
  wording" — the documented check **can never fire**:
  `ops/AUDIT_STATE.md:19-20` still reads "`ops/.audit.lock.d/` (a directory) exists and
  `ops/.audit.lock.d/started` is younger than 25 min ⇒ another audit is still running", and
  the same expression is what a scheduled tick is given to run. With a *live* lease on disk
  this tick ran it verbatim and it printed **not busy**: `[ -d ops/.audit.lock.d ]` is false
  because the lease is now a **file** (40 bytes, `<epoch> <token>`, reproduced here as
  `1789667237 audit-92439-1789667237-31592`), and the directory form never held `started`
  at all — it held `owner`. Measured while this tick's own audit was mid-run and a second
  `bash ops/audit.sh` had just exited **12** with `AUDIT_SKIP reason=in_flight age=534`.
  `ops/audit.sh:29`'s comment ("directory + ownership token, atomic stale takeover") is stale
  for the same reason.
- what still works, and why this is low: the real mutex is `lease_acquire`, not the documented
  read — it refused the concurrent run correctly (rc 12, report untouched), and
  `ops/README.md:64-84` documents the file form and the identity rule accurately. So no
  guarantee is lost by a tick that follows the wrong expression; what is lost is the guard the
  procedure *claims* to have, plus a reader's trust in that section. Like F-005/F-008 this
  wants the doc smoke test that keeps prose and artifact in step.
- to settle it: state the lease as a file holding `<epoch> <token>` in `ops/AUDIT_STATE.md`
  step 2 (and fix `ops/audit.sh:29`'s comment), so the documented check reads
  `[ -f ops/.audit.lock.d ]` and parses the epoch it actually holds. TEST (the same doc smoke
  test F-005 and F-008 ask for would cover it).
- note on ids: the unaccounted `ops/findings/audit-4da4729.md` also uses **F-009**, for a
  different item. That report is not a source for any id or status here, and this id continues
  the sequence in this table (`F-008` → `F-009`); the collision is recorded rather than
  silently resolved so a future `grep F-009` finds both.
- **fix (`243668a`, build tick 2026-09-17 20:34Z):** the documented check is now the real one,
  and it is executed rather than read. `ops/AUDIT_STATE.md` step 2 states the lease as a
  **file** holding `<epoch> <token>`, gives the check as an evaluable expression —
  `` `[ -f ops/.audit.lock.d ] && [ $(( $(date -u +%s) - $(cut -d' ' -f1 ops/.audit.lock.d) )) -lt 1500 ]` ``
  — and says plainly that the read is only a heads-up: `lease_acquire` at the top of
  `ops/audit.sh` is the mutex. `tests/test_docs.py` extracts that expression **from the
  document** and runs it verbatim against a temp path: it must read a lease `ops/lease.sh`
  itself wrote as live, and must not fire on a stale epoch or on a missing file. **Falsified
  against HEAD:** the old text named `ops/.audit.lock.d/started`, so the extraction assert
  fails outright — which is the finding's own point (the documented check could never fire),
  made executable. The `ops/audit.sh:29` comment half of the finding was already corrected in
  `a240711`; verified by `git diff 4cae6f1..HEAD -- ops/audit.sh`, so no second edit was
  needed and the finding's `where:` line is now half-stale.

### F-010 · low · The build log records a completion time that was in the future when committed

- where: `ops/BUILD_LOG.md:14` (`| 2026-09-17 17:08Z | 2026-09-17 17:50Z | F-004 | a221cf5
  (+28d3d74) | 118 passed | 42 |`), and the same claim in `ops/BUILD_STATE.md:222`
  ("tick overran the 35-min cap (42 min)")
- claim (auditor): the F-004 tick ended at 17:50Z after 42 minutes, and this log supplies the
  real durations the schedule is tuned from.
- **our verification — reproduced in full.** `git show -s --format=%cI 4cae6f1` →
  `2026-09-17T13:26:45-04:00` = **17:26:45Z**, and `4cae6f1` is the commit that *contains*
  the 17:50Z row (`git show 4cae6f1:ops/BUILD_LOG.md`). The commit's author and committer
  timestamps agree (`%aI` = `%cI`), so the row was written at least **23 minutes before the end
  it claims**. The tick's other commits are earlier still (`28d3d74` 17:12:13Z, `a221cf5`
  17:26:14Z). The duration in that row is therefore also unevidenced: from 17:08Z to the
  write-back commit is ≈19 minutes, not 42, and the "overran the 35-min cap" reading in
  `BUILD_STATE.md` rests on the same unbacked end time. Nothing in the repo timestamps the
  tick's actual end.
- why it matters, and why it is low: `ops/BUILD_LOG.md` is labelled the timing record the
  schedule is tuned from, and `ops/README.md:40-54` explicitly says to re-time the lanes from
  it ("If audits start exceeding ~20 minutes, or build ticks start hitting the 35-minute cap,
  move both expressions to 2-hourly"). A row that records a future end can move that decision
  on a number nobody observed — but it is one operational metadata cell, not a stated result,
  and the elapsed wall-clock the schedule cares about is recoverable from commit times.
- to settle it: write the log row after the tick ends (or record the end as unknown), and
  drop the cap-overrun sentence in `ops/BUILD_STATE.md` unless a timestamp backs it.
- **fix (`f313492`, build tick, 23:00Z — two minutes after this audit's snapshot):** both
  halves, verified here by reading the files rather than the commit message. `ops/BUILD_LOG.md:14`
  now ends the F-004 row at `2026-09-17 17:26Z` with `19` minutes, and the write-back commit
  `4cae6f1`'s own `%cI` is `17:26:45Z` — so the end is an observed time, and the arithmetic is
  consistent (`17:08Z → 17:26:45Z` = 18.75 min, recorded `19`). `grep -n '42 min' / '17:50' /
  'overran'` over `ops/BUILD_STATE.md` and `ops/README.md` → no match, so the unbacked
  cap-overrun sentence is gone as well, and the later rows carry the convention (`—` end while
  a tick is still open, an observed write-back time otherwise).
- **audit re-check (`d75780d`) — re-reported, and true of that snapshot:** `git show
  d75780d:ops/BUILD_LOG.md | sed -n '14p'` still printed `17:50Z … 42`, i.e. the defect was live
  when the auditor read the tree and was closed by `f313492` afterwards; the report explicitly
  excluded post-snapshot commits, so this is a correct reading of a superseded tree, not a new
  finding. Re-measured now: no row in the log carries a future end. **The remedy's TEST half has
  not landed** — nothing under `tests/` asserts the convention, so the row can drift again; that
  residual is carried into F-013's remedy rather than re-filed here.

*Later note — merged here by Q27 from the copy this file carried a second time; that copy's own heading read “Rows committed with a timing cell written ahead of the event”:*


**Five rows** in `ops/BUILD_LOG.md` carry an end cell earlier than their own start cell:

| start cell | end cell | queue |
|---|---|---|
| `2026-09-18 05:00Z` | `2026-09-18 04:57Z` | Q19 |
| `2026-09-18 07:10Z` | `2026-09-18 07:06Z` | Q21–Q26 review, 8 gate rounds, contract fix |
| `2026-09-18 07:20Z` | `2026-09-18 07:17Z` | audit A-1…A-4 |
| `2026-09-18 07:57Z` | `2026-09-18 07:49Z` | F-015 (from the M1 claim audit) |
| `2026-09-18 08:03Z` | `2026-09-18 07:49Z` | F-017 (from the M1 claim audit) |

Nothing checked this. The log's guards — `LOST_ROWS_RECORDED` and `CORRECTED_ROWS_RECORDED` — pin
row *identity* and stable-cell edits; neither asks whether the times a row asserts are internally
possible. One instance came from the Q19 benchmark work, two from this project's own review rounds,
and two were written in a single session by an operator who typed plausible start times instead of
measuring them — minutes after recording this very defect, which is the part worth keeping: the
failure was not ignorance of the rule but a habit of inferring a timestamp rather than taking one.

**What is closed (618403c):** the recurrence. `test_no_row_ends_before_it_starts` refuses a sixth
instance. It checks the **working tree before the history**, deliberately: a committed bad row
cannot be repaired (its true times were never observed), so a tick has to see its own row before it
commits it — the first version of the guard walked only committed revisions, which is useless for
exactly that reason, and that flaw was found by trying to falsify the guard rather than by reading
it. The five are named in `IMPOSSIBLE_TIMING_RECORDED`, and the assertion is equality, so a
documented instance cannot be quietly dropped either.

**What is not repairable:** the five cells themselves. Correcting one is a row-*identity* change for
the start cell, and a stable-cell correction for any other needs a `CORRECTED_ROWS_RECORDED` entry
keyed on a revision transition — which a commit cannot name for its own sha, so it always needs a
*following* commit. No single tick may do that, and inventing times nobody observed would be worse
than the defect. The record keeps them, named, with the guard that stops the sixth.

*Later note — merged here by Q27 from the file's third copy, headed “F-010 (re-opened) · low · A second row committed with a timing cell written ahead of the event”:*


The row `| 2026-09-18 07:20Z | 2026-09-18 07:17Z | audit A-1…A-4 | …` has an end cell that
precedes its start. The work it describes was committed in `be98325`, timestamped `07:17:06Z`, so
the *end* cell is the observed value and the *start* cell was written ahead of the event. The
original F-010 was the same defect in another row, so the id is re-opened rather than renumbered,
and this session's first attempt to repair it introduced a third instance of the same class (a
local time sliced out of an ISO string and labelled `Z`) before being rolled back.

It is left uncorrected because `tests/test_docs.py` makes a one-commit correction impossible, and
that is the part worth recording for whoever fixes it. A row's identity is its (start, queue) pair,
so editing the start cell registers as a *lost row*; a change to any other cell must be registered
in `CORRECTED_ROWS_RECORDED`, whose keys are the transition between two revisions
(`"170d380→4cae6f1"`). A commit cannot name its own sha, so the tick that corrects a cell can never
also register it — the registry entry always needs the *following* commit. The two historical
entries exist because Q18 wrote them after the fact. Fix therefore needs two commits (correct, then
register), which no single tick may do; until then the row stays as committed, recorded here.

### F-011 · low · Q15–Q17 are still labelled `[BLOCKED]` while the blocker table says they are not

- where: `ops/BUILD_STATE.md:198`, `:200`, `:202` (queue entries) vs `ops/BUILD_STATE.md:127`
  (blocker table)
- **our verification:** both halves read directly this tick. The blockers table row reads
  "**RESOLVED 2026-09-17** … **Q15/Q16/Q17 are unblocked**", while the queue still carries
  `- [ ] **Q15 · [BLOCKED] grow bench/triage_cases.py**`, `- [ ] **Q16 · [BLOCKED]
  h_clean_lint**` and `- [ ] **Q17 · [BLOCKED] Re-record M0 through TraceWriter**` — and Q17's
  own text still says "Needs `TYPESAFE_API_KEY`", the blocker the table marks resolved. The
  same file states the rule that exposes this: rule 2 ("fix every `OPEN` finding before starting
  a new queue item"), rule 9 ("Blocked item? Do the next unblocked item and say so … Do not
  idle") and its own precedence note that `docs/PLAN.md` wins on disagreement.
- why it matters: the queue is the build lane's worklist; a tick that trusts the `[BLOCKED]`
  labels skips three ready items and idles, while a tick that trusts the table proceeds — and
  the two readings are one file apart. This is F-006's failure mode (a file disagreeing with
  itself) in the lane's operational memory rather than in the public docs.
- to settle it: drop the `[BLOCKED]` labels and the key sentence from Q15–Q17, or say in the
  table which of the two is authoritative. TEST (doc smoke test again).
- provenance, stated rather than hidden: the unaccounted `ops/findings/audit-4da4729.md` raised
  this as its own F-009, and the previous tick reproduced it but declined to enter it, having
  ruled that report out as a source. It is entered now on this tick's own re-reading, under a
  fresh id so it cannot be confused with F-009; the orphan report is still not the source.
- **fix (`f313492`, build tick, 23:00Z — two minutes after this audit's snapshot):** the labels
  are gone, re-read here rather than taken from the message. `grep -n BLOCKED ops/BUILD_STATE.md`
  matches once, in this file's own detail prose, not in the queue: the three entries read
  `- [ ] **Q15 · grow \`bench/triage_cases.py\`**`, `- [ ] **Q16 · \`h_clean_lint\`**` and
  `- [ ] **Q17 · Re-record M0 through \`TraceWriter\`.**`, and Q17's key sentence now reads
  "`TYPESAFE_API_KEY` is present." So the queue and the blocker table agree.
- **audit re-check (`d75780d`) — re-reported, and true of that snapshot:** `git show
  d75780d:ops/BUILD_STATE.md | sed -n '196,207p'` printed `[BLOCKED]` on all three entries and
  the "Needs `TYPESAFE_API_KEY`" line, so the auditor read the pre-fix tree correctly. No new id.
  **The remedy's TEST half has not landed either:** `grep -rn BLOCKED tests/` → no match, so
  nothing pins "a resolved blocker leaves no `[BLOCKED]` on a queue entry" and the drift can
  return silently. Noticed, not re-filed — it is the same missing doc test F-012 and F-013 ask
  for.

### F-012 · low · The quick start labels synthetic answers as fixture replay

- where: `README.md:63` (the quick start's transport line), `src/decision_plane/transport.py:118`
  (`FakeTransport`), `:69` (`ReplayTransport`), `:169` (the synthetic model label)
- claim (auditor): `default_plane(FakeTransport())` "replays fixtures", but `FakeTransport`
  derives every answer from SHA-256 hashes and never opens a fixture, which is
  `ReplayTransport`'s job.
- **our verification — the claim reproduces; the auditor's cited console line does not.**
  `README.md:63` reads `plane = default_plane(FakeTransport())   # replays fixtures: no key,
  no network.` `transport.py:118` is `class FakeTransport:` and its docstring says the answers
  are "derived by hashing the question id and instructions … they carry no information about
  what Jev would actually say"; its `send()` computes them from `struct.unpack` over `sha256`
  and returns `"model": f"{model} (SYNTHETIC — FakeTransport)"` at `:169`. `ReplayTransport`
  (`:69`) is the fixture-backed implementation (`no fixture for request {fp} in {self.path}`).
  The auditor's evidence line — a run printing `FakeTransport True jev-latest (SYNTHETIC —
  FakeTransport)` — is **not** what the block emits: running the README block verbatim here
  makes the same one call with `10` questions on the wire and prints
  `route=needs_clarification difficulty=0.66 skill=docs-author escalate needs_clarification`
  (the block's only print is `ev.only.summary()`), and `FakeTransport.synthetic is True`. The
  `SYNTHETIC — FakeTransport` string is a raw response field, not documented output, so it is
  recorded as *not reproduced as evidence* while the mislabelling it points at is reproduced.
- why it matters, and why it is low: this is the first thing a reader runs, and its printed
  decisions are synthetic — the transport's own docstring calls them "Never a source of
  reportable numbers". Calling that "replays fixtures" tells a reader they are looking at
  recorded Jev answers. Low rather than medium: `README.md:53` ("Tests replay recorded
  fixtures") and the layout table do separate replay from live, and no result is quoted from
  the quick-start block — this is one mislabelled inline comment.
- to settle it: label the quick start synthetic, or switch it to a committed `ReplayTransport`
  fixture, and extend `tests/test_docs.py` — which already compiles and executes the block —
  to assert that the transport the prose names is the transport the block builds. TEST.
- **fix (`09c2d9b`, build tick 2026-09-17 23:31Z):** the block's comment now reads
  `# deterministic synthetic answers (no model, no fixture): no key, no network. from_env()
  goes live.` and `tests/test_docs.py::test_readme_quick_start_names_the_transport_it_builds`
  asserts that the transport the prose names is the transport the block builds: the line must
  name `FakeTransport`; the **adjacent comment lines** (not just that one line) must say
  `synthetic` and carry the `no fixture` promise and must not say `replay`; and the class must
  agree with the prose — `FakeTransport.synthetic is True`, `FakeTransport is not
  ReplayTransport`, and two instances answer a battery identically (deterministic, not
  fixture-backed). Falsified: against HEAD's README it fails on the auditor's own line
  (`plane = default_plane(FakeTransport())   # replays fixtures: no key, no network.`); the
  per-tick review's mutation (a continuation comment saying `replays recorded fixtures`)
  fails it; so does `(no model) loaded from a` in place of `(no model, no fixture)`.
  Two review items were fixed in the same commit rather than queued: the continuation-comment
  gap (R-002 of the first review) and the inaccurate "hashes the question" wording (R-002 of
  the second) — `FakeTransport` hashes the seed, question id and its own option labels, not
  the instructions, and the prose now says "hash-derived" instead.

### F-013 · medium · The append-only build log overwrote a completed tick's row

- where: `ops/BUILD_LOG.md:15`, rewritten by `221253e` (the F-005 write-back)
- claim: the file's own header — "Append one line per build tick. Never rewrite, never reorder
  — this is the timing record the schedule is tuned from."
- **our verification — reproduced from git history, twice.** At `87c8a50` line 15 is the
  `a240711` tick's own row: `| 2026-09-17 18:06Z | 2026-09-17 18:15Z | F-004 | a240711 | 118
  passed | 9 | findings tick, re-opened F-004 (three contenders, **two** successful acquisitions
  through the hand-back window) …` — a real, separate tick with its own two commits (`a240711`
  the mutation guard, `87c8a50` its write-back) and its own audit report
  (`ops/findings/audit-87c8a50.md`). At `d75780d` and at HEAD, line 15 is the *F-005* tick's row
  (`20:34Z · F-005 (+F-008, F-009) · 243668a`). `git show 221253e -- ops/BUILD_LOG.md` is a
  **1-insertion / 1-deletion** hunk that replaces the one row with the other, and today the
  string `a240711` survives only inside that F-005 row's prose (`audit.sh:29` was already fixed
  in `a240711`) and in this findings file — never as a row. So the 18:06Z–18:15Z tick has no
  timing row at all, and the deletion is silent: nothing in the log or in `ops/BUILD_STATE.md`
  records that a row was removed.
- why it matters, and why medium rather than low: `ops/README.md:50-54` says to re-time the
  lanes from this log, and F-010's remedy *depends* on it being an honest record — `f313492`
  corrected line 14's future end while line 15's row, the one the earlier audit
  (`audit-87c8a50.md`, "ended 18:15Z" written before it was observed) had flagged for the same
  defect, had already been deleted instead of corrected. A wrong number can be rebuilt from
  commit times; a deleted row makes a tick invisible and survives only in git history. It also
  falsifies the one property the file claims for itself, which is why this is a claim-vs-artifact
  gap (medium) rather than doc drift (low).
- scope note: the audit lane did not touch this file; the finding is about the shape of the
  edit, not intent — `221253e`'s message records only F-005's write-back. The F-005 row itself
  is otherwise honest (its end is `—`, per F-010's remedy).
- to settle it: restore the lost row from `87c8a50` with its end recorded as unknown, then pin
  append-only the way the repo pins the trace file — a doc test asserting the committed log
  begins with its previous revision's content (`Path.read_text().startswith(...)`, the shape
  `tests/test_trace.py:112` uses) — or state in the header that rows may be corrected in place.
  TEST.
- **fix (`09c2d9b`, build tick 2026-09-17 23:31Z):** both halves, and the rule the header
  needed. The row is back at its chronological position, its summary prose verbatim from
  `87c8a50` with the end and duration cells recorded as `—` (they were written a minute ahead
  of the event — the `18:15Z`/`9` cells that the same audit had already flagged as F-010, so
  they are not restored as evidence) and a note naming the restore and the tick's own
  write-back commit, `87c8a50`, whose `%cI` is `18:14:17Z`. The log's header now states the
  rule the tests pin: a *cell* may be corrected when it records something never observed, a
  *row* is never deleted, replaced or reordered.
- **evidence (`tests/test_docs.py`, 3 tests, suite 189 → 193):** (1)
  `test_the_row_a_tick_overwrote_is_back_and_carries_no_unobserved_end` — the 18:06Z row
  exists, names `a240711`, and its end and duration cells are `—`; against HEAD's log it fails
  (`the 18:06Z tick's row is missing again`). (2)
  `test_the_build_log_never_loses_or_reorders_a_row_before_it_commits` — the pre-commit gate:
  every row identity HEAD committed is still present, in file order, in the working tree; it
  fails when a committed row is deleted from the tree (demonstrated: removing the 15:06Z row
  reports `a row was deleted or reordered: [('2026-09-17 15:06Z', 'Q1 (+F-001, F-006)')]`).
  (3) `test_the_only_row_this_log_ever_lost_is_the_one_f013_restored` — the half that is not
  tautological after a commit: it walks every revision of the file
  (`git log --format=%H -- ops/BUILD_LOG.md`, 16 of them) and compares the **complete loss
  mapping** against `LOST_ROWS_RECORDED = {("2026-09-17 18:06Z", "F-004"): ["87c8a50→221253e"]}`
  with `==`, so a row lost, restored and lost again is a second transition and fails. Keying by
  transition, not by row, is the second review's remedy (a `set` of keys collapsed exactly that
  recurrence).
- **what the measurement showed, and why the identity is only (start, queue):** with that
  identity, the file's whole history is pure appends apart from the one transition F-013
  records. Widening it to the commit/tests/summary cells surfaces two further transitions on
  the `17:08Z` row (`170d380→4cae6f1`, `d75780d→f313492`) which are the permitted in-place
  corrections of F-010's own remedy, not losses — so the row identity deliberately excludes
  those cells and the header states the correction rule instead of pretending it never happens.
- **residual, queued as `Q18` in `ops/BUILD_STATE.md` (the third per-tick review's own
  words):** the identity covers only start and queue id, so a wholesale replacement that keeps
  those two cells passes. The review's remedy — "include stable cells such as commit and test
  result in row identity, with explicit exceptions for documented historical corrections" — is
  the queue item, because it needs the correction map the measurement above produces.

  ---

### F-014 · medium · The diagnosis rule is documented as a pure margin, and its floor had no test

`src/decision_plane/policy.py` decides which failure diagnosis leads with:

    decisive = top_p >= t["signal_floor"] and (top_p - runner_up) >= t["signal_margin"]

The comment immediately above `signal_floor` said "Diagnoses compete with each other rather than
against an absolute bar"; README:151 said "Absolute bars survive only for the *safety*
overrides"; PLAN said the same twice. `signal_floor = 0.35` **is** an absolute bar on the
diagnosis path, and it is not one of the safety overrides (those are `_OVERRIDES` —
`actually_succeeded ≥ 0.70`, `needs_person ≥ 0.65` — applied by a separate branch). The rule is
margin **and** floor.

It does not move a reported number: the case the documentation argues from (0.58 leading 0.24)
clears both conditions, so the story it tells survives, and declining to act on a wide lead among
negligible values (0.30 vs 0.02 — fifteen to one) is defensible. The defect is that three places
described a rule the code did not implement, in the module whose verbatim verdicts every reported
metric is computed from, and that nothing pinned either condition.

Verification, reproduced here rather than asserted:

    PYTHONPATH=src:/tmp:. .venv/bin/python -m pytest tests/test_policy.py -p floor_mutator --floor 0.0
    → 24 passed   # the floor deleted — the suite is green, so nothing guarded it
    --floor 0.59  → test_a_clear_leader_wins_even_below_an_absolute_bar FAILS

So the floor was guarded in one direction only (it could not rise past the README's own case) and
its *purpose* — the half the comment denied — was unguarded: the suite accepted the rule the
comment described. No test in the suite mentioned `signal_floor` or `signal_margin` at all.

Fixed by correcting the three statements (`policy.py`, README, PLAN — including the code comment,
which is where the false claim was most likely to be believed) and pinning both halves:
`test_a_wide_margin_among_low_values_is_not_a_decision` (floor: 0.30 vs 0.02 escalates) and
`test_a_leader_inside_the_margin_of_its_rival_is_not_a_decision` (margin: 0.50 vs 0.45
escalates). Each now fails when its half is removed — floor→0.0 fails one test, margin→0.0 fails
two. The margin test records why its rival must be a *competing diagnosis*: `needs_reasoning` is
not in `_DIAGNOSES`, so naming it as the runner-up tests nothing about the margin. The first
version of that test asserted `escalate_model` and got `retry_same`; the code was right.

### F-015 · medium · `normalize()` accepts a response it cannot defend

**Fixed 03792b3.** `validate_answers()` requires the returned id set to equal the requested set, the
kind to match the question, a choice to be one of its own criteria, and a noul/score answer to carry
its number; `ask()` raises `BadResponse` carrying the call's tokens/latency/`$` when it cannot, and
the plane records that as a trace row before re-raising. Every replayed fixture response passes the
validator unchanged, so it refuses only what does not fit.

Reproduced here on a fake in-memory transport, no network:

    empty answers   {"answers": {}, "usage": {"input_tokens": 77}}         -> ACCEPTED, ids=[]
    malformed       {"answers": [1, 2, 3], "usage": {"input_tokens": 88}}  -> AttributeError, after send()

`normalize()` returns whatever sits under `answers`. Nothing checks that the answer ids equal the
requested ids, that each answer's kind and choice is one its `QuestionSpec` asked for, or that the
set is non-empty; the auditor additionally drove an unasked id and an out-of-criteria choice
through, and both were accepted. The malformed case raises *after* `send()` and there is no
`BatchResult`, so a paid response's `input_tokens` and latency reach neither the batch nor the
trace. Successful-path arithmetic is right (tokens × `USD_PER_INPUT_TOKEN`), so this is
response-domain validation, not accounting.

Not fixed here. Fix: normalize into a temporary result, require the answer id set to equal the
requested set, validate each answer against its spec, and raise a typed post-send failure that
still carries measured latency and reported usage.

### F-016 · medium · The estimator's provenance is 34 readings, not 55

`state.py:35` says the constant was "fitted against 34 live `usage.input_tokens` readings … over
request sizes from 556 to 3,109 characters" and that the formula "predicts the held-out points to
~1 token". README:190 says "Fitted on 55 live readings" — the 55 counts the fit *and* the 21
held-out points together. The quoted formula also no longer describes the current request schema:
over the longest recorded request (4,155 chars, 1,424 billed) it predicts 1,128, a shortfall of
296 (`268 + 4155/4.83 = 1128.2`, re-derived here). The shipped guard is more conservative than the
formula and does hold (0 under-reads over 89 recorded requests, tightest margin 68 tokens), so
this is a provenance-and-staleness defect, not a safety one.

**Fixed `790ed9c`.** Both halves, and the evidence the finding itself named. A new recording
instrument (`bench/record_estimator_range.py`) made five live calls deliberately outside the
span every previously recorded request sat inside — 91, 191, 8,791, 19,791 and 29,791
characters against a previous 538–4,155 — and committed them with their billed `usage` as
`tests/fixtures/estimator_range.json`. Three tests guard the claim now: the fixture must hold
rows below the fit and above everything recorded before it (so deleting it fails, measured);
the production guard (`DecisionState.inspect`, not `estimate_request`) is asserted never below
billed usage *on those rows*, tightest margin **76 tokens** at the 91-character state; and the
quoted formula is pinned as **not** the guard — re-derived over all 94 recorded requests it
runs up to 54 tokens low inside the span it was fitted over and 835 low at 29,791 characters.
`state.py` and `README.md` now say that instead of "(predicts the held-out points to ~1
token)". The `1bbcf09` wording half (34 readings, not 55) is unchanged. Suite 336 → **344**
(5 new parametrized rows + 3 tests), and the four `N tests` claims moved with it. Falsified:
deleting the fixture fails the two new tests and nothing else; `CHARS_PER_TOKEN` 4.0 → 8.0
fails the new out-of-range guard test *and* the pre-existing never-below tests.

### F-017 · medium · The read-boundary test does not guard reads

**Fixed c548e4e.** Reads are watched where they happen — every `AnswerView` accessor funnels through
`raw()`, so a recording subclass sees them — and both directions are pinned (a satisfied result reads
no gated answer; a failed one does). Separately, `QuestionSpec` now refuses a non-`Gate` `gate` and
serializes itself as JSON at construction, so a callable fails at the mistake instead of at the
transport.

`test_failure_questions_are_not_read_when_the_call_succeeded` asserts the *decision*; it never
observes whether a gated answer was read. An implementation that eagerly read and discarded every
gated answer — the exact thing Q20/Q23 made the plane stop doing — would leave it green. The
shape that works is an `AnswerView` that raises (or counts) on access to a gated id. This is the
same pattern as F-014's floor and the A-1 legacy branch: a test whose name outruns what it checks.

Separately, re-derived here: `QuestionSpec("x", "noul", "…", {"true": "y", "false": "n"},
gate=lambda: True)` constructs successfully — runtime validation covers `kind` and part of
`criteria`, not the serializability of the rest — and the auditor showed `to_wire()` preserving
the callable, which then fails at `json.dumps` time rather than at the boundary.

### F-018 · low · "All thresholds in one dict" is narrower than that

Two numeric decision boundaries live in control flow, outside `THRESHOLDS`, and both change what
the plane does: `facts.get("exit_code") == 0` and `http_status < 400` (re-derived by grepping
`policy.py` for comparisons outside the dict — the only two). They are protocol facts rather than
tunable knobs, which is a defensible reason to keep them out — so the claim, not the code, was
corrected in `1bbcf09`.

### F-019 · medium · Q16's escape hatch cannot tell a clean exit from a failed call

**Fixed 132a491.** `digest()` carries `stderr_present`, the rule requires it, and five shapes are
pinned (clean accepted; stderr-present, nonzero exit, exception and HTTP 500 all escalate).
Narrowing only — a facts dict without the key behaves exactly as before.

Reproduced here: with `exit_code = 0`, `exception_type = None`, `http_status = None` and
`text = "fatal: operation failed"`, the plane returns `accept` at diffuse confidence 0.42 with the
reason "code observed a clean exit" — byte-identical to the genuinely clean case. The escape hatch
consults only exit code, exception type and HTTP status; the host's own success criterion
(`RawResult.ok`) additionally requires no `stderr`, and that fact is never passed down, so a call
the host classifies as failed can be accepted. The existing test flips only `exit_code`.

Also recorded: the claim that Q16 and Q23 were both "fitted on dev cases" is false for Q23, which
came from M4 `task-019` across all four provider×run combinations — the code comment says so
plainly, the shorthand did not. Corrected in the brief; no threshold or holdout was touched by
either change.

Fix (open): pass a normalized `ok` (or at least `stderr_present`) through `digest()` and require
it in the escape hatch, with tests for all four failure shapes.

### F-020 · medium · The digest boundary checks presence, not type

**Fixed 132a491.** `DIGEST_TYPES` declares every field's exact type and `check_digest()` runs at
the boundary, with `bool` refused where an int is required and a test asserting the schema covers
exactly `DIGEST_FIELDS`.

`digest()`'s field set is enforced — every missing field raises, re-derived by the auditor for all
eleven. Types are never checked: a hand-built record with `retry_count="many"`,
`exit_code="zero"` and `recent_actions="not-a-list"` reaches transport (`transport_calls=1`,
auditor's reproduction; the code path re-read here — `hooks.py` validates keys, and nothing
validates values). "The boundary is the field set itself" is therefore half the guarantee it is
quoted as: present-but-wrong types can carry a string where policy conversion expects an int, and
Python equality (`False == 0`) makes the Q16 branch reachable from a bool.

Fix (open): one runtime digest schema shared by `digest()` and `project_tool_result`, exact
nullable scalar/list types, explicit `bool`-rejection where an int is required, and tests
parameterized over every field.

### F-021 · medium · The plane's own call count was unpinned

`loop.py` claims "the only difference is whether **one** `evaluate()` fires at turn start and one
line is added to the system prompt", and M4's plane-on arm is charged for the plane's calls. Nothing
counted them. Firing `evaluate()` twice at turn start — verified twice, file restored hash-checked
each time — left **335 passed**, because `record.decisions` takes one summary whichever call won and
no test observed the requests themselves. A regression that doubled the plane's calls would have
doubled the cost M4 attributes to the plane, silently.

Found by the M2/M3 pass (`ops/CLAIMS_M2M3.md`, C-109), which asked the second question of every
claim: does the test guarding it actually fail when the claim is broken?

**Fixed e92edc6.** `test_the_loop_calls_the_plane_once_per_event_and_no_more` records the plane's calls
in a run whose tool fails once and recovers — measured first (1 `turn_start`, 2 `post_tool` for two
attempts, 2 model calls), then asserted. Under the mutation it is the **only** test that fails, which
is the point: the guard did not exist.

### F-022 · low · The hostile-tool table's shapes and names

`tools.py`'s docstring table is the map of what M3 is testable against, and it is nearly right:
six of the seven shapes match their tools when every tool is called and its `digest()` record read.
`broken_upstream` produces **503**, not the 500 the table claimed — worth more than a typo, because
503 conventionally reads as retryable while this tool exists to prove that retrying it is waste.

The table also listed *implementations* (`flaky_network`, `read_missing_path`, …) while the registry
registers them under ordinary names: `fetch` → `FlakyNetwork`, `fetch_api` → `rate_limited`,
`open_doc` → `read_missing_path`, `list_repos` → `needs_credentials`, `run_migration` →
`broken_upstream`, `search` → `search_no_matches`, `deploy` → `ambiguous_deploy`. The indirection is
deliberate — the model chooses a tool by name, and `flaky_network` would hand it the answer — but a
reader (this pass included) looks for the table's names in the registry and finds none of them.

**Fixed f6bc2ca.** The shape is corrected, the mapping is in the module docstring, and "a third of
this registry" is seven of nine.

### F-023 · high · The triage gate's evidence no longer matches the code that scores it

`PLAN:293` states: "**Failure triage gate: PASS**, on 20 sealed held-out cases neither the thresholds
nor the rules were fitted on." That result is **not reproducible with the current tree**:

```
$ PYTHONPATH=src:bench .venv/bin/python bench/triage_eval.py --set holdout --replay
KeyError: 'no fixture for request 74b3a8c504d6c5ea in tests/fixtures/triage_holdout.json.
The state or questions changed since it was recorded — re-record with RecordingTransport.'
```

Isolated to a single cause, by experiment: with **only** the `stderr_present` field that F-019 added to
`digest()` removed, the same command prints `GATE: PASS`; with it, the fixture has no matching entry.
A fact added to the digest record is part of the state, the state is half of `fingerprint(state,
questions, model)`, and every recorded fixture is keyed by that fingerprint — so **any change to the
state shape invalidates the whole recorded corpus**, which is the design working as intended and a
re-recording cost that has to be planned for.

**Why it went unnoticed:** the suite stayed green (344) across the change, because `test_replay.py`
replays *recorded requests* against recorded answers, while `triage_eval.py` recomputes the
fingerprint from the *live* code path. The two check different things, and only the second one can
notice a state change. The eval failed loudly the first time anyone ran it — this pass.

**Fixed f1b5991.** Both sets were re-recorded live with the present code and the gate re-run: `GATE: PASS`
on all three passes, with the published table reproduced exactly (80% acceptable, 65% exact, 60% class
against a 45/10/35 baseline). 84 cases × 3 passes = 252 recorded calls, 351,621 input tokens, $0.0148.
PLAN carries the re-run's provenance now, so the PASS describes the code that scores it. Leave this
paragraph's original wording below as the record of what was wrong. (Original note: the fix is evidence, not code: re-record both triage sets with the current code
(`--record`, live Jev calls — `TYPESAFE_API_KEY` is in the repo `.env`, so no new credential is
needed) and re-run the gate on the dev set and the sealed holdout. Roughly 30 dev + 20 holdout cases,
one call each at ~$0.0005 — cents, but it is a live spend, so it is the operator's call. Until then
`PLAN:293`'s PASS describes an older state shape and Q16/Q23/F-019 are un-re-gated: the rules moved
after the gate ran, which is the other half of why the result must be re-established rather than
re-quoted.

### F-024 · medium · A directive could be two lines and no test would notice

`loop.py` claims the actions code cannot invent are "executed by adding **one**
`[recovery=<action>]` directive line to the message the model reads next". Making that line two
lines left **all 428 tests green**: the existing tests assert the directive is *present* (by content
and by `in`), never how many lines were added. The same shape as F-021 one layer down, found the same
way — by mutating the enforcement and asking what failed.

**Fixed f1b5991.** `test_a_directive_is_exactly_one_line` pins the count and the content, and fails
under the mutation.

### F-026 · low · The F-020 one-liner sat on F-021's row (entered as F-025, renamed)

- where: `ops/AUDIT_FINDINGS.md:85-86` (the summary table — the one place status lives)
- claim: every row of that table is `| id | sev | status | one line |`.
- **our verification:** row 85 reads `| F-020 | medium | FIXED 132a491 |` — id, severity and the
  status/sha cells are all correct, the **one-line cell is empty**; row 86 then carries F-021's own
  one line *plus* a second cell that is F-020's one line verbatim ("The digest boundary checks that
  fields are *present* … reaches transport"). `git log -L 85,86:ops/AUDIT_FINDINGS.md` attributes
  the change to `79eb6ee` ("docs(ops): record the M2/M3 claim pass and close F-021, F-022",
  2026-09-18 07:58:37Z), and that commit's own diff shows the text moving off F-020's row onto
  F-021's — so this is a paste that landed one row short, not a lost finding. Both shas in the two
  rows resolve (`git cat-file -e 132a491^{commit}`, `… e92edc6^{commit}`), the ids are intact and in
  order, and **no status is wrong**: the harm is that a reader cannot tell from the table what F-020
  was, nor that F-021 is one finding rather than two. Reproduced here by reading the two lines, not
  taken from any auditor — this tick's auditor produced no report at all.
- **fix (`058a824`, build tick 08:54Z→08:58Z):** one commit, and the two cells moved as stated —
  F-020's one line is back on F-020's row and F-021's row carries exactly one cell again
  (`grep -c '^| F-'` → 25 rows, each `| id | sev | status | one line |`). Ids, severities and status
  shas were never wrong, so **no status moved** and the repair touched no finding but this one. The
  tick row says the correction out loud, as this finding asked. One correction to the finding
  itself, recorded rather than silently read past: its `where` line cites rows `85-86`, which was
  true of the file *before* this lane's own 11-line entry was prepended; the rows are now `96-97`,
  and after Q27's de-duplication they are `96-97` still — the preamble is untouched.
- **adjacent, no new id — Q27's own measurement has drifted, and is now restated and landed:**
  when this finding was entered the file held **36** `### F-` headings against **24** unique ids
  (Q27 records 34/22), F-010 three times and F-011…F-020 twice each. Q27's acceptance target was
  restated from "back to 22 headings" to **25 headings** in this tick's write-back, and Q27 landed
  at **`f742b09`**: measured after, **25 headings / 25 unique ids / F-001…F-025 in order**, all 24
  non-F-010 bodies byte-identical to the copy kept, F-010's three *distinct* copies merged under one
  heading rather than dropped, and the one unexpanded `{sha}` placeholder replaced with `618403c`.
- **correction (Q28, tick 2026-09-18 09:03Z) — this finding's own text was split by the commit that
  renamed it.** `fd6e0c4` inserted the id note below into the *middle* of the bullet above, one line
  after the word `**36**`, so the tail of that sentence became a markdown heading whose id cell reads
  `F-` — the board briefly carried **27** `### F-` headings against **26** ids, and the sentence about
  Q27's measurement began mid-phrase. That commit's message states "Verified after: 26 rows, 26
  unique ids, 26 detail headings, no duplicates"; the first two were true, the third was not measured.
  The sentence is rejoined here, the id note now sits after the bullet rather than inside it, and
  `tests/test_docs.py::test_the_findings_board_has_one_well_formed_heading_per_id` pins the shape from
  now on (every `### F…` heading carries a numeric id, ids are unique, and the heading set equals the
  summary table's id set). The test fails on the pre-repair file with `malformed=['F-\`']`. Landed
  `0698c01`, suite 429 → **430**.

**Id note:** this finding was entered as `F-025` by the audit lane in the same hour this
session filed the M4-variance finding as `F-025`. Ids are single-use, so this one is `F-026`;
its row and text are otherwise unchanged.

### F-025 · medium · The M4 quality effect sizes are inside the noise, and that had never been measured

The M4 verdict is reported as a LOSS, correctly and per honesty rule 3 — but the section above it
quotes effect sizes (a 5.9-point fall in success with irrelevant context; 13.3% unnecessary
recovery) as though they were properties of the plane. They are not established to that precision.
Rendering the *same* metric table from all four committed artifacts — identical code, identical 100
tasks, two passes per provider — gives:

| plane-off → plane-on | glm pass 1 | glm pass 2 | qwen pass 1 | qwen pass 2 |
| --- | --- | --- | --- | --- |
| task success rate | 79→84 | 47→47 | 75→79 | 33→32 |
| success with irrelevant context | 85.3→82.4 | 47.1→41.2 | 73.5→**76.5** | 26.5→20.6 |
| spurious tool load rate | 10→**0** | 10→**0** | 10→**0** | 20→**0** |
| LLM calls / task | 2.88→2.19 | 1.86→1.62 | 3.08→1.98 | 1.57→1.35 |
| unnecessary recovery on healthy tools | 0.0→3.3 | 0.0→3.3 | 0.0→13.3 | 0.0→3.3 |
| run error rate (any source) | 13→14 | 48→49 | 18→**14** | 63→63 |

Two passes of the same code differ by **32 points** on task success in the same arm; the
irrelevant-context slice **flips sign** (qwen pass 1 favours the plane by 3.0); one pass has the
plane reducing run errors 18→14. The readings that hold in all four are the efficiency ones:
spurious tool load to 0.0% every time, calls/task down every time, the recovery residual
0.0%→3.3% except in one pass.

**Why this was worth measuring rather than acting on.** The obvious next step was a recovery-policy
refit to remove the loss. It is not justified: the numerator is **1–4 cases over 100 tasks** (the
first-tool-call join gives a single `ok=True, recovery=different_tool` case for glm), the slice's
sign is not stable, and the two passes disagree by more than the effect. Fitting thresholds to that
would fit provider variance — and it would do it on the benchmark corpus, which rules 4 and 5
reserve for validation. Recorded in README's limitations with the table, and the recommendation
changed to a clean re-run at a healthy upstream (Q22/Q24): pass 2's baselines were measured with
48–63% of runs erroring.

**Fixed here.** README carries the table and the conclusion; the verdict is unchanged (LOSS as
recorded). No threshold moved.

### F-027 · high · The verdict is not derivable from the table above it

The third pass's glm table (clean: 99 of 100 matched pairs, 1% run errors) reads:

| metric | plane off | plane on |
| --- | ---: | ---: |
| task success rate | 91.0% | **94.0%** |
| wrong tool/skill rate | 6.0% | 6.0% |
| spurious tool load rate | 10.0% | 10.0% |
| success with irrelevant context | 91.2% | 91.2% |
| wrong tool with irrelevant context | 8.8% | 8.8% |
| unnecessary recovery on healthy tools | 0.0% | 0.0% |

— and its verdict line says: *"LOSS — plane-on quality is lower on success with irrelevant context; cost or latency
cannot redeem it."*

The table shows that metric **equal**, and re-deriving it with the report's **own** `_success` predicate confirms it:
**31/34 in both arms, 91.176% each**. The verdict is computed from `_COMPARISONS`, which compares integer counts, and
the count it flags is taken over a subset the table does not display — so a difference the reader cannot see, on the
one axis the verdict names, overrides a **three-task** whole-table gain the reader can see.

Two defects, one visible and one structural:

1. **Subset mismatch.** The table and the verdict measure different populations, so no reader can check the verdict
   against the numbers printed beside it. That is the same failure this project keeps finding in its code: a claim
   that does not follow from the evidence in front of it.
2. **No weighting, no magnitude, no noise test.** `if regressions: return "LOSS"` — any single negative count on any
   tracked metric is decisive, regardless of size, of what the other metrics did, or of the run-to-run spread F-025
   measured (32 points on task success between passes of identical code). A one-task move in a 34-task slice is
   enough to title a run a loss.

**What it is not:** a fix in search of a friendlier verdict. Recomputing the *earlier* passes under defect 1 changes
their verdicts only where their tables show the regression too — the r2 pass's slice genuinely fell (47.1→41.2,
26.5→20.6) and stays a LOSS. It is the clean pass whose verdict is wrong, and it is wrong in the direction that
matters: the run with the best sample (99 pairs) and the plane's best reading is the one filed against it.

**The second provider separates the two defects.** qwen's third-pass verdict names *task success* —
  84%→83%, a regression its own table **does** display — so that half is derivable and the rule is not
  uniformly broken. glm's verdict names a metric its table shows equal (31/34 vs 31/34, re-derived with
  the report's own `_success`). So defect 1 (subset mismatch) is provider-specific in its effects but
  structural, and defect 2 (any single metric, no magnitude or noise test) is what makes a one-task
  difference able to decide a 400-run pass.

**Recommended, not done here** — because both halves change what the project's headline verdict *is*, and that is the
operator's call, not a builder's. Minimal fix: compare the same populations the table prints, so the verdict is
derivable from what a reader can see. Separate and larger judgment: what a verdict may rest on (a tolerance, two
metrics agreeing, or the noise floor), which is a policy decision and belongs written down.

- **re-check (`84adcd3`, this lane) — still reproducible, and on a larger run than the one that
  filed it.** The third pass's glm half (`bench/results/m4-r3.jsonl`, 315 rows and *still being
  appended to* while this tick ran) re-derives the finding exactly: the printed whole-table
  slice is `31/34` off and `31/34` on — **91.176% each, identical** — the matched-pair slice is
  `31/33` vs `30/33`, whole-table task success is `91.0% → 94.0%`, and 99 of 100 pairs matched.
  `_outcome` returns `LOSS — plane-on quality is lower on success with irrelevant context`, i.e.
  it titles the run on a metric the printed table shows as equal, over a population that table
  does not print, and overrides a three-task whole-table gain it does show. Both structural
  defects were re-read at `bench/report.py:414-424` (any single regressing count is decisive; no
  magnitude or noise test) and `:586-599` (the verdict's inputs are the matched subset, the
  table's are the whole arms). No status change needed — the table already reads `OPEN`.
- **fix (`4033223`, build tick 2026-09-18 10:58Z):** defect 1 (the subset mismatch) is closed the
  way the finding asked, and **without moving the verdict**, which the finding's own text reserved
  for the operator. `bench/report.py` factors the metric table into `_metric_rows(off, on)` and
  prints it **twice** per provider: once over each arm whole (labelled as such) and once over the
  matched pairs the verdict is computed from, headed `**Matched pairs, the population the verdict
  uses:** N of M provider/task pairs`. The verdict line is byte-identical; what changed is that the
  numbers it names are now printed beside it. Measured on the committed artifacts, `m4-report.md`:
  2 metric tables before (one per provider), **4** after; the whole table is unchanged row for row.
  The `glm-5.3` r2 half is the worked case — whole-table irrelevant-context success `47.1% → 41.2%`,
  matched-pair `93.8% → 81.2%`, and the verdict's `LOSS — … success with irrelevant context` now
  points at a row a reader can see. Pinned by
  `tests/test_benchmark.py::test_the_verdict_is_derivable_from_the_population_printed_beside_it`,
  which re-derives the matched metrics with the report's own helpers and asserts they are the
  numbers in the verdict's section; its first assertion (`== 2` tables for one provider) is what
  fails pre-fix. Both committed reports were regenerated, and the regeneration test still passes.
  **Defect 2 (no weighting, no magnitude, no noise test — `if regressions: return "LOSS"`) is
  untouched**, because it changes what a verdict may rest on and the finding says that is the
  operator's call; it is queued as **Q29** in `ops/BUILD_STATE.md` in the finding's own words.
  Suite 432 → **433**.

### F-028 · low · "Every tool result gets one `post_tool()` judgment" is false past the recovery cap

- where: `README.md:116` (the M3 milestone row), `docs/PLAN.md:170` (the module table) and
  `docs/PLAN.md:384-385` (the M3 section), against `src/demo_agent/loop.py:530-537` and the
  qualification that already exists at `README.md:165-170`.
- claim: M3 is **done** and "every tool result gets one `post_tool()` judgment"; the plan states
  the same as M3's rule ("Every tool result is followed by one `post_tool()` judgment"), and
  `loop.py`'s own module docstring repeats it unqualified at `loop.py:15`.
- **our verification (this lane; the failed `84adcd3` run asserted the same gap, but a run that
  produced no report is not a source, so this id rests on the measurement below):** driving the
  loop through its own test helpers — `AgentLoop(_keeps_calling(4), demo_registry(),
  plane=_always_redirect(), max_recoveries=3)` — gives `tool_results=4 recoveries=3
  non_accept=3 budget_spent=True`: **the fourth result is never judged.** `_keeps_calling(5)`
  reads the same (`5/3/3/True`), and `_keeps_calling(2)` under the same cap reads
  `2/2/2/False`, so it is the cap and not the path that stops it. The mechanism is
  `loop.py:535-537`: once `sum(r.action != "accept" for r in record.recoveries) >=
  self.max_recoveries`, the loop sets `record.recovery_budget_spent = True` and returns
  **before** any plane call — so the judgment is neither made nor paid for.
- why **low**, not medium: the behaviour is deliberate, tested (`tests/test_loop.py:229-310` is
  Q25's own block) and *documented* — `README.md:165-170` ("past it the plane stops being
  consulted"), `loop.py:530-534`, and the `recovery_budget_spent` field all say so. What drifts
  is the unqualified definition-of-done row and the plan's M3 paragraph, which a reader meets
  first; nothing a reader computes from those is wrong, because the record carries the flag.
- adjacent, no id: the claim-audit brief `ops/CLAIMS_M2M3.md` C-104 grades this claim
  **REPRODUCED** in its operator results (`:84-87`) on a run "where `fetch` fails once and
  recovers" — one failure, which never reaches the cap — so that verdict is true *inside the cap
  only*. Recorded here rather than raised as a second finding.
- to settle it: qualify the four places the way `README.md:165-170` already does ("one judgment
  per result until the recovery budget is spent"), and if the count is meant to be load-bearing,
  pin it with a test that fails when a fourth result goes unjudged for any *other* reason.
  Doc-only as written — no code change follows from this finding.
- **fix (`9b086c4`, build tick 2026-09-18 10:58Z):** all four places are qualified, in the
  README's own words ("one judgment per result until the recovery budget is spent") —
  `README.md:116`, `docs/PLAN.md:170`, `docs/PLAN.md:384-385` and `loop.py:15`, the last naming
  `DEFAULT_MAX_RECOVERIES` and Q25 as the mechanism. The unqualified sentences are **replaced**,
  not annotated: the test asserts each of the three documents carries the qualification *and*
  that none of the four old fragments is still present, so a reverted sentence fails rather than
  sitting beside the qualifier. The count was not made load-bearing (it is not — the record
  carries `recovery_budget_spent`), so no behaviour test was added; the pin is
  `tests/test_docs.py::test_every_place_that_promises_one_judgment_per_result_qualifies_it`,
  whose positive assertion matches **0 times in all three files at HEAD** (the qualification
  phrase did not exist before this commit). Suite 432 → **433**.

### F-029 · low · The plan's fixture count is now three times the real one

- where: `docs/PLAN.md:199` — `fixtures/    # [x] 55 recorded requests+responses`
- **our verification (this lane):** counting what the directory actually holds, through the
  transport's own reader, `read_fixture` — keyed on the request fingerprint, so it counts one
  entry per recorded request+response pair — gives `triage.json` 128,
  `triage_holdout.json` 40, `spike.json` 5, `estimator_range.json` 5: **178 unique recorded
  requests** in 509 lines across the four files. The line understates the directory by 3.2×.
- **where 55 came from, measured rather than guessed:** reading the fixtures as of `4cae6f1`
  (`git show 4cae6f1:tests/fixtures/triage{,holdout}.json`, then the same reader) returns **50**
  triage entries — the 30 + 20 that F-001 also recorded — which with `spike.json`'s 5 is exactly
  **55**, and `ops/findings/audit-4cae6f1.md:66` reads "all 55 recorded entries" on the same
  commit. So the number was true when written and the Q15/Q7 re-recording grew the triage set
  without moving it; `git blame` shows `docs/PLAN.md:199` unchanged since `864e69c9`.
- why it is **low**, and what it is not: no stated *result* rests on the count, and the line is a
  comment in a file table rather than a claim about a measurement. It is the F-022 class (a table
  naming the wrong shape) and the F-005 class (a stale count a reader will quote rather than
  recompute) — not a falsified result.
- to settle it: state the count the directory can produce, or drop the number and say what it
  holds. If the 55 is meant as the count *at the moment that item was ticked*, it has to say so,
  because every other line in that table describes the present. Doc-only.
- **fix (`9b086c4`, build tick 2026-09-18 10:58Z):** the line now states what the directory can
  produce and breaks the total down —
  `# [x] 178 recorded request+response pairs (triage 128, holdout 40, spike 5, estimator 5)` —
  rather than a bare number whose vintage is unstated. Pinned by
  `tests/test_docs.py::test_the_plan_states_the_fixture_count_the_directory_holds`, which counts
  the directory the way the transport does (`read_fixture`, keyed on the request fingerprint) and
  refuses a line whose number disagrees; it reads 178 here on all four files.

## Recorded as UNVERIFIED — not findings, no id, no status

Kept here rather than dropped, because an item we cannot check is not the same as an item that
passed. Neither of these is a gap of the F-001/F-008 kind (a claim presented as reproducible
from this repo); both are labelled as what they are in their own text, so neither gets an id.

- **The `efc3683` live-provider matrix and the live Jev probe.** `ops/BUILD_STATE.md:73-92`
  reports a 12-model two-round tool-loop probe and picks `qwen3.8-max` + `glm-5.3` for M4; the
  blockers table (`BUILD_STATE.md:127`) reports 10 judgments in 321 ms for `$0.000049`. **The
  audit lane could not reproduce any of it** — the charter forbids live/paid calls, and
  `git grep -l 'qwen3.8-max' HEAD` matches only `ops/BUILD_STATE.md`: no sanitized transcript,
  request/response pair, timing or usage record is committed, and `find traces -type f` is
  empty. Recorded as UNVERIFIED, not as a defect: the matrix is labelled "Probed by hand", so
  honesty rule 1 (label provenance, carry the caveat) is met on its face, and this is
  operational input for M4 rather than a result the docs present as repo-reproducible. Its
  *provenance claim* is what cannot be checked offline, and M4's provider axis rests on it. A
  committed probe artifact (model, request shape, response or error, timing, usage, key
  redacted) would make it auditable; until then, treat the matrix as a hand report.
- **The orphan report `ops/findings/audit-4da4729.md`** (untracked, and the only audit output
  in `ops/findings/` that no `AUDIT_STATE.md` row accounts for). It is outside this tick's
  committed range and was not treated as a source for any id or status here. Its four
  substantive findings were all independently re-derived by this tick's run and by our own
  reproduction, which is corroboration, not provenance.

### F-030 · medium · The M4 quality prose was read off the wrong population

Fixed in `6d9f768`: `README.md` now carries both populations for each M4 table, with the matched-pair row labelled as the population the verdict uses, and the three-pass synthesis restated on it (task success glm +2.3, 0.0, +2.0; qwen -2.5, -2.7, -1.1). The per-metric run-to-run spread that a delta must clear is measured in `ops/probes/2026-09-18-verdict-population.md` and handed to Q29 as its evidence. The earlier operator reading that the LOSS verdicts were overstated is superseded: on the verdict's population they are substantiated.

### F-031 · medium · The verdict could not express "same quality, fewer calls"

Found by operator while implementing Q29. `_outcome` reaches its efficiency branch only when `on["net_usd"] < off["net_usd"]` and `on["wall_p50"] <= off["wall_p50"]`. Both arms are served by a flat-rate provider, so `net_usd` is 0.0 on both sides and the branch is unreachable for the artifacts it is meant to judge; the metric dicts also do not carry the call count or the p95, so nothing else can stand in for it. Measured on the clean pass: calls/task 3.29 -> 2.61 (glm) and 3.37 -> 2.27 (qwen), net cost unchanged, p95 26818 -> 31026 and 43929 -> 40966 ms (worse on both). The honest verdict for that pass is therefore "equal quality, fewer calls, no cheaper and a worse tail" -- and the report currently has no way to say it. Fix requires the builder to expose calls/task and p95, and the branch to rest on the resolved call saving while naming the cost and tail as counterweights.

### F-032 · high · A one-task move cleared a nine-point spread

Fixed in `bc45661`. The clean pass's only resolved-looking move was `qwen`'s spurious-tool rate: one task on a six-task denominator, where one task is 16.7 points against an 8.9 point spread, so the gate could never have failed it. `_outcome` now also requires a move to be at least two tasks and prints the count beside the points. **Residual:** a two-task move still decides a verdict, and every verdict now prints its count so that is visible — an explicit minimum-effect rule remains an operator decision.

### F-033 · medium · The README's headline stated the opposite of the reports

Fixed in `bc45661`. `README.md`'s headline and milestone table still said both runs return LOSS and M4 was "done twice", 75 lines above a correct statement, contradicting the three committed reports; two rows of the first-pass table also mixed whole-arm and matched-pair figures unlabelled (F-030's failure mode recurring inside F-030's fix), and the matched rows lost the table's indent.

### F-034 · medium · The spread floor was measured across two different revisions

Fixed in `bc45661`. `ops/probes/2026-09-18-verdict-population.md` called its spread table "identical code, two passes"; the first-pass artifacts carry no `code` stamp at all (measured) and the second ran at its own stamped revision, so the floor conflates a policy change, provider availability and variance from n=2. Caption corrected, direction noted as conservative, and the probe's attribution of an earlier review to the whole-arm table corrected — that review reached its finding by direct row inspection of the recovery metric.

### F-035 · low · A committed probe and its own report disagreed about the same run

Fixed in `bc45661`. The probe concluded "it is not a win" about the clean pass while the report generated from the same run said QUALITY WIN; both were committed and a reader could not tell which was right. F-032's guard settles it — the rendered verdict now reads INCONCLUSIVE, agreeing with the probe.

**Closed `30ab248`:** the efficiency branch now rests on the call saving (`llm_calls` in the metric dict is already per task — the first attempt divided it by `tasks` and printed 0.01 where the table reads 0.68, which was reverted in `3f18bad` before it could stand). `CALLS_SPREAD = 0.63`, measured on the matched population across the two earlier passes. The clean pass now reads EFFICIENCY WIN on both providers: 0.69 and 1.10 fewer model calls per task at equal quality, with net cost and the p95 tail named as counterweights.
