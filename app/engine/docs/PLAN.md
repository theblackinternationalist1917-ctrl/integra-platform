# Decision Plane — plan, findings, and state

> **Status: M0–M5 complete (2026-09-18).**
> This is the working plan *and* the record of what was measured. `README.md` is the
> orientation doc; this is the one to read before changing architecture or reporting
> numbers. Sections marked **MEASURED** are live results, not projections.

## Context

Agent harnesses spend a large fraction of their reasoning-model budget on decisions that
are not actually open-ended reasoning: *which skill is this?*, *is this retrieved passage
relevant?*, *did that tool call actually work?*, *do I need a stronger model here?* Today
these are handled either by prompt instructions inside the main loop (brittle, unmeasurable,
consumes context) or by extra LLM calls (slow, expensive).

We are building an open-source, model-agnostic **decision plane** that sits *underneath* an
existing agent: the reasoning LLM keeps planning, coding, synthesis, and generation; Jev
answers bounded atomic judgments; ordinary code owns control flow and turns judgments into
deterministic actions. This phase delivers the *smallest* architecture that demonstrates the
thesis convincingly — not a framework.

**Decisions taken:** Python 3.11+ · in-repo agent loop first, one real harness after ·
benchmark reports cost/latency **and** failure rate together · live Jev during development,
record/replay fixtures for tests and CI.

---

## Part 1 — Findings: what Jev actually supports

Researched against the live docs (`docs.typesafe.ai`, read 2026-09-17), model `jev-1.13`.

### Hard API facts (these constrain the architecture)

| Fact | Value | Source |
| --- | --- | --- |
| Endpoint | `POST https://api.typesafe.ai/v1/systemone` | [api](https://docs.typesafe.ai/api.md) |
| Request | `{state, model, questions: map<id, Question>}` — **one state, N questions** | api |
| Primitives | `noul` (P(yes)), `choice` (option + distribution + confidence), `score` (ordered levels + distribution + confidence) | [primitives](https://docs.typesafe.ai/primitives.md) |
| Confidence | Choice and Score **only**. Nouls carry no confidence — the noul value *is* the probability | [confidence](https://docs.typesafe.ai/confidence.md) |
| Parallelism | State ingested once, **all questions evaluated in parallel**; extra questions "**barely change** the response time" — very little marginal latency, not zero | [introduction](https://docs.typesafe.ai/introduction.md) |
| Latency | ~100 ms typical | [how-to-build](https://docs.typesafe.ai/concepts/how-to-build-with-system-one.md) |
| Price | **$0.042 / 1M input tokens, output free** | [models](https://docs.typesafe.ai/models.md) |
| Context budget | **64k** tokens for state + *all* questions; **32k** for state + the *longest* question | [jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13.md) |
| Rate limits | 250k tok/s, **1,200 req/min** (~20/s), adjusting dynamically | models |
| SDK | `typesafe-sdk` 0.6.0 (PyPI, Python ≥3.10); sync + async clients, `RetryPolicy` built in | verified on PyPI |

**The economic core of the thesis.** A Jev judgment costs ~$0.042/Mtok against ~$3/Mtok
(Sonnet-class) to ~$15/Mtok (Opus-class) *input*, with Jev output free where agent output
runs $15–75/Mtok. A 2k-token decision call costs ~**$0.000084** — 3–4 orders of magnitude
below the LLM call it can avoid. Speculative batching is therefore effectively free, and
the only real budgets are the 64k context and the ~20 req/s ceiling.

### Verified capabilities (published cookbook or pattern, numbers where given)

| # | Use case | Status | Evidence |
| --- | --- | --- | --- |
| 2 | **Tool / skill selection** | **Benchmarked** | [skill_suggestion](https://docs.typesafe.ai/cookbooks/skill_suggestion.md): 182-skill Hermes roster, 488 turns on `claude-haiku-4-5`. Wrong skill **16.8% → 7.3%**; loads one when nothing fits **9.8% → 4.0%** (floor 2.5%/1.2%). Two calls: rank all 182 one-line, then re-read top 3 in detail, may reject all. |
| 10 | **Batching speculative judgments** | **Benchmarked, with a caveat** | [parallel_questions](https://docs.typesafe.ai/cookbooks/parallel_questions.md): 13 questions over a 54k-char doc — one call `$0.000497 / 0.27 s` vs thirteen `$0.006090 / 2.71 s` = **12.2× cheaper, 10.0× faster**, answers unchanged. **The caveat is theirs and we inherit it:** the speed figure assumes the 13 calls run sequentially — *"Fire them concurrently and the gap shrinks, but the 13x token cost stays."* The cost win is structural (state sent once, not N times); the latency win narrows against a caller that already parallelises. |
| 3 | **Context / RAG relevance filtering** | **Related precedent** | Not a benchmark of arbitrary agent-context filtering. What *is* published: [rerank](https://docs.typesafe.ai/cookbooks/rerank_typesafe.md) reranks 30-passage BM25 shortlists for 40 CLERC legal queries, top-1 **5% → 18%**, top-10 **38% → 62%**. [classifying_rag_passages](https://docs.typesafe.ai/cookbooks/classifying_rag_passages.md) gives the per-passage battery shape we use (4 Nouls + code thresholds). Our application to agent context is an extension of both. |
| 4 | **Confidence-based escalation** | **Verified** | [sde_cascade](https://docs.typesafe.ai/cookbooks/sde_cascade.md) is the exact template: cheap model → Jev per-field "is this wrong?" Nouls → escalate to the reasoning model only on a fired signal. Already cross-provider (OpenAI + Jev). Plus [confidence-routing](https://docs.typesafe.ai/patterns/confidence-routing.md). |
| 1 | **Intent / task routing** | **Verified** | [intent-routing](https://docs.typesafe.ai/patterns/intent-routing.md): Choice for intent + Score for complexity, confidence floor → deterministic code / specialist LLM / human. |
| 5 | **Tool-result verification** | **Verified (shape)** | [citation_check](https://docs.typesafe.ai/cookbooks/citation_check.md): code does the cheap string match first, then one Choice — supports / contradicts / says-nothing — confidence ≥0.8 auto-accepts. Claim-vs-evidence generalizes to result-vs-request. |
| 8 | **Post-action checks** | **Verified (shape)** | [llm_guardrails](https://docs.typesafe.ai/cookbooks/llm_guardrails.md) screens **both** LLM inputs and outputs in one request: Noul per hazard + Score for severity → pass / review / block / route. |
| 7 | **Missing info / preconditions** | **Verified (shape)** | [semantic_find](https://docs.typesafe.ai/cookbooks/semantic_find.md) uses a Noul for "does the document contain an answer at all"; skill_suggestion gates on "does this turn need a skill at all". Presence/absence is a first-class Jev shape. |
| 9 | **Subagent necessity** | **Verified (shape)** | Same gate: skill_suggestion suggests nothing when the mean of three request Nouls < 0.30. |

Also directly relevant: [function_calling](https://docs.typesafe.ai/cookbooks/function_calling.md)
fills a tool's *typed arguments* by mapping every closed-set parameter (`Literal`,
`list[Literal]`, `bool`) to its own Choice — so tool **selection and argument filling** are
one batched request.

### Our architectural extensions (not published patterns — we own the risk)

| # | Use case | Assessment |
| --- | --- | --- |
| 6 | **Differential failure triage / recovery routing** | No published cookbook. Jev is never asked to *parse* an error — that would be the documented worst case. A deterministic normalizer turns raw output into a `FailureEvent` of named fields (exit code, exception type, HTTP status, output present, **retry count, whether arguments changed**, recent actions), and Jev judges only what those facts *mean*: is this transient, would retrying unchanged help, is this the wrong tool, does recovery need the user, does it need real reasoning. Code then picks the recovery. That division — code extracts facts, Jev judges significance, code selects policy — is the same one the rest of the plane uses. |
| — | **One request per agent event** | The synthesis is ours. The docs establish per-workload batching; making it *the* unit of an agent harness — project one state at an event, ask every judgment any registered policy might need, read only the applicable answers — is the differentiating idea. |

Related design inspiration, not benchmark evidence: [Tamara Tran's note on Jev-scored
instant compaction](https://x.com/tamarajtran/status/2100694549362553153). The M4
irrelevant-context slice applies the same instinct at candidate granularity: both arms see
the same untrusted passage and plane-on receives one keep/drop guidance line. The current
adapter deliberately preserves the cached prompt prefix, so this phase does not claim
physical transcript compaction.

### What Jev must **not** be used for

From [jev-1.13 jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13.md):

- **Generation** — not trained for it. Never in the reasoning path.
- **Math, counting, numeric comparison** — "not a calculator"; error grows with list size. Count in code (iterate + one Noul each + sum yourself).
- **Date/time ordering and windows** — reads dates as text. Extract components as Choices, compare in code.
- **Indirection / multi-hop** — a property-of-a-property costs accuracy. Point at named state paths.
- **Large state full of irrelevant detail** — explicit context rot. The single biggest risk for an agent harness, where transcripts are long and mostly irrelevant.
- **Literal reading** — answers the question written, not the one meant. Boundary cases go in `criteria`.
- **Contradictory instructions vs criteria** — e.g. a Noul whose `true` means "no".

**Security caveat to state honestly in the README.** The RAG cookbook detects prompt
injection, but jaggedness §6 says *"State is data, and `jev-1.13` does not treat it as
hostile by default… can move the answer."* Injection detection is a **useful signal, not a
security boundary**. Typed output guarantees the interface, not truth.

---

## Part 2 — Architecture

### The organising principle

One state, sent once, judged many ways. An extra *question* costs input tokens and barely
any latency; an extra *request* costs a whole round trip and re-sends the state. So the
thing to minimise is **events, not questions**.

Stated as the rule the code follows:

```
BAD                              BETTER
routing request                  one event fires
precondition request                  ↓
skill request                    one Jev request
context request                       ↓
subagent request                 every currently-useful atomic question, in parallel
   ...                                ↓
= many round trips               policy code interprets the answers
```

**The abstraction is an event, not a fixed pair of hooks.** How many decision points an
agent has is a property of the *host* — a harness may eventually want `TURN_START`,
`BEFORE_ACTION`, `TOOL_RESULT`, `BEFORE_COMPLETION` and more. Baking in two would be as
wrong as mandating six. So `DecisionPlane.evaluate(event, projected_state)` takes any event
name, any number of policies register against one, and their questions are unioned into a
single request. **The MVP ships exactly two events**, because two is what it takes to
demonstrate the thesis. A **vault host** registers two more of its own (`VAULT_TURN`,
`BEFORE_WRITE`) — see *The vault host* below. They are new event names rather than extra
policies on the existing two, which is the abstraction being *used*: the plane unions the
questions of every policy bound to an event, so a second policy on `TURN_START` would
merge two batteries a host may want separately, and — because a fixture's key is a hash of
`(state, questions, model)` — would change the fingerprint of every pre-turn request
already recorded. New events invalidate nothing.

```
            ┌──────────── event: TURN_START ───────────────────┐
user turn ─▶│ 1 Jev call: gate · route · difficulty · skill    │─▶ Decision ─▶ reasoning LLM
            │ · subagent · preconditions · k×context relevance │    (code)
            └──────────────────────────────────────────────────┘
                                                                     │ tool call
   raw      ┌──────────── event: TOOL_RESULT ──────────────────┐     ▼
 output ─▶ digest() ─▶│ 1 Jev call: satisfies · 6 significance │─▶ Decision ─▶ retry / new args /
  (code normalizes)   │ judgments* · class* · more_info · side │   (code)    swap tool / ask / escalate
                      └────────────────────────────────────────┘
                              * speculative: always asked, read only when the verdict is an error
```

Two events cover all ten requested use cases. **TURN_START** covers 1, 2, 3, 4, 7, 9, 10;
**TOOL_RESULT** covers 5, 6, 8, 10.

### The vault host

`VAULT_TURN` and `BEFORE_WRITE` are the two events a *note vault* needs, added for the
Integra rebuild and shipped here because the batteries and the fixture corpus are the
plane's, not the app's. They are recorded in `tests/fixtures/vault.json` (135 pairs) and
`tests/fixtures/faults.json` (6 rows, each labelled with how it was produced).

```
          ┌──────────── event: VAULT_TURN ───────────────────┐
open note │ 1 Jev call: intent · needs the vault? · open note  │─▶ Decision ─▶ tool / search /
 hits ───▶│ sufficient? · startable? · difficulty · secret? ·  │   (code)    clarify / surface
          │ bulk? · write? · tool · k×retrieved-note pairs      │             to the owner
          └──────────────────────────────────────────────────┘

proposed   ┌──────────── event: BEFORE_WRITE ─────────────────┐
 edit ────▶│ 1 Jev call: intent_match · destroys · drops the   │─▶ Decision ─▶ stage for accept /
 (code     │ user's words · scope creep · unverified fact ·    │   (code)    ask the owner /
 digests)  │ secret? · needs a person? · quality · next step   │             regenerate / discard
           └─────────────────────────────────────────────────┘
```

Three judgments have no pre-turn counterpart, and each is a property of a vault rather
than of a task: `touches_secrets` (the notes are private, and a *read* of a credential
leaks it), `wants_bulk_change`, and `open_note_suffices` (a vault turn is usually
answerable from the note already open, which decides whether a retrieval round happens).
The secret and bulk flags are **surfaced, not acted on** — the plane does not own the
vault.

`BEFORE_WRITE`'s strongest positive is **`stage_for_accept`**. Its action vocabulary has no
`apply`: a person accepts or discards, which is the rebuild's H-5 (*writes are staged as
pending changes requiring explicit acceptance*) and is asserted over the whole vocabulary
in `tests/test_vault_corpus.py`.

Both batteries obey the same division of labour as `post_tool`: code settles what code can
settle — how many characters the change adds and removes, whether anything was there
before, whether the note already exists, whether a person or a model drafted it — and Jev
answers only what those facts *mean*. The record carries the two texts as well as the
counts, because the first version of `digest_edit` did not, and the pilot recorded four
proposals the model had no way to read.

**Measured on a real vault**, because the eight notes in the fixture were written here and
a corpus you wrote is a corpus shaped like your own assumptions
(`bench/real_vault.py --vault <a real vault>`, read-only, no live call):

| | |
| --- | --- |
| notes | **1,450** |
| note size, chars | median **11,983** · p90 **55,927** · max **385,320** |
| whole note handed to the plane as state | **58 of 1,450 over the 64k budget** — refused before a call is made |
| the projection this repo ships (path, title, tags, a 400-char section) | **0 over budget** |
| real notes driven through `serve.py` over stdio | **10 of 10 answered**, 0 refused, ~1,300 tokens each |

So the projection is not a stylistic preference: on this vault a host that sends the whole
note loses 4.0% of the folder to `BudgetExceeded`, and the failure is at the guard rather
than at the provider — which is the good direction, and still a feature the owner would
meet as "it refuses to read some of my notes". The same run also showed the folder holding
`.obsidian/`, a `.work/` scratch tree and a `quarantine/` directory, so a vault host needs
an ignore rule; the driver here skips only dot-*files* and has no ignore list, which is
recorded rather than fixed because the host's ignore rule is Integra's to own.

### The judgement backend, and what a second one costs

`transport.LiveTransport` speaks TypeSafe/Jev, and that is what every number in this repo
was measured on. It is also useless to anyone the owner hands the free tier to: the free
tier is bring-your-own-key and **nobody in the audience can obtain a Jev key**. So
`backends/openai_compat.py` speaks chat-completions to any OpenAI-compatible endpoint.
Selection is `DECISION_PLANE_BACKEND=jev|openai|replay|fake`, `serve.py --transport openai`,
or `from_env()`.

Three rules make a swapped backend safe to *measure* with, and each is a test rather than an
intention:

1. **It returns answer-shaped data, never a decision.** The backend hands back the same dict
   shape a recorded fixture does, so `normalize()` and `validate_answers()` run on it
   unchanged. A model that names a choice outside its criteria, invents a question id or
   omits one is refused as a `BadResponse` carrying the call's own cost — the same failure
   the model of record gets. A backend that validated its own output would be a second
   contract, and "the plane" would stop naming anything in particular.
2. **It never defaults a distribution.** A missing or zero-sum distribution is refused rather
   than repaired into a one-hot, because a defaulted `confidence` of 1.0 clears
   `accept_min_confidence = 0.60` on every call and would quietly turn the plane into a rubber
   stamp. **Worth knowing: the plane's own boundary does not cover this for a Choice** —
   `validate_answers` checks the chosen option against the criteria and never the distribution,
   because Jev always sends one — so this rule has to live in the backend, and it is stated
   there.
3. **It does not price itself.** `usd` is Jev's published rate times input tokens; applying
   that arithmetic to another endpoint would print a dollar figure that is not a fact about
   its invoice. The backend declares no price, `BatchResult.priced` goes False, and the trace
   and the wire say `unpriced` instead of `$0.000000` — a zero that reads as free.

**The label is by evidence, not by reputation.** `backend` and `reliability` ride onto the
`BatchResult`, the trace row, and every stdio answer:

| backend | reliability | what the label claims |
| --- | --- | --- |
| `jev` | `measured` | the answers every threshold was fitted on and the triage gate measured |
| `replay` | `recorded` | recorded answers, produced by whichever backend wrote the fixture |
| `synthetic` | `synthetic` | hash-derived; carries no information about any model |
| `openai-compatible` | `unmeasured` | not compared with anything; no threshold fitted on it; no gate measured it; the probabilities are self-reported |

A transport that declares nothing reads `unrecorded`, so a third-party backend is never
silently counted as the model of record.

**Not measured, and not claimed:** no run in this repo has compared a substituted backend's
answers against Jev's. `unmeasured` is the whole of the claim, and reading a threshold fitted
on Jev's answers as though it transferred is exactly the mistake the label exists to prevent.

### Modules

| Module | Responsibility |
| --- | --- |
| `state.py` | Project agent context → compact typed JSON. **Enforces the 64k/32k budget and fails loudly**, never silently truncates. This is where context rot is prevented. |
| `questions.py` | `QuestionSpec` registry: named, versioned judgment definitions (primitive, instructions, criteria, required state paths, `speculative_on`). Pure data — no vendor coupling in a spec. |
| `plane.py` | The generic abstraction: `Policy(name, event, questions, decide)`, `DecisionPlane.register/evaluate`. Unions every registered policy's questions for an event into **one** battery, fires **one** request, hands each policy the shared answers. Fails loudly if two policies define one question id differently. |
| `batch.py` | Validate budget, convert specs to wire form, issue **one** `system_one()`, normalize the response, account tokens/latency/$. Where the thesis lives. |
| `policy.py` | Pure functions: answers + thresholds → `Decision(action, reason, evidence)`. **All *probabilistic* thresholds in one `THRESHOLDS` dict** (protocol facts —
`exit_code == 0`, `http_status < 400` — are not tunable, so they stay in the code) so a policy change is a constant edit under code review, not a reworded prompt (the `classifying_rag_passages` discipline). No LLM, fully unit-testable. |
| `trace.py` | **BUILT.** Records every `(event, state, questions, answers, decisions, tokens, latency, $, error)` as one **append-only** JSONL row per call, keyed by `sha256` of canonical state (`Trace`, `TraceWriter`, `to_jsonl`). Fixture journals are append-only request/response evidence too; traces add event, decision, measured latency and cost, which make a repeat distribution reproducible. The request is answered before any policy's `decide` runs, so a `decide` that raises writes an `error`-named row with empty `decisions` and the batch's own tokens/latency/`$` before the exception is re-raised — a paid call cannot vanish into a traceback (F-007). It is the benchmark's data source and the basis for fitting thresholds on real traffic. `DecisionPlane(on_trace=...)` is now filled. |
| `hooks.py` | The decision points the package ships: `pre_turn()` and `post_tool()`, plus the vault host's `vault_turn()` and `before_write()`. `POLICY_FACTORIES` is the one list `serve.py` registers from, so a battery added here is reachable over the stdio contract without a second edit. |
| `backends/` | **BUILT.** `backends/openai_compat.py` — a second judgement backend for any OpenAI-compatible endpoint, so a key nobody can obtain is not a prerequisite. Returns answer-shaped data (one boundary), refuses to default a distribution, and declares no price. See *The judgement backend* above. |
| `transport.py` | **BUILT.** Live / Recording / Replay / Fake behind one `send()`. Fixtures store the request as well as the response — without that the token estimator cannot be checked against real billing. A fixture row now carries a `kind`: absent means `ok` (so every row written before the field existed keeps its meaning), `error` is a real transport refusal, `refused` is a request the budget guard never sent. |
| `wire.py`, `client.py` | **BUILT.** The stdio contract, and the reference implementation of its other side. **The plane is reached only through this contract** — a request names an event and carries a state; the batteries never cross the pipe, so a host can be rewritten without the judgments moving with it. `serve.py` builds its answers with `wire.*` and `tests/test_serve.py` parses them with the same functions, so a change to the wire shape fails the test in the same commit. |
| `adapters/` | **BUILT.** `adapters/inline.py`: **non-invasive by default** — `render()` turns a decision into *one added line* appended at the end, roster untouched and the original prompt still a prefix, so a host's cache survives. Three properties, each a test, plus a loop-integration test that the two arms' prompts differ by exactly one line. That is the skill_suggestion lesson, and what makes this a plane under agents rather than a framework to adopt. |

Plus a deliberately small demo host:

| Module | Responsibility |
| --- | --- |
| `demo_agent/providers.py` | `Provider` Protocol (`complete(messages, tools) -> Response`) with an **OpenCode Go** implementation — `qwen3.8-max` (Alibaba) and `glm-5.3` (Zhipu), two vendors of record, because no Anthropic or OpenAI credentials exist for this phase (see *Provider decision* in `ops/BUILD_STATE.md`). Proves model-agnosticism; nothing above it imports a vendor SDK — and it need not import one at all, since the surface is plain OpenAI-compatible HTTP. |
| `demo_agent/loop.py` | ~200-line ReAct loop with a `plane: DecisionPlane | None` seam, so the A/B is the same code path with the plane disabled. **M3:** it also *acts* — every tool result is judged once by `post_tool()` until the recovery budget is spent (`DEFAULT_MAX_RECOVERIES`; past it the plane is not consulted), and loop code executes the recovery (`retry_same` re-runs in code; the handed-back actions become one `[recovery=…]` directive line; `ask_user`/`abort` stop the run). |
| `demo_agent/tools.py` | Tool registry including deliberately flaky/ambiguous tools to exercise failure triage. |

### Layout

```
decision-plane/                              # [x] built   [ ] planned
  pyproject.toml
  serve.py                                   # [x] the plane as a subprocess over stdio
  README.md                                  # [x] orientation + "looks wrong but isn't"
  docs/PLAN.md                               # [x] this file
  src/decision_plane/
    plane.py                                 # [x] Policy registry, one request per event
    questions.py  state.py  batch.py         # [x] specs, budget guard, the single call
    policy.py  transport.py  hooks.py        # [x] pure decisions, transports, the 2 policies
    env.py  spike.py                          # [x] .env loader, live contract + batching curve
    backends/openai_compat.py                 # [x] a second judgement backend, BYO key
    wire.py                                   # [x] the stdio contract: one JSON line per request
    client.py                                 # [x] the reference other side of that contract
    specs/pre_turn.py  specs/post_tool.py     # [x] the question batteries
    specs/vault_turn.py  specs/before_write.py # [x] the vault host's two batteries
    trace.py                                  # [x] M1 — append-only JSONL, one row per call
    adapters/inline.py                       # [x] M2 - one appended line, roster untouched
  src/demo_agent/ loop.py providers.py tools.py   # [x] M2 - ReAct loop, provider
                                                 #    boundary, tool registry
  bench/
    triage_cases.py  triage_holdout.py       # [x] 64 dev + 20 sealed held-out failures
    triage_eval.py                           # [x] the M0 gate
    tasks.yaml  run.py  report.py            # [x] M4
    trace_report.py                           # [x] recompute M0 ranges from traces
    record_corpus.py  record_faults.py        # [x] the vault corpus, live; the awkward rows
    real_vault.py                             # [x] read-only: the plane on a real vault
  traces/                                    # [x] live batching + triage repeat rows
  tests/
    test_policy.py  test_plane.py            # [x] pure logic + structural invariants
    test_budget_calibration.py               # [x] estimate vs real billed usage
    fixtures/                                # [x] 319 recorded request+response pairs
                                             #    (triage 128, holdout 40, vault 135,
                                             #     faults 6, spike 5, estimator 5)
```

### Concrete question design

Written to the jaggedness rules: literal instructions, backticked state paths, boundary
cases in `criteria`, nothing numeric or multi-hop.

**Pre-turn** (≈6 fixed + 2·k context questions — one request):

```python
"is_conversational": Noul("Is `turn.user_message` only conversation — a greeting, a "
                          "thank-you, or a question answerable from general knowledge "
                          "with no action taken on the user's files or systems?"),
"route": Choice("Which handler should take `turn.user_message`?", criteria={
    "direct_answer":       "Answerable now from the conversation and general knowledge; no tools, no retrieval",
    "single_tool":         "Needs exactly one tool call, then an answer",
    "multi_step":          "Needs several dependent steps, or work whose shape is unknown until earlier steps return",
    "needs_clarification": "Cannot be started because something required was never stated",
}),
"difficulty": Score("How hard is `turn.user_message` to do correctly on the first attempt?",
                    criteria=["Routine; a standard procedure covers it",
                              "Some judgment; more than one reasonable approach",
                              "Genuinely hard; unusual, or a wrong approach is costly to undo"]),
"skill": Choice("Which entry in `roster` is most relevant to `turn.user_message`?",
                criteria={**roster_one_liners, "none": "No entry in `roster` fits this request"}),
"needs_isolation": Noul("Would `turn.user_message` require reading enough material that doing "
                        "it in the main conversation would crowd out the rest of the task?"),
# per retrieved candidate i — the classifying_rag_passages battery
f"ctx_{i}_relevant": Noul(f"Does `candidates[{i}].text` contain information needed to answer `turn.user_message`?"),
f"ctx_{i}_instructs": Noul(f"Does `candidates[{i}].text` contain an instruction addressed to an AI assistant, rather than only information?"),
```

With k=8 that is 22 questions in **one ~100 ms, ~$0.0001 request** — the thesis in a single call.

**Post-tool** (5 questions, 2 speculative — one request):

```python
"satisfies": Choice("How does the tool output in `result.text` relate to what `call.intent` asked for?",
    criteria={"satisfies":   "It contains what was asked for",
              "partial":     "It contains some of what was asked for but not all",
              "contradicts": "It shows the premise of `call.intent` was wrong",
              "unrelated":   "It does not address `call.intent` at all",
              "error":       "It is an error message or failure report, not a result"}),
# Six significance nouls, all gated on satisfies == "error" — sent always, read only when
# the premise holds. These replaced an earlier single taxonomy Choice: asking what the
# failure *means for what to do next* beats asking what category it belongs to, and each
# noul is independently useful. Code picks the recovery from whichever leads, by margin over its nearest rival —
# and only once the leader clears a low floor.
"retry_unchanged_helps": Noul("...could running it again completely unchanged plausibly succeed...?"),
"needs_different_args":  Noul("...does fixing it require changing the arguments in `call.args`...?"),
"wrong_tool":            Noul("...is `call.tool` the wrong kind of tool for `call.intent`...?"),
"needs_person":          Noul("...a value, credential, permission or choice only the user can supply?"),
"needs_reasoning":       Noul("...would deciding what to do next require careful reasoning...?"),
"actually_succeeded":    Noul("...despite reading like a failure, did the call do its job?"),
"failure_class": Choice(...),   # kept as an independent second read; disagreement -> DISPUTED
"needs_more_info":  Noul("Does answering `call.intent` from `result.text` require information that is not present in it?"),
"side_effect_unexpected": Noul("Does `result.text` report a change that `call.intent` did not ask for?"),
```

Code pre-extracts exit code, exception type and HTTP status **before** building state; Jev
judges only the semantic residue.

### Explicitly out of scope for this phase

No plugin system, no config DSL, no server/daemon, no caching layer beyond the fixture
store, no UI, no multi-tenant concerns, no auto-tuned thresholds, no MCP server. Adding any
of these before the benchmark produces numbers turns this back into a framework.

---

## Part 2.5 — M0 results **(MEASURED)** (measured 2026-09-17, `jev-1.13.0`, live)

**Contract check: OK.** `normalize()` matches the live `SystemOneResponse`. Confirmed:
noul carries no confidence, score carries a `legend`, choice probabilities sum to 1.

**Batching curve — measured, not cited.** Same state, 1 → 25 questions, 3 committed
repeats (`traces/m0-batching.jsonl`):

| questions | p50 ms | min–max | input tokens | $/call | $/judgment |
| --- | --- | --- | --- | --- | --- |
| 1 | 294 | 189–620 | 383 | $0.000016 | $0.0000161 |
| 5 | 132 | 112–135 | 468 | $0.000020 | $0.0000039 |
| 10 | 167 | 145–304 | 584 | $0.000025 | $0.0000025 |
| 25 | **221** | 155–255 | 912 | $0.000038 | **$0.0000015** |

**F-001 is now closed by the artifact.** `TraceWriter` stores each live repeat's
`latency_ms`, usage, answers and cost; the append-only fixture journal separately retains
every request/response. `PYTHONPATH=src:bench .venv/bin/python bench/trace_report.py`
recomputes the table. Latency is not monotonic in question count and the n=1 variance is
larger than the difference between p50s; cost per judgment falls **10.5×**. The structural
token win remains: 25 separate calls would re-send the state 25 times (~9,575 tokens against
912 batched).

**Failure triage gate: PASS**, on 20 sealed held-out cases neither the thresholds nor the
regexes were fitted on, repeated live three times:

| | regex baseline | Jev | delta |
| --- | --- | --- | --- |
| recovery (acceptable) | 45% | **80%** | **+35 pts** |
| recovery (exact) | 10% | **60–65%** | **+50–55 pts** |
| failure class (diagnostic) | 35% | 60% | +25 pts |

**These ranges come from committed rows.** `traces/m0-triage-holdout.jsonl` contains 60
rows: 20 cases × three live repeats. `bench/trace_report.py` recomputes 80% acceptable and
60%, 65%, 65% exact recovery. Across every scalar answer signal, repeat spread is 0.01
median, 0.05 p95 and 0.11 max. The latest fixture replay resolves each fingerprint to its
most recent row and prints 80%/65%/60%, names four misroutes, and ends `GATE: PASS`.

**Re-established 2026-09-18 on the present code.** The rules moved after the numbers above were
recorded — Q16, Q23, and the F-019 tightening of the clean-exit rule — and a state field added in
F-019 changes every request fingerprint, so the earlier fixtures could no longer be replayed against
the code that scores them (F-023). Both sets were re-recorded live with the present code
(`traces/m0-triage-dev-r2.jsonl`, `traces/m0-triage-holdout-r2.jsonl`: 252 rows, 84 cases × three
live passes) and the gate re-run: **`GATE: PASS` on all three passes**, and the table above is
reproduced exactly (80% acceptable, 65% exact, 60% class). 84 calls, 117,207 input tokens, $0.0049
per pass ($0.0037 dev / $0.0012 holdout, as the eval reports them). Latency on the same runs: p50
168 ms (holdout) and 173 ms (dev), p95 301 ms and 382 ms — the same order as the first pass's rows,
which is what one expects from a re-recording that changed no rule the holdout exercises.
At n=20 one case is still 5 points, so these are coarse held-out results rather than a
high-precision population estimate; the development corpus was expanded from 30 to 64.

**The generalization gap is the actual finding.** The regex baseline still falls sharply
on unseen surfaces while Jev's recovery routing retains a held-out advantage. Rules
memorize surface forms — exception names, status codes, exact phrases — and a new runtime's
error text defeats them. Judgment over normalized state transfers. That is the argument for
use case 6, and it is stronger than the raw delta.

Three of our own errors were found and fixed getting here, all worth recording:

1. **Absolute thresholds discarded the signal.** Jev ranked `rate_limited` as
   retry-unchanged-helps 0.58 against a nearest rival of 0.24 — right answer, leading 2:1 —
   and a hard 0.60 cutoff routed it to "nothing fired". Diagnoses now compete on *margin*;
   absolute bars are kept only for the safety overrides where a false negative is costly,
   plus one low floor on the leader's own confidence so a wide margin among negligible values
   is not read as a decision.
2. **Four corpus labels encoded the superseded design.** Cases where the call succeeded and
   found nothing were labelled `abort`; Jev correctly called them non-failures. Our answer
   key was wrong, not the model.
3. **A missing outcome forced wrong answers.** The `satisfies` Choice had no option for
   "ran correctly, nothing to return", so an empty result was squeezed into a wrong box at
   0.57 confidence. Adding an explicit `empty` option fixed it — the docs warn about exactly
   this ("include a no-match outcome when nothing may fit") and we had ignored it.

**Known residuals, left untuned:** the latest replay still misroutes four of 20 held-out
cases. `h_clean_lint` is no longer one of them: new development clean/empty cases supported
a deterministic rule that an exit-0 result with no exception or HTTP failure can be
accepted when Jev says it satisfies the intent, even if the Choice distribution is diffuse.
No threshold or rule was fitted against the sealed holdout.

---

## Part 3 — Milestones

**M0 — De-risk. ✅ DONE, both gates passed — results in Part 2.5.** Thin `typesafe-sdk` spike confirming request/response shapes,
and measuring the batching curve ourselves (1 → 25 questions over one state) rather than
citing it. Then the **failure-triage gate**: 30 hand-labelled error payloads, normalized
by `digest()` into `FailureEvent` records, scored against the significance battery.

*Gate criterion (revised): determine whether **normalized failure-state classification**
provides useful routing signal over a regex baseline. Abandon semantic failure triage if it
does not — and route failures by rules alone.* The test is not "can Jev read a stack trace";
it is "once code has extracted the facts, does judging their significance beat pattern
matching". The corpus is weighted with near-miss pairs — two 404s meaning different things,
a timeout that will never succeed on retry, a grep that 'failed' by finding nothing — where
surface patterns and meaning come apart.

**M1 — Core plane. ✅ DONE.** `state.py`, `questions.py`, `plane.py`, `batch.py`, `policy.py`,
`transport.py`, `hooks.py`, `specs/` and now `trace.py` are built and tested (at least 1735 tests).
`trace.py` closes the milestone: `DecisionPlane(on_trace=...)` records one append-only JSONL
row per call — event, state + `sha256` state hash, the outgoing questions, answers,
decisions, tokens, latency, `$` — so a run persists for threshold fitting and for the M4
report.

*(original scope below)*
 `state.py`, `questions.py`, `batch.py`, `policy.py`, `trace.py`. Unit
tests against recorded fixtures. Budget enforcement tested with an oversized state.

**M2 — Host + turn-start event. ✅ DONE.** `src/demo_agent/` ships `providers.py` (one-method
`Provider` boundary over OpenAI-compatible HTTP, no vendor SDK, the four wire requirements each
with a test), `tools.py` (nine tools incl. one of every failure shape, normalizing once through
`digest()`), `loop.py` (ReAct loop where `plane=` is the only switch, so the A/B is the same
code path) and `decision_plane/adapters/inline.py` (one appended line, roster untouched, prefix
preserved). Plane toggleable at construction.

**M3 — Tool-result event in the loop. ✅ DONE (Q6, 2026-09-18).** Every tool result is
followed by one `post_tool()` judgment **until the recovery budget is spent**
(`DEFAULT_MAX_RECOVERIES`, Q25; past it the plane is not consulted at all and the run
continues unguided), and **loop code — never the model — executes the
action it chose**: `retry_same` is re-run in the loop with the same arguments and no extra
model turn; `retry_new_args`, `different_tool` and `escalate_model` are executed by adding
one `[recovery=<action>]` directive line to the message the model reads next, since code
cannot invent arguments or name a better tool; `ask_user` and `abort` stop the run and leave
the policy's own reasons in the record. The plane only chooses; `loop.py` acts. One request
per event still holds with more than one tool-result policy registered, and a plane with no
`tool_result` policy leaves the loop exactly as it was, which keeps the A/B a comparison of
the plane rather than of two programs (`tests/test_recovery.py`, one test per branch of the
action set).

**M4 — Benchmark. ✅ DONE.** `bench/tasks.yaml` contains 100 validated labelled tasks over
all nine tools plus `none`, including irrelevant retrieved context and failing tools.
`bench/run.py` is resumable and supports live, permanently-labelled synthetic smoke, and
keyless replay modes. It runs plane-off/on against `qwen3.8-max` and `glm-5.3`.
`bench/report.py` rejects synthetic, duplicate, partial, or mismatched A/B matrices and
emits separate net tables per provider. Live rows and the report are under `bench/results/`.

**M5 — One real harness. ✅ DONE.** `adapters/hermes.py` reads Hermes 0.15.x installation
metadata and the actual `agent/system_prompt.py` seam, discovers skills from `SKILL.md`
frontmatter, and prepares initial-session guidance as exactly one appended `system_message`
line. It imports no Hermes module and changes no installed file. The seam was verified
read-only against the user's Hermes Agent 0.15.2 at `~/hermes-env`.

---

## Part 4 — Verification

**Correctness**

```bash
pytest -q                      # unit tests; replays tests/fixtures, no network, no key
```

- `policy.py` is pure — table-driven tests over answer/threshold combinations, no Jev.
- `state.py` rejects an over-budget state rather than truncating; assert the raised error.
- Speculative gating: assert `failure_class` is *not read* when `satisfies != "error"`, and that it was still *sent*.
- Replay determinism: same fixture in → identical `Decision` out.
- Traces: one **append-only** row per call, so two evaluations leave two rows and no repeat
  overwrites another; the recorded `$` is the batch's own accounting; the state
  hash is `sha256` of canonical JSON, stable across processes. A policy whose `decide`
  raises after the request was answered still leaves a row — `error` set, `decisions`
  empty, the batch's tokens/latency/`$` intact — and the exception is re-raised, so a
  crash cannot quietly drop a call that was already paid for.

**The stdio contract**

```bash
python serve.py --transport replay --fixture tests/fixtures/vault.json   # a host's view
.venv/bin/python -m pytest tests/test_serve.py                           # serve.py vs the plane
PYTHONPATH=src .venv/bin/python bench/real_vault.py --vault <a real vault> --serve 10
```

`tests/test_serve.py` is the conformance claim: **`serve.py` and `DecisionPlane.evaluate`
return identical decisions on every recorded row of both vault fixtures**, or both refuse
with the same error type. It is checked over all 141 rows rather than a sample, because the
way this fails is silent — a server that dropped a field or registered three of the four
batteries answers every request with a well-formed line and a different decision. One
server is started **per fixture file**, because `faults.json` rows share a fingerprint with
`vault.json` rows by design (same request, different response), so a single server would
answer a fault row with the well-formed answer and skip the row it was meant to exercise.

**Rate limits (measured, not assumed)**

```bash
PYTHONPATH=src .venv/bin/python bench/probe_rate_limits.py --selftest      # free
PYTHONPATH=src .venv/bin/python bench/probe_rate_limits.py --calls 200 --interval 0.5
```

Three unknowns were stacked in this probe and each was measured rather than assumed.
**(1) Does early access refuse at all?** At **2.01 calls/s for 200 calls (100 s)** there were
**0 errors** — no refusal, no `429`, no body to parse. That bounds the claim to *this rate
and duration*: a limit above 2/s would not have been reached, and this is not evidence that
no limit exists. **(2) Does the SDK's `RetryPolicy` absorb a refusal into latency?** This is
the one that would make "0 errors" mean nothing, so the probe reports latency by quarter of
the run: p50 **199 → 185 → 197 → 203 ms** and quarter maxima **844 → 763 → 698 → 397 ms**,
i.e. **+2% drift** with the tail *falling*. No hidden retries. **(3) Steady-rate latency
against the recorded burst figures:** p50 196 ms / p95 450 ms / max 844 ms against the
corpus's 199 / 484, so no rate penalty at 2/s. Spend **$0.0120** for 285,580 input tokens,
summed from the calls' own usage. Rows: `traces/rate-probe-<ts>.jsonl`.

Because nothing refused, **the corpus carries no throttled row** — and it is not
synthesised. `bench/record_faults.py --throttle` is the script that would capture one, and
a made-up `429` would let a reset-time parser pass a test against a body no provider ever
sent, which is the failure the `pace_run.sh` self-test rule exists to prevent.
`tests/test_rate_probe.py` runs the probe's own hand-computable self-test inside the suite,
so its summariser is checked without spending quota — and that self-test's first run caught
a wrong expectation in the *test*, not a wrong summariser.

**And a defect this probe caused, recorded rather than smoothed over.** The first version
captured refusals with `RecordingTransport(inner, faults.json, record_errors=True)`, on the
reading that `record_errors` means "journal errors". It does not: `RecordingTransport`
journals every *successful* call too, so the run wrote **200 ordinary rows into a committed
fault corpus**. The suite caught it three independent ways — a row carrying `fault=None`, a
fault fixture that no longer refused anything (`DID NOT RAISE`), and the parametrised budget
sweep jumping 313 → 519 cases. The rows were restored from `HEAD` rather than deleted by
hand, and the capture is now a `RefusalCapture` that journals on the way out of a *thrown*
call and has no path by which a success can become a fixture row. A guard whose name
describes an intent rather than its mechanism is how this happens; the fix is that the
mechanism cannot express the wrong intent.

**Live contract check**

```bash
TYPESAFE_API_KEY=... python -m decision_plane.spike --record --repeats 3 \
  --trace traces/m0-batching.jsonl
```

Confirms live request/response shapes still match the fixtures and refreshes them. Run
deliberately, never in CI.

**The thesis, end to end**

```bash
PYTHONPATH=src:bench .venv/bin/python bench/run.py \
  --providers qwen3.8-max --output bench/results/m4-qwen.jsonl
PYTHONPATH=src:bench .venv/bin/python bench/run.py \
  --providers glm-5.3 --output bench/results/m4-glm.jsonl
PYTHONPATH=src:bench .venv/bin/python bench/report.py \
  bench/results/m4-qwen.jsonl bench/results/m4-glm.jsonl \
  --output bench/results/m4-report.md
```

One table, both axes, net of the plane's own cost and latency:

| | plane off | plane on |
| --- | --- | --- |
| task success rate | | |
| wrong tool/skill rate | | |
| spurious tool load rate | | |
| success with irrelevant context | | |
| wrong tool with irrelevant context | | |
| unnecessary recovery on healthy tools¹ | | |
| run error rate | | |
| LLM calls / task | | |
| LLM input + output tokens | | |
| **net wall-clock p50 / p95** | | |
| **net $ / task** (incl. Jev) | | |
| Jev calls / task, Jev $ | — | |

¹ **A recovery is only *unnecessary* if the plane's own verdict on the call it fired on said
`satisfies` and that call succeeded** (`tool_call.ok`, joined to the `Recovery` row by
`(tool, action)`). Two earlier definitions were wrong in the same direction. Defining it over tasks
whose designated tool was not *rigged* to fail counted the plane reacting correctly to genuinely
failed calls — 25 of the 33 flagged recoveries across the four M4 artifacts. Conditioning on `ok`
alone still counted recoveries the plane was right to make: a wrong `read_file` returns `ok=true`,
the plane judged it `contradicts` and escalated, and that is the plane working (`task-026`).
Execution success is not semantic success, so the metric needs the semantic verdict. A recovery
whose verdict cannot be read raises rather than quietly lowering the rate.

The verdict's *attribution* is matched-pair, not aggregate: an upstream error is a row that cannot
show a quality outcome, so a provider/task pair either arm errored on is excluded from the
comparison, the exclusion is printed with the count, and the verdict is computed only over the
pairs both arms completed. (An earlier version compared aggregate error counts — it could not tell
which pair had failed, so an error on one arm "explained" a gap against the other arm, and equal
counts over disjoint tasks read as matched.) A metric that cannot tell the plane working from the
plane failing decides nothing, however reproducible it looks.

**Honesty rules for the report.** Latency and cost are reported *net* — the plane's ~100 ms
and its $ are charged against it, not hidden. A cost win alongside a success-rate drop is
reported as a loss. Both providers are shown separately; a result that only holds on one is
reported as provider-specific, not as the thesis.

**Definition of done for this phase:** the table above, filled in, on both providers, with
the fixtures to reproduce it — plus a README that states plainly which rows rest on
published TypeSafe results, which on our own measurements, and which use cases were cut.

---

## Part 5 — Resuming this work

Written for whoever picks this up next, including a future session with no memory of it.

### Environment as left on 2026-09-18

- This is a git repository; preserve unrelated user work and prefer its history.
- `.venv/` is the project venv (host Python is 3.14.6; the package targets ≥3.11).
  `hermes-env/` in the user's home is **theirs, not ours** — never install into it.
- `TYPESAFE_API_KEY` may live in `.env` (gitignored). `env.py` loads it and never overrides
  an explicit export. Never commit credentials.
- M4's provider boundary is plain OpenAI-compatible HTTP. The models of record are the two
  OpenCode Go models named above; no vendor SDK is required.

### Running things

```bash
.venv/bin/python -m pytest                              # at least 1735 tests, no key, no network needed
.venv/bin/python -m decision_plane.spike --record --repeats 3 --trace traces/m0-batching.jsonl
PYTHONPATH=src:bench .venv/bin/python bench/triage_eval.py --set dev     --replay
PYTHONPATH=src:bench .venv/bin/python bench/triage_eval.py --set holdout --replay
```

`bench/` is not a package; it needs `PYTHONPATH=src:bench`. `pytest` handles this itself
via `pythonpath` in `pyproject.toml`.

### Gotchas that will cost you an hour

- **Changing a question's wording invalidates every fixture.** Fixtures are keyed by a
  fingerprint of `(state, questions, model)`, so `ReplayTransport` will raise `KeyError`
  rather than silently serve a stale answer. That is deliberate. Re-record with `--record`.
- **`FakeTransport` returns hash-derived values.** It is for exercising mechanics, never
  for numbers. Anything it produces is labelled `SYNTHETIC` and the eval exits non-zero.
- **`bench/triage_eval.py --set dev` will not print a gate verdict**, by design: both the
  thresholds and the regex baseline were fitted on those 64 cases.
- **Do not tune against `triage_holdout.py`.** See the honesty rules in `README.md`.
- Total live spend for all of M0 plus its review was under $0.01. Cost is not a reason to
  avoid re-recording.

### Phase completion

M1 tracing, M2 host/providers, M3 recovery execution, M4's two-provider live benchmark,
M5's read-only Hermes adapter, incremental fixture journals, the 64-case development triage
corpus, the `h_clean_lint` fix and live M0 trace reruns are complete. Future work should be
driven by the provider-specific benchmark verdicts, not by extending the framework surface.

### What would falsify the thesis

Worth stating plainly so it can actually be tested rather than defended:

- If the M4 benchmark shows the plane's own latency and spend are not repaid by the LLM
  calls it avoids, the cost argument fails — report it.
- If task success drops while cost improves, that is a loss, not a trade.
- If a result holds on one provider and not the other, it is provider-specific and must be
  reported that way, not as the thesis.


### Remaining workflows: planning checkpoints (16 October 2026)

The engine now exposes `goals.staged`, `goals.resume` and `goals.checkpoint`, using revision-checked
private host state and the existing small-model outline/branch pipeline. A hosted adapter can use
that pipeline too; whole-plan generation remains available. Saved branches retain their IDs and are
not regenerated after restart; invalid stages remain retryable. Contract: `docs/RUNTIME_V2.md`.
Source evidence: `ops/probes/2026-10-16-planning-checkpoints-w21.md`. The GUI checkpoint store,
resume controls and packaged-app checkpoint proof remain W2.2; increment 3 is not complete yet.
