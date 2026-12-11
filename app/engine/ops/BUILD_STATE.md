# BUILD STATE — the scheduled construction lane

> **Read this FIRST, every tick.** A fresh session starts each tick with no conversation
> context; this file is the lane's only memory. Write it LAST.
>
> **Targeted edits only — never rewrite this file wholesale.** Concurrent processes edit
> it between your read and your write; a wholesale rewrite silently clobbers them.
> Use `patch`/targeted edits, and if a patch fails with "modified since you last read it",
> re-read and re-apply.
>
> Scope, architecture, modules, milestones and the honesty rules live in `README.md` and
> `docs/PLAN.md`. **This file does not restate them — read them.** When this file and
> `docs/PLAN.md` disagree, the plan wins and you fix this file.

## Mission

Build the remainder of the project the existing documentation specifies: finish **M1**, then
**M2 → M3 → M4 → M5**, one queue item per tick, committing each. The plan is the spec; the
demo host and the benchmark exist to test the plan's thesis, not to become a framework
(`docs/PLAN.md` — *Explicitly out of scope for this phase*).

## Standing rules (never optional)

1. **Read first:** `ops/AUDIT_FINDINGS.md` → this file → `docs/PLAN.md` §Part 3–5.
2. **Findings before new work.** Fix every `OPEN` finding in `ops/AUDIT_FINDINGS.md`
   before starting a new queue item. A finding counts as fixed only when something in the
   repo proves it — a test, or the evidence the finding itself names.
3. **Batch the tick — land items until 12 minutes have elapsed**, then review and
   commit. Measured 2026-09-17: the median item costs **7.9 min** and the project was running at
   **22% utilisation** because the old one-item rule left 78% of wall clock waiting for the
   next fire. Commit each item as you land it, so a tick that dies mid-batch still leaves
   reviewable commits. Hard cap **35 min**; if an item will not fit, leave it for the next tick
   rather than half-doing it. **Exception: one item alone, committed before you start another,
   when it touches a shared invariant** — `ops/lease.sh`, a battery in `specs/`, the budget
   guard in `state.py`, the fixture fingerprint in `transport.py`. Those must be reviewable by
   themselves. Never end a tick with a dirty tree or an uncommitted half-feature.
4. **Green before commit:** `.venv/bin/python -m pytest` must pass with **no API key and no
   network**. If new code cannot be tested without either, the test design is wrong — the
   whole suite already replays fixtures (`docs/PLAN.md` §Part 4).
5. **Commit every tick:** conventional message, one line, ending in the queue id —
   `feat(trace): record one Evaluation per event [Q1]`.
6. **Never tune against the held-out corpus** (`bench/triage_holdout.py`). It is evaluated
   once. No threshold change lands without a line in `docs/PLAN.md` saying which set it was
   chosen on (`README.md` — honesty rules 4 and 5).
7. **Never install into `~/hermes-env`** — it belongs to the user, not this project.
8. **Vendor isolation:** `decision_plane/` must not import `anthropic` or `openai`. Only
   `demo_agent/providers.py` may touch a vendor SDK.
9. **Blocked item?** Do the next unblocked item and say so in the tick log. Do not idle.
10. **Live Jev is approved; everything else still costs nothing.** The operator supplied a
    fresh `TYPESAFE_API_KEY` on 2026-09-17 (`.env`, mode 600, gitignored), so **Q15/Q16/Q17
    may make live Jev calls** — they are cheap: one measured 10-judgment call was 321 ms and
    `$0.000049`, and all of M0 cost under $0.01. Fixtures may therefore be re-recorded
    deliberately (`python -m decision_plane.spike --record`). Nothing else is approved: no
    live LLM/agent call from a test, and `pytest` stays keyless and offline. Add a
    `spend=$x` note to the tick-log line when a tick spends.
11. **Keep the derived counter honest.** When you change a finding's status in
    `ops/AUDIT_FINDINGS.md`, recompute `open_findings:` in `ops/AUDIT_STATE.md` from the
    table before you finish (`grep -c '| OPEN |' ops/AUDIT_FINDINGS.md`). It is a *derived
    readout*, not a second status store — the table stays authoritative — but it has drifted
    twice in one hour, and a stale "0 open" is far worse than no counter at all.
12. **Every tick ends with a Codex review of its own diff.** Before the commit, run
    `bash ops/codex_review.sh` (reviews the working tree, bounded at 420s) and read the report
    it names. The review is a **gate, not a report**: fix what it marks blocking before you
    commit. Anything real you cannot fix within the tick goes into this file's queue as a new
    item, using the review's own wording, and the tick-log line says so. A tick that skipped
    the review must say why in its log line. This is not ceremony — the first per-tick review
    found four real defects in work that had just been called done (R-001…R-004, fixed in the
    commit that followed).
13. **Cite only what exists.** Before writing a sha, a finding id or a review id into any file,
    check it: `git cat-file -e <sha>^{commit}` for a commit, and grep `ops/AUDIT_FINDINGS.md` /
    `ops/reviews/` for an id. Two fabricated references have already been caught in this repo —
    a sha (`81ad27d`) and a review id (`R-006`) — and both were written by the operator, not by
    a lane. A citation that does not resolve makes every other citation in the file suspect,
    and this project's whole argument rests on its citations resolving.

14. **Chain the next tick yourself.** After releasing the lease, run
    `hermes cron run 844f0fd1e62a` — it marks this job for the scheduler's next tick (~60s), so
    the lane runs continuously instead of once every half hour. **Only after the release**, or
    the successor sees your lock and skips. Best-effort: if it fails, the */30 schedule is the
    backstop. Do **not** chain if the audit window (:45 on even hours) is less than 20 min away
    — yield the machine and the audit will re-trigger you when it is done. The old fixed cadence
    left **78%** of wall clock waiting; the chain is what removes that.

15. **The build lock is a lease with a heartbeat, not a marker — and it has a tool and a
    test.** `ops/build_lease.sh claim|refresh|check|release`, with `ops/build_lease_test.sh`
    forcing the 17 properties (a live claim is refused and left byte-identical; a refreshed
    claim returns to live; a live holder whose *epoch* is old is still live, which is exactly
    what the age-only rule got wrong; an unrefreshed claim ages out and is taken over, saying
    so). Never claim by hand, always refresh with `ops/build_lease.sh refresh` as you start
    each item and again before the review, and **release only a lease you claimed** — a STEP 2
    stop owns none, and a successor that removes a lock it never claimed evicts a live holder.
    Liveness is read from its **mtime**, never from the epoch inside it: a live holder overran the 35-minute window here (48 minutes in, landing
    commits and running reviews the whole time), so an age-only rule would have overwritten a
    live lock and put two builds on one tree. A lock whose mtime is older than 35 minutes is
    abandoned and may be taken over, with that said in the row you append. Raised by a build
    tick that stopped on this very rule and wrote the falsification into its own log line.

## Settled — do not re-litigate

- **`ops/` stays inside this repository.** The operator was offered the option of moving it
  out and chose to keep it here: the auditor must run inside the git worktree anyway, and the
  lane state is useful history. Do not propose relocating it again.
- **Q14 (M5, the Hermes adapter) stays in the queue as planned.** It is the plan's own
  milestone (`docs/PLAN.md` §Part 3, M5), not an invention of the lane scaffolding. Keep the
  adapter non-invasive — read-only against the user's `~/hermes-env` install, never installed
  into it, and nothing above the adapter boundary may import a harness module.

## Provider decision for M2–M4 — read this before touching `demo_agent/`

There are **no Anthropic and no OpenAI API keys**, and the operator has said to work without
them. The plan's provider axis is **substituted, not dropped**: M4 still runs two providers
and they are still different vendors, taken from the operator's own **OpenCode Go**
subscription — the same provider these lanes run on.

Surface: `https://opencode.ai/zen/go/v1/chat/completions`. Probed by hand 2026-09-17 across
12 models, **two-round tool loop** (user → assistant `tool_calls` → `role:"tool"` result →
final answer):

| model | vendor | full loop |
| --- | --- | --- |
| `qwen3.8-max` | Alibaba | **passes** |
| `glm-5.3` | Zhipu | **passes** |
| `kimi-k2.7-code`, `kimi-k2.6` | Moonshot | **passes** |
| `minimax-m3` | MiniMax | **passes** |
| `mimo-v2.5-pro` | Xiaomi | **passes** |
| `longcat-2.0` | Meituan | **passes** |
| `deepseek-v4.1-flash`, `deepseek-v4-pro` | DeepSeek | only with `reasoning_content` round-tripped (below) |
| `minimax-m2.7`, `gpt-5.6-luna` | — | HTTP 500, unusable |
| `grok-4.6` | xAI | not on this surface (`not supported for format oa-compat`) |
| `gemini-3.1-flash-lite`, `gemini-flash-latest` | Google | key is valid and plain chat works, but the tool loop is `400 Function call is missing a thought_signature in functionCall parts` — needs the field round-tripped, exactly like DeepSeek's `reasoning_content` |
| every model on Nous Portal | Nous | key is valid but `404 Model ... requires available credits. Your account balance is too low` — unusable |

**Use `qwen3.8-max` and `glm-5.3`** — different vendors, both pass the loop with and without
`name` on tool messages, both cheap. State any other choice with its probe evidence.

### Hard requirements for `demo_agent/providers.py` — each one cost a probe

1. **`x-opencode-session: <uuid>` is mandatory.** Without it every request is
   `400 MissingSessionID`. Generate one per session, keep it stable across a run.
2. **Set a non-default `User-Agent`.** `Python-urllib/3.x` is rejected by Cloudflare
   (`403 error code 1010`).
3. **Omit `name` from `role: "tool"` messages.** Some upstreams reject the field outright —
   that is what was killing the operator's cron jobs (`messages[3]: "name" is not supported
   by this endpoint`). The models above tolerate it; do not send it.
4. **DeepSeek needs `reasoning_content` echoed back** on any assistant message carrying
   `tool_calls`, or every follow-up is
   `400 ... The reasoning_content in the thinking mode must be passed back to the API`.
   A provider that drops it cannot drive a DeepSeek loop. (This is why these lanes run fine
   on `deepseek-v4.1-flash` through Hermes, which round-trips the field.)
5. **A first-call probe does not bless a model.** Every failure above appeared only in the
   second round. Any model the benchmark uses must pass the full loop first.
6. Because the surface is plain OpenAI-compatible HTTP, **`demo_agent/providers.py` need not
   import a vendor SDK at all** — which makes the "nothing above the provider boundary
   imports a vendor SDK" claim easier to hold, not harder. The `demo` extra can shed
   `anthropic`/`openai` and keep `pyyaml`.

### What this does to the plan's definition of done

`docs/PLAN.md` §Part 4 requires the benchmark table filled in on **Anthropic + OpenAI**. It
cannot be, and must not be faked. Produce it on the two substituted vendors and **label the
result provider-specific — not as the thesis**; the plan already prescribes exactly that
treatment for a result that holds on one provider and not the other. Amend the plan text when
M4 lands, and say plainly in the report which axis was substituted and why.

## Blockers

| blocker | blocks | state |
| --- | --- | --- |
| ~~`TYPESAFE_API_KEY`~~ | ~~Q12, Q13, Q15, Q17~~ | **RESOLVED 2026-09-17** — fresh key in `.env` (mode 600, gitignored). Live Jev verified by hand: 10 judgments in one request, 321 ms, `$0.000049`; the token estimator holds on live traffic (estimated 1,264 vs billed 1,174). Q15/Q16/Q17 are unblocked. |
| no `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | M4's provider axis, M5's host model | **permanent for this phase** — substituted from OpenCode Go. See *Provider decision* above. |
| `anthropic` / `openai` packages not installed | nothing, as of the provider decision | **moot** — `providers.py` talks the OpenAI-compatible HTTP surface directly. Install them only if a test proves it needs one. |
| chatgpt/Codex usage limit | the per-tick review gate, the audit lane | **until ~Sep 20 10:47 AM local** — re-measured 2026-09-18 11:02Z: the audit lane's own pre-step (`84adcd3`) got **six minutes of real work** out of codex (fixture entries counted, `pytest` run, both M4 reports re-rendered, a verdict re-derived) before `item_41` / `turn.failed` with *"try again at **Sep 20th, 2026 10:47 AM**"*, so the limit is no longer hourly; this tick's own gate returned `rc=1 after 5s`, `verdict=unknown`, `NO REPORT PRODUCED` (`ops/reviews/review-20260918T110206Z.md`). Earlier readings for the record: **until Sep 18 06:21 local (= 10:21Z)** — re-measured 2026-09-18 08:57Z: this tick's own gate, `bash ops/codex_review.sh --base 25b8e42`, produced `ops/reviews/review-20260918T085704Z.md` — another `NO REPORT PRODUCED`, `rc=1 after 3s`, carrying codex's message verbatim ("You've hit your usage limit … try again at 6:21 AM"). Same reading at 08:12Z (`review-20260918T081246Z.md`, `rc=1 after 2s`) and the audit lane's failed pre-step at 08:51Z (`ops/findings/audit-15014f9.md`), so the window is consistently ~10:21Z. `codex_review.sh` returns `rc=1 verdict=unknown` in seconds instead of appearing to hang; the gate's rules already say a failed review is a log line, not a lost tick, and this tick recorded it as one. **Re-measured 2026-09-18 09:06:59Z (build tick 09:03Z):** `bash ops/codex_review.sh` against this tick's own working tree → `rc=1 after 3s`, `NO REPORT PRODUCED` (`ops/reviews/review-20260918T090659Z.md`), the same message verbatim — the window is unchanged. |
| `OPENCODE_GO_API_KEY` | **Q22**, and any live M4 run | **open (found 2026-09-18 07:07Z)** — the provider credential is in neither `.env` (which holds only `TYPESAFE_API_KEY`) nor this lane's environment, so `bench/run.py` cannot authenticate at all: a 4-call probe per provider (script written `07:06:55Z`, run immediately after) returned **0/4 for both** `qwen3.8-max` and `glm-5.3`, each with `RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed` (`KEY_ENV`, `src/demo_agent/providers.py:50`, read from `os.environ` at construction, so an exported key always wins). The probe and its verbatim output are committed as `ops/probes/2026-09-18-upstream-key-probe.md`; the offline half of it (the absent key, the line that reads it) is reproducible by anyone. The 20:32Z and 01:35Z M4 runs ran in a shell that had it exported; `--env-file` exists for exactly this. **One line in `.env` unblocks Q22.** Until then the only open queue item is unlaunchable and the lane has no unblocked work. **Re-measured 2026-09-18 11:44Z:** unchanged — absent from this lane's environment and from the repo `.env` (which holds `TYPESAFE_API_KEY` alone), present in `~/.hermes/.env`. **Q22 landed anyway, `811c2cf`**, on a run of 400 rows stamped `git_rev 8d51ca7 dirty=false`, one `thresholds_sha256` (`6599ce499101…`); how that run authenticated is not recorded anywhere this tick could read, so it is noted rather than guessed. The row therefore now blocks only a *future* live M4 run this lane would launch itself, **not a queue item**; placement of the credential stays the operator's call. |
| no provider credential in the repo's `.env` | Q22 (the clean M4 re-run) | **open** — `OPENCODE_GO_API_KEY` lives in `~/.hermes/.env`, not here, so the lane's own probe (`ops/probes/2026-09-18-upstream-key-probe.md`, 07:06Z — that lane's artifact, attributed here) read 0/4 on both providers and the re-run cannot start. The operator ran the earlier re-runs by sourcing both files. The fix is the operator's call: add the key to the repo `.env` (mode 600, gitignored), or point the lane at the file to source. **Re-measured 2026-09-18 08:13Z:** still absent from both the environment and the repo `.env`; it is present in `~/.hermes/.env`, which `bench/run.py --env-file` can read, so the lane *could* launch — it does not, because where the credential is read from is the decision this row says is the operator's, and rule 9's remedy for a blocked item is the next unblocked item, not an end-run around a recorded blocker. **Re-measured 2026-09-18 08:57Z (this tick):** unchanged — absent from the process environment and from the repo `.env`; present in `~/.hermes/.env`. **Re-measured 2026-09-18 11:44Z, and retargeted:** the same reading holds (`.env` holds `TYPESAFE_API_KEY` only), but Q22 landed `811c2cf` — so this row no longer blocks a queue item. It stands as the operator's call for the next live run the lane launches, nothing more. |
| the M4 artifact predates the shipped policy | any claim that M4 describes HEAD | **open** — see Q19. `policy.py` was written at 20:38:28 while the runners started ~20:32:23, and no row records the code it measured. |

## Queue — batched per tick, in order

Each item names its files and its acceptance test. Anything not listed is out of scope for
that item; if you find adjacent work, add it to the queue instead of doing it.

- [x] **Q1 · M1-complete — `trace.py`.** Record every `(event, state, questions, answers,
      decision, tokens, latency, $)` for one `Evaluation` and hash the `state`,
      `hashlib.sha256` of canonical JSON — not `hash()` (plan's protocol, PYTHONHASHSEED-safe).
      Accept: `DecisionPlane(on_trace=...)` seam is filled; a trace of the replayed fixtures
      round-trips; append-only JSONL on disk; test asserts the recorded `$` matches the
      batch's own accounting. Export from `decision_plane/__init__.py`.
      *Names `trace.py` is expected to expose: `Trace`, `TraceWriter`, `to_jsonl`. Rename
      freely — update `__init__.py` and `docs/PLAN.md`'s module table if you do.*
      *Done `deea780`.* Names kept, plus `read_jsonl` and `state_hash`. One JSONL row per
      call, appended (repeats accumulate — the F-001 property); `Evaluation` now carries the
      wire questions it sent; `AnswerView.to_dict()`. 9 tests in `tests/test_trace.py`;
      suite 98. Fixed F-001 (docs no longer claim unreproducible ranges) and F-006 (M1
      status) in the same commit.
- [x] **Q2 · M2.1 — `demo_agent/providers.py`.** `Provider` Protocol
      `complete(messages, tools) -> Response`, with **two OpenAI-compatible client impls on
      OpenCode Go — `qwen3.8-max` (Alibaba) and `glm-5.3` (Zhipu)** per the *Provider
      decision* above (PLAN §Modules names Anthropic + OpenAI; that axis is substituted, and
      the substitution is documented there, not hidden). Keep it to **one method**; nothing
      above this file may import a vendor SDK — and per requirement 6 it need not import one
      at all.
      Accept: tests use a stub provider; no network; importing `decision_plane` still pulls
      in no vendor SDK (assert that in a test). The four hard requirements are each a **test**,
      not a comment: the session header is sent, the User-Agent is not the urllib default,
      no `name` appears on a `role:"tool"` message, and `reasoning_content` is round-tripped
      on assistant messages carrying `tool_calls`.
      *Done `0d569f6` (operator tick).* `Provider` Protocol, `OpenCodeGoProvider` over plain
      OpenAI-compatible HTTP with no vendor SDK, `StubProvider` for offline tests; the four
      requirements are `to_wire()`/`headers()` and each has its own test. 16 tests, suite
      141. Providers of record: `qwen3.8-max`, `glm-5.3`.
- [x] **Q3 · M2.2 — `demo_agent/tools.py`.** Tool registry including **deliberately flaky and
      ambiguous tools** to exercise failure triage (PLAN §Modules). Reuse
      `specs/post_tool.digest()` so raw output is normalized once, in one place.
      *Done `e70e7de` (operator tick).* Nine tools incl. one of every failure shape; `call()`
      returns the `digest()` record so normalization happens once, and a test drives it
      through `project_tool_result`. 21 tests, suite 162. The pre-existing F-002 guard
      already raised TypeError for a non-mapping and ValueError for an incomplete record —
      my first tests assumed otherwise and were corrected, not the code.
- [x] **Q4 · M2.3 — `demo_agent/loop.py`.** ~200-line ReAct loop with a
      `plane: DecisionPlane | None` seam so the A/B is **the same code path** with the plane
      disabled (PLAN §Modules). Accept: the loop runs end-to-end on a scripted stub provider,
      plane off and plane on, and both paths emit a comparable run record.
      *Done `35799c7` (operator tick).* `plane=` is the only switch; identical code path. A
      test runs both arms on identical scripted responses and asserts `comparable()` is
      equal — otherwise M4 measures two programs. 14 tests, suite 176.
- [x] **Q5 · M2.4 — `adapters/inline.py` + wire `pre_turn()`.** Non-invasive by default:
      a decision becomes **one added line in the system prompt**, roster untouched, prefix
      caching preserved (PLAN §Modules, the skill_suggestion lesson). Accept: a test shows the
      system prompt grows by exactly one line and the tool roster is byte-identical.
      *Done `89893c8` (operator tick).* `decision_plane/adapters/inline.py`: `render()` → one
      line, appended last; `preserves_cached_prefix()` and `roster_is_untouched()` are
      asserted, not asserted-about. The loop delegates to it. 10 tests, suite 186.
- [x] **Q6 · M3 — tool-result event in the loop.** `post_tool()` plus the recovery actions
      (retry / new args / swap tool / ask / escalate) executed by loop code, not by the model.
      Accept: a scripted flaky tool produces the recovery the policy chose, for each branch.
      *Done `3653b4a`.* `AgentLoop._dispatch` now runs `registry.call -> digest() ->
      post_tool() -> recovery`, and the recovery is executed by loop code: `retry_same` re-runs
      the tool in code with the same arguments and **no model turn** (proved by the provider
      being called twice for two tool invocations), `retry_new_args`/`different_tool`/
      `escalate_model` add one `[recovery=<action>]` directive line to the tool message the
      model reads next, and `ask_user`/`abort` stop the run (`record.stopped`, the policy's
      reasons kept). Host rules that outrank the policy: a tool that *declares* or *reports* a
      side effect is never auto-retried — the loop refuses and routes to confirmation — and a
      stop ends the remaining tool calls in the same response. The A/B seam survives: a plane
      with no `tool_result` policy never gets asked and the loop is unchanged. `Recovery` rows
      plus `RunRecord.recoveries`/`stopped` and `ToolInvocation.recovery` are the record;
      `tests/test_recovery.py` is one test per branch. Suite **211**.
- [x] **Q7 · Hygiene — `RecordingTransport` incremental writes.** It currently rewrites the
      whole fixture file per call, O(n²) (README — known open items). Fix before M4 generates
      at benchmark scale. Accept: a test that N recorded calls write N appends, not N rewrites.
- [x] **Q8 · M4.1a — `bench/tasks.yaml` format + loader.** Schema: task id, prompt, expected
      tool (or `none`), the deliberately-irrelevant-context flag, the failing-tool flag.
      Loader + validation, no task authoring yet.
- [x] **Q9 · M4.1b — author tasks 1–30** against the roster, weighted with near-misses.
- [x] **Q10 · M4.1c — author tasks 31–60.**
- [x] **Q11 · M4.1d — author tasks 61–100**, including the irrelevant-context and failing-tool
      cases the plan calls for by name.
- [x] **Q12 · M4.2 — `bench/run.py`.** Every task plane-off and plane-on, on both providers —
      `qwen3.8-max` and `glm-5.3` on OpenCode Go (see *Provider decision*); `--providers`
      takes **model names**, not vendor names, since one subscription serves both. Must have
      a keyless `--replay`/`--fake` mode so it is testable in CI without keys. Live runs
      against OpenCode Go are permitted — it is a flat subscription the operator already
      pays for, so there is no per-token spend to authorize — but every run records
      wall-clock p50/p95 and token counts, and the plane's own ~150 ms and `$` are charged
      against it (`README.md` honesty rule 2).
- [x] **Q13 · M4.3 — `bench/report.py`.** Emit the single table from PLAN §Part 4 with
      cost/latency reported **net** of the plane's own ~150 ms and its own $. A cost win
      alongside a success-rate drop is printed as a **loss**.
- [x] **Q14 · M5 — Hermes adapter**, against `hermes-agent` 0.15.2. External reference point
      (skill_suggestion already benchmarked Hermes). Read-only against the user's install.
- [x] **Q15 · grow `bench/triage_cases.py`** with new hand-labelled cases (20
      held-out → several times larger; at n=20 one case is 5 points). Live re-record approved
      (rule 10) — `TYPESAFE_API_KEY` is in `.env`.
- [x] **Q16 · `h_clean_lint`** — clean successes escalating below
      `accept_min_confidence`. Fix with **new** cases only, never held-out ones.
- [x] **Q17 · Re-record M0 through `TraceWriter`.** Run the batching curve and the
      triage repeats with a live key, writing `traces/*.jsonl` (one append-only row per repeat:
      latency + usage + answers), commit the artifact, then restore the ranges withdrawn under
      F-001 — the 75–80% recovery band, the 60–65% exact band and the 0.01–0.04 repeat spread
      — **derived from that file**, never pasted from a shell. `TYPESAFE_API_KEY` is present.
      Accept: `traces/` holds per-repeat rows from a live run and `docs/PLAN.md` §Part 2.5
      quotes figures a reader can recompute from it.
- [x] **Q18 · Hygiene — a `BUILD_LOG.md` row's identity is only (utc start, queue id), so the
      append-only tests cannot see a row replaced wholesale** (the third per-tick review of
      the F-012/F-013 tick, in its own words: "include stable cells such as commit and test
      result in row identity, with explicit exceptions for documented historical
      corrections"). The exceptions it needs are already measured: widening the identity to
      those cells surfaces exactly the two in-place corrections `f313492`/`4cae6f1` made on
      the `17:08Z` row — see F-013's "what the measurement showed" note in
      `ops/AUDIT_FINDINGS.md`. Accept: a test shows that replacing an existing row's
      commit/tests cells fails, and that the two documented corrections are exempt rather
      than silently forgiven.

## Tick log

One appended line per tick lives in `ops/BUILD_LOG.md` — append, never rewrite.

A findings tick has no queue id to tick: its proof is the test it lands and its sha lives in
the `AUDIT_FINDINGS.md` status table. Latest: **F-007 fixed `28b3be6`** (tick 2026-09-17
22:47Z → 22:58Z, 11 min under the 35-min cap) — a policy whose `decide` raises *after* the
transport answered no longer erases the paid call. `Evaluation` gained an `error` field,
`DecisionPlane.evaluate` builds and sinks the error-named row (empty `decisions`, the same
`BatchResult`'s tokens/latency/`$`) and *then* re-raises, `Trace` carries the field so the
row is otherwise an ordinary one, and `tests/test_trace.py` adds 2 tests that **both fail
against HEAD's `plane.py`** — the second with the finding's own reading, `assert [1, 2] ==
[1, 2, 3]` (the failing call left no row). Suite 123 → **125**, so the four `N tests` claims
moved; the doc test caught them in-tick rather than the next audit. `README.md`/`docs/PLAN.md`
trace rows now carry `error`. `open_findings` recomputed 3 → 2. **Latest: F-012 + F-013 fixed
`09c2d9b`** (tick 2026-09-17 23:31Z → end recorded as unknown in the log row; three per-tick
reviews, 224 s / 185 s / 204 s, every one `NEEDS_WORK` with **no blocking items**) — the last
two `OPEN` findings, both doc-only, closed in one commit. **F-013** (medium): the `a240711`
tick's row is back in `ops/BUILD_LOG.md` with the end it never observed recorded as `—`, the
log's header now states the rule (a *cell* may be corrected when it records something never
observed; a *row* is never deleted, replaced or reordered), and `tests/test_docs.py` pins it
three ways — the row is present and carries no unobserved end; the pre-commit gate (every row
HEAD committed is still in the working tree, in order); and a walk of all 16 revisions of the
file, compared transition-for-transition against `LOST_ROWS_RECORDED`. **F-012** (low): the
quick start's comment now reads `deterministic synthetic answers (no model, no fixture)`, and
its test asserts that the prose names the transport the block builds — the **adjacent comment
lines** included, not just the call's own line — and that the class agrees (synthetic, not
`ReplayTransport`, deterministic). Suite 189 → **193**; all four `N tests` claims moved and the
doc test caught it in-tick rather than the next audit. `open_findings` recomputed 2 → **0**, so
**no `OPEN` finding is left** and the next tick starts on the queue. Next: **Q6** (M3 — the
tool-result event in the loop). Three review items were fixed in-tick (the continuation-comment
gap, the inaccurate "hashes the question" wording, and the missing `no fixture` assertion); the
one that did not fit is **Q18** below. **Latest: Q6 — M3, the tool-result event in the loop,
`3653b4a`** (tick 2026-09-18 00:01Z → end recorded as unknown in the log row; **one** review,
`ops/reviews/review-20260918T000640Z.md`, 282 s, verdict **`BLOCKING`** with two items — R-001
(`retry_same` re-executed a side-effecting tool: `executions: 3`, three reported side effects)
and R-002 (a scripted stop ran the rest of the tool-call batch: `executed_tools: [first,
second]`) — **both fixed in-tick and each pinned by a test that fails pre-fix**; the one
non-blocking item, R-003 (no `abort` test, so the "one test per branch" claim outran the file),
was also covered in-tick by adding the missing branch test rather than queued). Suite 193 → 211
and the four `N tests` claims moved, caught by the doc test in-tick. `open_findings` unchanged
at **0** — no finding was touched this tick. Next: **Q7** (hygiene — `RecordingTransport`
rewrites the whole fixture file per call, O(n²); it needs a fixture format that appends, which
is too large to half-do, so it is left whole for the next tick). **Chained the next tick**
(`hermes cron run 844f0fd1e62a` → `Triggered job: Decision Plane — Build Tick ... Next run:
2026-09-17T20:15:58-04:00`) as rule 14 asks — the rule landed mid-tick as `eb930fc`, after
this tick had read the rules, so it is recorded here rather than assumed. The audit window
(`:45` on even hours) was 30 min away, above rule 14's 20-min yield line. Write-back commit:
`973bd05`.

**Latest: Q22 (blocked, recorded) `a94551a`** (tick 2026-09-18 07:06Z → 07:13Z, 7 min) — the
queue's last open item is **unlaunchable, not unfinishable**: `open_findings` is 0, so nothing
outranks it, and the item is blocked on a credential this lane does not have
(`OPENCODE_GO_API_KEY` — in neither `.env` nor the environment; the measured 0/4 probe is
committed as `ops/probes/2026-09-18-upstream-key-probe.md`, and the blocker table carries it).
The item is also not tick-sized when unblocked (~1.2 h of summed row time, derived from the r2
artifacts), so it needs the Q19 shape: a background launch, a later harvest. **A tick that finds
this still blocked has no work it may start** — record it and stop, rather than idling or
half-doing the run. The tick's own review returned `BLOCKING` on two real items in its prose (a
probe time written ahead of the observation, an unmeasured runtime) and both are fixed in
`a94551a`.

**Latest: F-016 fixed `790ed9c`** (tick 2026-09-18 08:09Z → 08:16Z, 7 min; **review could not
run** — codex's hourly limit again, `NO REPORT PRODUCED` in 2 s, blocker table re-timed to
06:21 local). This was the board's last `OPEN` finding and, with Q22 still blocked, the only
work the tick could start. What was missing was evidence, not code: every recorded request sat
between 538 and 4,155 characters, so the documented claim that the estimate never falls below
real billed usage was really a claim about the span the constants had been fitted on. A new
recording instrument (`bench/record_estimator_range.py`; live by hand, replayed forever, like
`spike.py --record`) made five billed calls at 91 · 191 · 8,791 · 19,791 · 29,791 characters —
both ends deliberately outside — and `tests/fixtures/estimator_range.json` is that recording.
Three tests pin it: the fixture must keep a row below the fit and a row above everything
recorded before it (deleting it fails the two new tests and nothing else, measured); the
production guard (`DecisionState.inspect`) clears every out-of-range row, tightest margin
**76 tokens**; and the quoted formula is pinned as *not* the guard — re-derived over all 94
recorded requests it runs 54 tokens low inside the span it was fitted over and 835 low at the
largest one, which is what `state.py` and `README.md` now say instead of "(predicts the
held-out points to ~1 token)". Suite **336 → 344** and all four `N tests` claims moved with it
(the doc test caught the first half of that in-tick). `spend=$0.000634` (five live Jev calls;
rule 10's approved recording spend). The finding's table status went `OPEN` → `FIXED 790ed9c`
and the fix note was added to **both** copies of its detail block, since this tick also found
that the F-014…F-020 block is in the file twice (queued as **Q27**, measured). `open_findings`
recomputed from the table: 1 → **0**; `AUDIT_STATE.md` already read 0, so that counter was
stale in the safe direction and is now simply correct — noted, not edited. No untracked
`ops/findings/` or `ops/reviews/` report was waiting from another lane; this tick's own
failed-review report is committed with the fix. Next: still **Q22**, still blocked on
`OPENCODE_GO_API_KEY` (re-measured 08:13Z: absent from the environment and the repo `.env`,
present in `~/.hermes/.env`; the lane does not source it — that placement is the operator's
call, recorded in the blocker table), so a tick that finds it blocked still has no work it may
start; **Q27** is the only unblocked item the next tick can take.

**Latest: F-025 fixed `058a824` + Q27 landed `f742b09`** (tick 2026-09-18 08:54Z → 08:58Z, 4 min;
**review could not run** — codex's usage limit again, `NO REPORT PRODUCED` in 3 s, so the blocker
table is re-timed to 08:57Z). Both items are in `ops/AUDIT_FINDINGS.md`, the file every tick reads
first, and both are in it *because* it is read first. **F-025** (`058a824`, the board's only `OPEN`
row) — the two summary-table cells are back where they belong: F-020's one-liner on F-020's row, and
F-021's row down to one cell, with the correction said out loud in the tick row as the finding
asked. Ids, severities and status shas were never wrong, so **no status moved**. **Q27**
(`f742b09`) — the duplicate detail blocks are gone: the ten F-011…F-020 copies were checked
byte-identical to the copy kept *before* anything was deleted, and F-010's three copies turned out
**not** to be duplicates (the original note, a later note listing five rows, and a `(re-opened)`
note about a second row), so they are **merged** under the one heading, each later part pointing at
the heading it arrived under; the file's one unexpanded `{sha}` placeholder became `618403c`,
the commit `git log -S` confirms landed the timing guard. Measured after: **25 headings / 25 unique
ids / F-001…F-025 in order / 25 table rows**, preamble untouched. Q27's acceptance target was
restated from "22 headings" to **25** on measurement. One near-miss recorded because of what caught
it: my own first Q27 attempt silently dropped the file's *preamble* (the header and the summary
table), which the suite could not see — it was caught by comparing the diff's hunk headers against
expectation before any commit, then `git checkout --` and redone with the preamble pinned. The guard
that worked was reading the diff, not running the tests. `open_findings` recomputed from the table
1 → **0**. No untracked `ops/findings/` report was waiting from another lane; this tick's own
failed-review report is committed with it. `spend=$0`. Next: **still Q22**, still blocked
(re-measured 08:57Z: `OPENCODE_GO_API_KEY` absent from the environment and the repo `.env`, present
in `~/.hermes/.env`), and with Q27 landed the queue holds no unblocked item — so unless the operator
unblocks Q22, the next tick has nothing it may start until codex's window reopens ~10:21Z and the
audit can run again.

**Latest: Q28 — the findings board's own text was split by the commit that renamed F-026, and the
board's shape is pinned now — `0698c01`** (tick 2026-09-18 09:03Z → 09:08Z, 5 min; **review could not
run** — codex's usage limit again, measured at `09:06:59Z`: `rc=1 after 3s`, `NO REPORT PRODUCED`
(`ops/reviews/review-20260918T090659Z.md`), "try again at 6:21 AM" = 10:21Z, so the blocker row is
re-timed). The F-025 refit refusal (`50b8f21`, `257b24b`, `fd6e0c4`, BUILD_LOG's `09:00Z` row) landed
between this tick and the last one; it is recorded there and in F-025's table row, and `fd6e0c4` is
what this tick repairs. `open_findings` = **0**, so no finding outranked the queue; the queue's only
open item (**Q22**) was re-measured still blocked (`OPENCODE_GO_API_KEY` in neither this lane's
environment nor the repo `.env`, present in `~/.hermes/.env`; placement is the operator's call as the
blocker row records) — and a blocked item's remedy is the next unblocked one, which existed: the file
every tick reads **first** was structurally broken. `fd6e0c4` inserted F-026's id note into the *middle
of a line* of its own detail, so the tail of that sentence rendered as a `### F-` heading with no id —
**27** `### F-` headings against **26** ids, a finding that does not exist for any script splitting the
file on headings, and F-026's sentence beginning mid-phrase; that commit's message claims "26 detail
headings" was verified, and measured it is 27. Fixed in `0698c01`: the sentence is rejoined, the id
note follows the bullet instead of splitting it, and the correction is written into F-026's own detail
rather than made silently. The guard is a test, not a resolution —
`tests/test_docs.py::test_the_findings_board_has_one_well_formed_heading_per_id` refuses a `### F…`
heading with no numeric id, a duplicated id, and a heading set that disagrees with the summary table's
rows (F-026's own class); it **fails on the pre-repair file with `malformed=['F-\`']`** — run before the
repair, and that reading is the evidence — and passes after. Suite 429 → **430**, all four `N tests`
claims moved with it and the doc test agreed. No untracked `ops/findings/` report was waiting; this
tick's own failed-review report is committed with the write-back. Next: **Q22, still blocked** — a tick
that finds it blocked and nothing else new should append one short row and stop, **without chaining**,
because chaining a no-op successor just adds a duplicate row to the append-only log every minute; the
`*/30` schedule and the audit's re-trigger are the backstops. `spend=$0`.

**Latest: F-027 + F-028 + F-029 fixed — the board read 3 `OPEN` and now reads 0 — `4033223` (+
`9b086c4`)** (tick 2026-09-18 10:58Z → 11:05Z, 7 min against the 35-min cap; the end names the
close — the write-back commit plus the release and chain after it).
It claimed a **STALE** lease (`TAKEOVER … age=3905s`; no `.audit.lock*` existed) and released it.
`open_findings` was **3**, so findings outranked the queue, and **Q22 was not re-measured** (not in
the same hour) — it is still blocked, so with these three closed the queue holds **one unblocked
item, Q29**. **F-029 + F-028 (`9b086c4`):** `docs/PLAN.md:199` states what `tests/fixtures/`
holds — `178 recorded request+response pairs (triage 128, holdout 40, spike 5, estimator 5)`,
re-counted through `read_fixture` — and the four places that promised one `post_tool()` judgment
per tool result now carry "until the recovery budget is spent" (`README.md:116`, `PLAN.md:170`,
`PLAN.md:384-385`, `loop.py:15`). Two new `tests/test_docs.py` pins; the qualification phrase
matches **0 times in all three files at HEAD**, so the positive half genuinely failed pre-fix.
**F-027 (`4033223`):** `bench/report.py` factors the table into `_metric_rows(off, on)` and prints
it **twice** per provider — once whole, once over the matched pairs the verdict is computed from —
with the **verdict line byte-identical**, because the finding reserves any *change* to the verdict
for the operator. The committed `m4-report.md` had 2 metric tables and now has **4**; the whole
table is unchanged row for row; the `glm-5.3` r2 half reads whole-table `47.1% → 41.2%` against
matched `93.8% → 81.2%` on the metric the verdict names. Both committed reports were regenerated
and the regeneration test still passes. **F-027's second defect — `_outcome`'s "any single
regressing count is decisive", with no magnitude or noise test — is untouched and is now Q29**,
in the finding's own words, as an operator policy decision. Suite 430 → **433**, all four `N tests`
claims moved, caught by the doc test in-tick. **The review could not run** — `rc=1 after 5s`,
`NO REPORT PRODUCED` (`ops/reviews/review-20260918T110206Z.md`) — and the blocker row is re-timed
to **~Sep 20 10:47 AM**, because the audit's 378 s pre-step got a transcript rather than a
2-second refusal. Folded in the audit lane's uncommitted board files (`open_findings` recomputed
from the table 3 → **0**) and the untracked `ops/findings/audit-84adcd3.md`. `spend=$0`. Next:
**Q22** if the operator supplies `OPENCODE_GO_API_KEY`, else **Q29** (blocked on an operator
decision, not a credential — the rule it implements has to come from the operator), else a no-op
row like the `09:03Z` tick's, without chaining.

**Latest: Q22's write-back + Q30 — the queue's last unfinished box was a bookkeeping gap, and the
report the README headlines was the one artifact no test pinned — `6614bf9`** (tick 2026-09-18 11:42Z,
end recorded in `ops/BUILD_LOG.md` as this tick's own close; the tag is written here as the item commit
because the write-back's own timestamp is the close a reader can read from git). It claimed a **FREE**
lease (`ops/build_lease.sh claim` → `CLAIMED 1789731771` at 11:42Z, no `.audit.lock*`, no successor's
tree to respect), refreshed at each step, and released it at the end.
`open_findings` was **0**, so nothing outranked the queue — and the queue's last open box was **Q22**,
still `[ ]` although `811c2cf` had landed the clean third pass four hours-and-change earlier: that
tick wrote `ops/BUILD_LOG.md` and README and left this file alone, so the *state file* still told a
successor that the only open item was blocked on a credential. Ticked here, with the acceptance
re-derived from the artifact rather than taken from the commit message: **15 of 400 rows error
(3.8%)**, **99** `glm-5.3` / **91** `qwen3.8-max` matched pairs (was 51/37), every row carrying one
code stamp (`git_rev 8d51ca7`, `git_dirty false`, `thresholds_sha256 6599ce499101…`), and
`m4-r3-report.md` reproducing **byte-for-byte** from `m4-r3.jsonl` under the `4033223` renderer — which
is also the answer to F-027's fix holding on the newest pass. Direction did not flip (both providers
still read LOSS) and the README says so. The two blocker rows that named Q22 are **retargeted, not
deleted**: `OPENCODE_GO_API_KEY` is still absent from this lane's environment and the repo `.env` at
11:44Z (present in `~/.hermes/.env`), but it no longer blocks a queue item — only a future live M4 run
this lane would launch itself; how the third pass authenticated is not recorded anywhere readable and
is noted rather than guessed.
**Q30 is this tick's own find, from checking Q22's acceptance rather than trusting it:** the
regeneration test parametrised over `m4-report.md` and `m4-report-firstpass.md` only, so the third
pass's report — the table the README now quotes as the headline result — had **no** test tying it to
its rows. `6614bf9` adds it to the parametrisation and falsifies it in the same tick: perturbing one
cell of the committed report (`99 of 100` → `98 of 100`) fails exactly that test with that diff, and
the file is restored from git. Suite 433 before and after.
**The review could not run** — `bash ops/codex_review.sh` → `rc=1 after 3s`, `verdict=unknown`,
`NO REPORT PRODUCED` (`ops/reviews/review-20260918T114445Z.md`), committed with the write-back; the
blocker table already carries the ~2-day window (`Sep 20 10:47 AM`), which is why no re-time was
added. `open_findings` unchanged at **0**, so `ops/AUDIT_STATE.md` needed nothing; no untracked
`ops/findings/` report was waiting. **No chain this tick**: after Q22, the queue holds **Q29 alone**,
which is an operator decision (the rule `_outcome` implements has to come from the operator), so a
successor would append a duplicate no-op row — the recorded remedy in Q22's own entry and the `09:03Z`
row's. The next audit (`:45` on even hours, 12:45Z) is 60 minutes out, so the yield rule never applied;
the `*/30` schedule and the audit's re-trigger are the backstops. `spend=$0`.

## Handoff notes

- Repo is a git repository on `main`. It was **not** one when `docs/PLAN.md` §Part 5 was
  written; prefer history over that note where they conflict.
- `.venv/` = project venv (Python 3.14.6; package targets ≥3.11). Run tests as
  `.venv/bin/python -m pytest`.
- `bench/` is not a package: `PYTHONPATH=src:bench .venv/bin/python bench/triage_eval.py ...`.
- Changing any question's wording invalidates every fixture (fingerprint keyed) — expect a
  loud `KeyError` from `ReplayTransport`, which is deliberate. Re-recording needs the key.
- **Quote M0 figures from the replay, not from the withdrawn ranges.** `--set holdout
  --replay` prints 75% acceptable / 60% exact / 60% class / `GATE: PASS`, 5 of 20 misrouted;
  the 75–80% band and the 0.01–0.04 spread have nothing behind them in the repo (F-001) and
  come back only via Q17.
- **The audit lane leaves `AUDIT_FINDINGS.md` and `AUDIT_STATE.md` uncommitted.** That is
  its write-back, not a build in flight, but `ops/audit.sh` refuses a tree with modified
  *tracked* files (exit 11), so the audit lane wedges itself until a build tick commits
  them. Fold them into the tick's write-back commit — never `git checkout` them away.
- **`ops/lease.sh` is shared with the audit lane.** Changing it means running
  `ops/lease_test.sh` (which now forces both F-004 interleavings), plus a probe that
  `ops/audit.sh` with a fresh lease held still prints `AUDIT_SKIP reason=in_flight` and
  exits 12. `LEASE_LIB=<path> ops/lease_test.sh` runs the same tests against another copy,
  which is how the pre-fix failures were demonstrated.
- **Recording a run is `DecisionPlane(transport, on_trace=TraceWriter(path))`** — one
  append-only JSONL row per call, `seq` continuing across reopens, `state_hash` = `sha256`
  of canonical JSON. `tests/fixtures/` is for request/response replay; `traces/` (Q17) is the
  per-run distribution. Do not confuse them: a fixture *overwrites* repeats, a trace
  *accumulates* them.

**Landed by the external gpt-5.6-sol session (2026-09-18 ~00:15Z–01:21Z), committed by the
operator in five reviewable commits, suite green (267) at every one:** Q7+Q17 `ba458ac` ·
Q8–Q13, Q15 `a97aa27` · Q14 `616b4f5` · Q16 + the M4 claims `753aea7` · M4 evidence `fde499d`.

**The per-tick review gate fired on this work and both verdicts matter:**

- `ops/reviews/review-20260918T000640Z.md` (20:06:40, **BLOCKING**) found two real safety bugs
  in the Q6/M3 loop: `retry_same` automatically repeating side-effecting tools, and a stop
  action not stopping the rest of a tool-call batch. **The Q6 tick saw this verdict, fixed
  both items in-tick and pinned them with the regression tests below — so the repairs are in
  `3653b4a`, and its own `BUILD_LOG.md` row recorded the whole episode.** An earlier draft of
  this note claimed nothing had recorded the verdict; the row's own text disproved it, which
  is why this paragraph now points at the row instead of replacing it. Verified again here
  because the fixes also survive into `a97aa27`, where `loop.py` gained one more change
  (showing retrieved candidates to both arms). The tests are
  `test_a_side_effecting_tool_is_never_re_run_automatically`,
  `test_a_tool_that_reports_an_undeclared_side_effect_is_not_re_run_either` and
  `test_a_stop_ends_the_rest_of_the_tool_call_batch`, plus the `abort` coverage R-003 wanted.
- `ops/reviews/review-20260918T012932Z.md` (01:29Z) is **not a review** — it is the usage
  limit, captured verbatim. `codex_review.sh` also had a real defect the incident exposed: its
  watchdog's `sleep` child inherited stdout and held the caller's pipe for the full 420s bound
  even when codex died in 3s, which is indistinguishable from a hang. Fixed with `/dev/null`
  redirection plus a reap; a failed review now returns in ~4s.

## Queue — remaining items added by the M4 result

- [x] **Q19 · (DONE 2026-09-18 04:57Z — stamp built, re-run completed, report regenerated — re-run started 2026-09-18 ~01:35Z under `eee47cb`, writing
      `bench/results/m4-glm-r2.jsonl` / `m4-qwen-r2.jsonl`; the committed `m4-*.jsonl` pair is
      the preserved first pass.) M4 re-run under the shipped policy, recording the code state per row.** The
      committed artifact was produced by processes that started ~20:32:23, before `policy.py`
      was written at 20:38:28 (Q16), and no row records what code it measured — so the LOSS
      verdict cannot be attributed to HEAD. Accept: every row carries the git revision and a
      hash of `THRESHOLDS`; `bench/run.py --resume --retry-errors` is run once upstream is
      healthy with the first-pass files preserved (availability is itself evidence); the report
      is regenerated and the README's M4 row and known-limitations entries are updated to
      whatever the new artifact says, win or loss.
- [x] **Q20 · `report.py` — do not claim a LOSS when the arms saw different error rates.**
      `_outcome()` tests quality regressions before it tests `run_error_rate`, so a LOSS is
      returned even where the arms' error rates differ (glm 13%/14%, qwen 18%/14%) — precisely
      the attribution its own text says needs a rerun. Accept: the imbalance check runs first
      or annotates the verdict, with a test whose two arms differ in error rate and whose
      quality metrics would otherwise read as a regression.
- [x] **Q21 · The plane recovers unnecessarily on healthy tools.** M4: 0%→10% (`glm-5.3`) and
      0%→20% (`qwen3.8-max`) non-accept recoveries on tasks whose tools do not fail, against
      0% in both plane-off arms. Q16 may already remove part of this, so **measure before
      tuning**: reproduce the slice under the current policy, then, if it survives, fix the
      `post_tool` policy on new dev cases — never on the sealed holdout (rules 4 and 5).
      Accept: the slice is either reproduced or retracted from a recorded artifact, and any
      threshold that moves says which set it was fitted on.

- [x] **Q22 · A clean M4 re-run once the upstream is healthy.** Q19's re-run is complete and
      stamped, but it ran into 48% (`glm-5.3`) and 63% (`qwen3.8-max`) run errors, so it settles
      the *direction* of the verdict and nothing about magnitudes. Accept: a stamped re-run whose
      run-error rate is low enough to quote (record whatever it is), report regenerated, README
      M4 row and limitations updated again — and if the direction flips, said plainly.
      **Blocked 2026-09-18 07:07Z on `OPENCODE_GO_API_KEY`** (blocker table). Measured, not
      assumed: a 4-call probe per provider returned 0/4 on both, so this lane cannot launch the
      run at all. Cost when it is unblocked, derived from the r2 artifacts rather than assumed
      (they carry 0.5408 h of summed row `wall_ms` over 400 rows, of which 177 completed clean:
      glm 0.2441 h / 103 rows, qwen 0.2543 h / 74 rows — extrapolating to 200 clean rows each
      gives ≈ 0.47 h + 0.69 h ≈ **1.2 h of summed row time**, which is elapsed wall clock only
      if the two providers run concurrently, plus retries for whatever fails). Even that is far
      past a 12-minute tick, so the item needs launching in the background and harvesting by a
      later tick, the shape Q19 used. Nothing else in the queue is open, so a tick that finds
      this still blocked has no work it may start. *Recorded `a94551a`.* A tick that finds it still
      blocked with nothing else new: append one short row, do not re-measure the same credential
      inside the same hour, and **do not chain** — the `*/30` schedule and the audit's re-trigger are
      the backstops, and chaining a no-op successor only appends duplicate rows.
      *Done `811c2cf`* (the third pass — `bench/results/m4-r3.jsonl`, 400 rows, both providers in one
      file; `bench/results/m4-r3-report.md`; README's M4 section rewritten with its table).
      Against the acceptance, measured here rather than taken from the commit: **run errors 3.8%**
      (15 of 400 rows), **99 of 100** `glm-5.3` and **91 of 100** `qwen3.8-max` matched pairs (was
      51/37), rows carry the same `thresholds:6599ce499101` fingerprint, and the report renders with
      the `4033223` renderer — its matched-pair tables are printed per provider, as `F-027` asked.
      Direction did not flip: both providers still read LOSS, and the README says so rather than
      filing the pass as a win. The checkbox was still `[ ]` because the tick that landed the artifact
      wrote `ops/BUILD_LOG.md` and left this file alone; ticked here with the sha and the measurement,
      which is what STEP 5 asks for and what a successor reads.

- [x] **Q27 · Hygiene — `ops/AUDIT_FINDINGS.md` carried the F-010…F-020 detail blocks twice.**
      Measured 2026-09-18 08:14Z: **34** `### F-` headings against **22** unique ids, and the
      second copy of each block (`~1218–1360`) carries the same text and the same fix notes as
      the first (`~889–1031`) — F-014, F-015, F-016, F-017, F-018, F-019 and F-020 each appear
      twice, character-for-character in substance. Nothing reads the wrong status, because the
      summary table is the one place status lives, but the build lane reads this file first
      every tick and pays for the duplicate, and an audit that reads one copy can miss the
      other. Accept: one copy of each finding, the removal explained in the tick row that does
      it (the file's rule is that *ids* are never renumbered or reused, which this does not
      touch), and one heading per id.
      *Target restated on measurement, then landed (`f742b09`): see F-025's adjacent note.* The
      file had drifted further than the entry above records — **37** `### F-` headings against
      **25** unique ids, with F-010 there three times — so F-025's own note fixed the target as
      **25 headings** (one per id, F-001…F-025), and the entry above is read with that correction
      rather than its original "22". Landed: the ten byte-identical duplicates (F-011…F-020,
      verified identical to their first copy before deletion) are gone, and F-010's three copies
      were **not** duplicates — the original note, a later note listing five rows, and a
      `(re-opened)` note about a second row — so they are **merged** under the one heading, each
      later part keeping a pointer to the heading it arrived under, and the one unexpanded
      `{sha}` placeholder in the file was replaced with the commit that landed the guard,
      `618403c`. Measured after: 25 headings, 25 unique ids, F-001…F-025 in order, 25 table rows,
      and all 24 non-F-010 bodies byte-identical to the copy kept.

- [x] **Q28 · Hygiene — `fd6e0c4` split a line of the findings board, so a `### F-` heading with no id
      existed.** Measured 2026-09-18 09:06Z: `ops/AUDIT_FINDINGS.md` carried **27** `### F-` headings
      against **26** unique ids, and the extra one reads `F-` because that commit inserted F-026's id
      note *inside* the middle of the bullet above it, splitting "…the file held **36** `### F-`
      headings against **24** unique ids" in two. Harm: any reader — or any script splitting the file
      on `### ` headings — sees a finding whose id is `F-`, and F-026's own sentence begins
      mid-phrase; the commit's message claims "26 detail headings" was verified, and measured it was
      27. Accept: one heading per id, the split sentence rejoined, the correction said out loud in
      F-026's detail rather than made silently, and a test that fails while a heading is malformed.
      Landed **`0698c01`**: the repair plus
      `tests/test_docs.py::test_the_findings_board_has_one_well_formed_heading_per_id`, which refuses
      a `### F…` heading with no numeric id, a duplicated id, and a heading set that disagrees with the
      summary table's rows — it **fails on the pre-repair file with `malformed=['F-\`']`** (run before
      the repair, that reading is the evidence) and passes after. Suite 429 → **430**.

- [x] **Q29 · `report.py` — what a verdict may rest on is a policy decision and it is not written
      down.** F-027's *second* defect, deliberately left untouched by `4033223` because the finding
      says it is the operator's call: `if regressions: return "LOSS"` — any single negative count on
      any tracked metric is decisive, regardless of its size, of what the other metrics did, or of
      the run-to-run spread F-025 measured (32 points on task success between passes of identical
      code). A one-task move in a 34-task slice is enough to title a run a loss. The finding's own
      words for what is needed: "what a verdict may rest on (a tolerance, two metrics agreeing, or
      the noise floor), which is a policy decision and belongs written down." Accept: the rule is
      written down and `_outcome` implements it, with a test whose two arms differ by one task and
      whose verdict must not follow from it. **An operator decision, not a builder's** — this item
      may be *implemented* by the lane, but the rule it implements has to come from the operator.
      *Ticked 2026-09-18 12:57Z* (`99a4e03` implements it, `bf1360c` derives the floors from a
      stated workload). The box still read `[ ]` while **this file's own tail** said the item had
      closed — the same bookkeeping gap Q22 carried, so it is recorded rather than re-implemented.
      The acceptance was re-derived from the artifact, not from the commit messages:
      `SPREAD_POINTS` and `REQUIRED_TASKS` sit at `bench/report.py:407-425` (the latter consistent
      with the derivation table in `ops/probes/2026-09-18-verdict-population.md` — 2.3·100/100 → 3,
      10.8·33/100 → 4, 6.9·83/100 → 6, 8.9·10/100 → floor 2), `_outcome` counts a metric as moved
      only when its delta beats its own spread, and **F-031**, filed open by the same commit, is
      `FIXED 30ab248` in the board's table.

- [x] **Q30 · `bench/report.py` — the report the README now quotes was the one artifact no test
      pinned.** Found by this tick's own measurement, while checking Q22's acceptance rather than
      taking the commit's word for it: `test_the_committed_reports_regenerate_from_their_artifacts`
      parametrises over `m4-report.md` and `m4-report-firstpass.md` only, so `m4-r3-report.md` — the
      third pass, whose table the README's M4 section now quotes as the headline result — was rendered
      once by a runner and is never re-derived from `bench/results/m4-r3.jsonl`. Every number the
      README reports from it is therefore pinned to a *file*, not to the artifact the file claims to
      render, which is the class of gap F-027 lived in. Accept: the third report joins the
      regeneration test's parametrisation, and the pin is shown to fail when the report drifts from
      its artifact (measured by perturbing the report, not asserted).
      *Landed `6614bf9`* (this tick's own find, queued and landed in one tick because it is three
      lines in an existing test): `(("bench/results/m4-r3.jsonl",), "bench/results/m4-r3-report.md")`
      joins the parametrisation, and the pin is **falsified** — perturbing one cell of the committed
      report (`99 of 100` → `98 of 100`) makes exactly this test fail with that diff
      (`+ pairs: **99 of 100**`), and the file is restored from git. Suite unchanged at 433; the pin
      costs no new test, so the four `N tests` claims did not move.

- [x] **Q31 · `bench/report.py` — the verdict's call saving was not the table's own arithmetic.**
      Found by this tick's own measurement, while checking the newest commits rather than trusting
      them (the review gate has been down since ~10:47Z, so the F-031 fix, its revert, its re-fix and
      the re-render all landed ungated). Measured on the committed artifact: the clean pass's glm
      half printed `0.69 fewer model calls per task` above two cells reading `3.29` and `2.61`
      (matched pairs, `bench/results/m4-r3.jsonl`, 99 pairs = turns 3.292929 and 2.606061), which
      differ by **0.68** — the F-027 class, in the number the README headlines and that the probe
      quotes as `0.68 call/task`. Accept: the figure the verdict prints is the reader's own
      subtraction on the table's visible cells, the gate tests that same number, and the pin fails
      against the pre-fix code.
      *Landed `c621868`*: the saving is computed over the arm values at the printed precision and the
      gate tests it, all three committed reports are re-rendered (only glm's r3 figure moved, 0.69 →
      0.68, plus the renderer stamps), and the new test builds a case where the rounding bites (three
      tasks a side, 10/3 and 5/3) — it **fails against the pre-fix `report.py` with
      `abs(1.66 - 1.67) = 0.01`** and passes after. The prose that described the *gap* moved too:
      README's `Known gap (F-031)` paragraph (still saying the branch cannot fire, 65 lines under a
      headline reading EFFICIENCY WIN) records the closure at `30ab248`, the p95 sentence quotes the
      matched cells the verdict names (`26818→33194`) instead of a whole-arm figure and no longer
      calls qwen's *improved* tail worse, and the probe's closing paragraph states the rendered
      verdicts with the superseded reading kept as history. Suite 433 → **434**.

- [ ] **Q32 · the floor's printed spread and the "identical code" tail contradict the probe's own
      B-3 correction.** Measured 2026-09-18 12:56Z while landing Q31, left whole rather than
      half-done: (a) `CALLS_SPREAD = 0.63` is printed in every verdict while
      `ops/probes/2026-09-18-verdict-population.md` records **0.6** for calls/task and `README.md`
      quotes both; one of the two is the measurement and the other is rounding, and nothing says
      which. (b) `_outcome`'s tail text prints "inside the run-to-run spread of **identical code**"
      on all three reports, while the probe's corrected caption says the two passes that measured
      that spread are **not** identical code (the first pass carries no code stamp; the second ran at
      its own revision under a policy edited six minutes after the first pass's runners started, and
      their error rates differed by an order of magnitude) — so the caveat the reader sees repeats
      the claim F-034 corrected, in the one place it reaches every report. (c) for the same reason
      F-031's own detail at `ops/AUDIT_FINDINGS.md:1492` says the p95 pairs are "worse on both" and
      quotes `26818 -> 31026` (a whole-arm cell): measured on the matched pairs, qwen's tail
      **improves** (43929 → 40966) and its verdict names no tail counterweight, so (b) and (c) are
      one wrong population and one wrong direction, not two.
      Accept: the spread's precision is stated once and used consistently, the tail text stops
      claiming identical code (or the claim is re-derived), and F-031's detail carries a correction
      note rather than a re-measurement.

**Q23–Q26 were cited by five commits before they existed here.** The queue is this project's
memory and it had no record of them, so they are written down now from the commits themselves;
the wording is the commits', the reconstruction is the operator's. The same round also
**rewrote history**: `git reset` to `c1f22d8` discarded five commits (`0b7fb21`…`08b98f4`) whose
content was then re-landed as Q23–Q26. Both BLOCKING reviews from that hour (`052125Z`, `053950Z`)
reviewed the *discarded* chain, so the landed chain was ungated until `review-20260918T060952Z`
— which returned BLOCKING again, and whose three findings are fixed in the commit that adds this
text.

- [x] **Q23 · `satisfies` must not be vetoed by `needs_more_info`** (`04b6219`). A successful
      call fell through to the swap branch and the plane told the model "this tool cannot do
      what was asked" about the tool that had just answered it. `task-019` fired it on all four
      provider×run combinations. Only an `unrelated` verdict now justifies `different_tool`.
      Same shape as M0's missing `empty` option: an answer routed where it does not belong.
- [x] **Q24 · the attribution check must not fire on a one-run difference** (`38f63d2`). Strict
      equality on a rate fired on nearly every artifact, and a caveat that is always present
      carries no information. **Superseded** by `matched_pairs` in `4f8dde0`: a tolerance over
      aggregate counts still cannot see direction or task identity, so the bound became "drop
      any pair either arm failed on" instead of "decide whether to mention the difference".
- [x] **Q25 · bound redirection across different calls** (`6be7d70`). `max_same_retries` bounds
      identical re-runs of one call; nothing bounded redirection across *different* calls.
      `DEFAULT_MAX_RECOVERIES = 3`; past the budget the plane is not consulted at all, and
      `recovery_budget_spent` distinguishes that from a plane that never had an opinion.
      Evidence: `task-039`, where 12 redirects took a 2-turn/3.7s plane-off run to 8 turns,
      126.7s, 11× the tokens and no finish.
- [x] **Q26 · stamp the revision that rendered the report, not only the one that produced the
      rows** (`38f63d2`). The rows and the metric are two programs and either can move; the
      renderer is now identified by a content hash, verified by review `053950Z`.

**Q29 evidence (operator, 2026-09-18):** the per-metric run-to-run spread of the on-minus-off delta is measured in `ops/probes/2026-09-18-verdict-population.md` — 0.0 (errors, plane failures) to 10.8 points (irrelevant-context slice), 2.3 for task success, 0.6 for calls/task. Proposed resolution test: a metric counts as moved only if its matched-pair delta exceeds its own spread; otherwise the verdict must name it as unresolved. Under that test the efficiency wins stand in 6/6 passes and the quality losses stand only where they exceed the spread (qwen task success; the two second-pass slice regressions).

**Q29 closed 99a4e03.** The resolution test is implemented: `bench/report.py` carries `SPREAD_POINTS` (measured per metric, derived in `ops/probes/2026-09-18-verdict-population.md`) and `_outcome` counts a metric as moved only when its matched-pair delta exceeds its own spread, printing every sub-spread move as unresolved with the yardstick beside it. Symmetric by construction: the second pass's slice regression and the first pass's task-success gain are both unresolved. Under it, `glm`'s clean pass reads INCONCLUSIVE (task success +2.0 inside a 2.3 spread; slice -3.0 inside 10.8) and `qwen`'s reads QUALITY WIN on spurious-tool rate -16.7 against 8.9. **F-031 filed open** in the same commit: the efficiency branch tests net cost and p50, and net cost is 0.0 on both arms for a flat-rate provider, so the branch cannot fire — calls/task and p95 need exposing before the report can say "same quality, fewer calls". **That gap is closed at `30ab248`** (the call saving now carries the branch), so this note is read as what Q29's commit *filed*, not as the current state; the queue box was ticked 2026-09-18 12:57Z.

**Latest: Q31 — the verdict's call saving was not the table's own arithmetic, and the prose that
described F-031's gap now describes its closure — `c621868`** (tick 2026-09-18 12:53Z → 12:59Z,
**~6 min**, inside the 12-minute batch window and far inside the 35-min cap). `open_findings` was **0** (F-001…F-035 all
`FIXED`), so nothing outranked the queue; the queue's box **Q29 was ticked here** — it read `[ ]`
while this file's own tail said it had closed at `99a4e03`, the Q22 gap recurring — with its
acceptance re-derived at `bench/report.py:407-425` and the probe's derivation table rather than
taken from a commit message. **Q31 is this tick's own find**, made because the review gate has been
down since ~10:47Z (this tick's own gate: `rc=1 after 3s`, `verdict=unknown`, `NO REPORT PRODUCED`,
`ops/reviews/review-20260918T125642Z.md`) and the last four commits — F-031's fix, its revert, its
re-fix, the re-render — landed ungated: the clean pass's glm verdict printed `0.69 fewer model calls
per task` over cells reading `3.29` and `2.61`, which differ by `0.68`. Fixed at the source (the
saving is computed at the precision the table prints, and the gate tests that same number), all
three reports re-rendered, README's `Known gap (F-031)` paragraph and the probe's closing paragraph
moved to the closure, and the new test **fails against the pre-fix code with `abs(1.66 - 1.67) =
0.01`**. Suite 433 → **434**, all four `N tests` claims moved. **Q32 is queued, not fixed** — the
`0.63`/`0.6` spread precision, `_outcome`'s "run-to-run spread of identical code" tail (which
contradicts the probe's own B-3 correction), and F-031's detail calling qwen's *improved* p95 worse.
Lease claimed **FREE** at 12:53Z (`CLAIMED 1789735997`), refreshed at each step, released before the
chain; the audit lane's uncommitted board files and its untracked `ops/findings/audit-656ae39.md`
are folded into the write-back. **Mid-tick collision, recorded because a successor will read it out of
the history:** another session committed this lane's *in-progress* write-back as `c69c5a7`
(12:58:30Z), capturing the log row as a draft whose end (`13:38Z`) and duration (`45`) had not
happened and committing the then-untracked `ops/pace_run.sh`; `fc0697a` corrected the two cells to
the observed `12:59Z` / `6`, and `tests/test_docs.py`'s stable-cell exception list **names that
transition** (`c69c5a7→fc0697a`, alongside F-004's two) rather than silently forgiving it — so the
row's note that `pace_run.sh` was left untracked describes the tree as this tick read it, and the
file is tracked from `c69c5a7` on. The tick's own close is the release and the chain at ~13:02Z
(`fc0697a` and `ee3ff1a` landed inside that window); the log row's end cell is deliberately the
clock as the row was written, which the row says out loud, rather than a close that had not
happened when it was written (F-010). Three commits this tick, all green before their commit.
Next audit `14:45Z`, 60 min out, so the yield rule never applied and
the chain is allowed. `spend=$0`.
