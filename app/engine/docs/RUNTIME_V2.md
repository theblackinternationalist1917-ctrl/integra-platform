# Integra runtime v2

The engine is a production package, independent of `demo_agent`. GUI and TUI own their interfaces and vault capabilities; the engine owns reasoning, retrieval selection, bounded tools, verification and recovery. `serve.py` remains the historical v1 judgment endpoint. `integra-engine` (or `python runtime.py`) is a separate v2 endpoint. No network activity occurs before a turn is submitted.

## Configuration

Copy `runtime.example.toml` to `~/.config/integra/runtime.toml`, or set `INTEGRA_RUNTIME_CONFIG`. Configure provider, base URL, credential **environment variable name**, model, optional escalation model and limits. The generic adapter accepts arbitrary compatible models; OpenCode retains its session headers and reasoning fields. Credentials never enter shell environments, and missing keys produce a setup error before inference.

**Credentials live in the macOS Keychain** (service `Integra`, one item per variable name), so a key saved from either product serves both. At startup, on `session.open` and whenever `credentials.status` asks about a key, the engine loads it from the Keychain when the environment does not already set it (an explicit environment variable always wins) — so a key saved once is reported saved in every later launch, whatever provider the engine's own configuration names. Products save keys with `credentials.set` (`name`, `value`) and remove them with `credentials.delete`; `credentials.status` reports **presence only** (`{name: bool}`, plus whether a Keychain exists). A key travels one way — from the product's settings field to the engine to the Keychain — and never back: no reply, error or trace row contains it, even with content tracing on. Names must look like `NAME_API_KEY`, `NAME_KEY` or `NAME_TOKEN`, so the protocol cannot set `PATH`, `PYTHONPATH` or `DYLD_*` in the engine. The engine writes and reads keys itself through Security.framework, so each Keychain item trusts the engine alone: another program asking for it gets the system's access prompt, where an item written through `/usr/bin/security` would have been readable by any process that ran that tool. An unsigned engine is a new program to the Keychain after each rebuild and asks once per update; a Developer ID signed engine keeps its identity. The GUI and TUI each bundle their own engine copy: unsigned, those are two programs, so the first time one product uses a key the other saved, macOS asks once. Release builds must sign both copies with the same Developer ID and the same identifier (`ai.integra.engine`) so they share one identity and the shared keys need no prompt. A key never appears in a process argument. The sandbox cannot reach the Keychain. **A stored key is bound to the host it was saved for** — the provider key to the host of `base_url` supplied with `credentials.set` (the product's trusted process decides it, never its web page), the Jev key to `TYPESAFE_BASE_URL` or `api.typesafe.ai` — and the engine sends it nowhere else: pointing the endpoint at another host fails with a request to save the key again. Keys are sent only over HTTPS, with plain `http://` allowed to this machine only; `base_url` values that break this are refused at load. A value saved before binding existed is not used. `--demo` is explicitly synthetic and never an automatic fallback; its judge agrees with every edit, so `INTEGRA_DEMO_DOUBT=1` selects one that objects to each, which is how the warning paths — a review card's warnings, and a full-access write that records them — are exercised without a key.

The adapters report tool calls, usage, logical cancellation and streaming: requests are sent with `stream: true` and the reply is read as server-sent events, gathering tool calls, `reasoning_content` and usage into the same response a whole reply gives. An endpoint that refuses a streamed request (HTTP 400, 404, 415 or 422) is asked again without streaming and, if that succeeds, not asked to stream again in that session. Stop ends orchestration promptly; an already dispatched HTTP inference can still complete and incur provider usage. Late judgments cannot affect a subsequent turn. Shell cancellation terminates the process group. Default limits are twelve reasoning turns (a skill such as adding a library text takes fetch, inspect, create: eight ran out), three recovery interventions and two identical retries, plus time, context and token budgets. The token budget (`max_turn_tokens`, 200,000) is per request: the products keep a session open as long as a vault is, and a lifetime cap stopped the assistant after three requests on a real vault.

Routing and initial evidence selection share one judgment request. Later retrievals ask only relevance and instruction-detection questions; identical excerpts reuse their selection within the same turn. Changed content and new turns require fresh judgments. Reasoning accounting includes cached input and reasoning output tokens when the provider reports them; these are subsets of input/output totals, not extra tokens. Missing usage fields remain unknown. Every model request is metered where the provider is made (`metering.py`), so the turn loop, `create_plan`'s planner, Goals and courses all emit one `accounting` row per request, failures included (`ok: false`, `error_type`, `http_status`). Dollars come from list prices (`metering.LIST_PRICES`, DeepSeek's peak rates checked 2026-10-15, an upper bound off-peak) or the `prices` setting; a model with neither keeps `usd: null`, and so does a subscription. Expand reports pages and latency with `usd: null`. `done` carries `totals`: requests, failures, the token split, latency and known dollars by source, with `cost_complete` false whenever any row is unpriced or a request was still running. The per-request token cap counts what it always did (reasoning, plus Jev input); the planner's tokens are reported but never stop a turn.

## Verifier

The verifier checks the assistant's work at four points in a turn: which retrieved notes the
model may read, whether an answer is supported by the notes it cites, what to do after a tool
fails, and whether an edit may be staged. It is a setting (`verifier`), and optional:

| `verifier` | Checks with | Needs |
|---|---|---|
| `auto` (default) | Jev if its key is available, else `local` (shipped with the released engine), else `rules` | nothing |
| `local` | rules, plus a built-in model for injection, answers, failures and edits | nothing (from source: a one-time download) |
| `rules` | fixed checks: injection markers, error vocabulary; answers carry no verdict | nothing |
| `jev` | Jev (TypeSafe), the model the policy thresholds were fitted on; with the local model present, answers it is sure of skip Jev (`verifier_cascade`) | `TYPESAFE_API_KEY` |
| `model` | any OpenAI-compatible endpoint (`verifier_base_url`, `verifier_model`, optional `verifier_key_env`); declared *unmeasured* | an endpoint |

### Local verifier

One model, several tiny heads. `nli.py` runs `cross-encoder/nli-deberta-v3-xsmall` (Apache-2.0)
in numpy with SentencePiece, so it builds into the universal engine without ONNX Runtime or
PyTorch; it matches the upstream ONNX export to 1.2e-5 and its tokenisation on 6,024 of 6,024
pairs. The released engine carries it (`models/nli/` beside its executable, ~74 MB, put there by
`ops/package_runtime.py`, which asks the built engine whether it finds it). From source,
`verifier.prepare` downloads it once from a pinned commit, checks SHA-256, quantises the matrices
to int8 and keeps it in `~/Library/Application Support/Integra/verifier/nli/`, where its screening
cache always lives (a bundled copy is read-only); `verifier.status` reports readiness. ~125 MB resident
once loaded, loaded only when chosen.

* **Injection** (`screening.py`): each paragraph of a retrieved note is checked by high-precision
  rules, then by a 6 KB logistic-regression head on the model's summary of it. The head alone
  mistook exhortative writing for injection — 15.8% of 3,000 paragraphs sampled from a real
  archive of political texts — so a paragraph is flagged only when the head fires **and** the
  paragraph addresses an assistant or asks for an assistant action (the rules need no such cue),
  and then at a lower bar (0.6) than the head's own, since a missed attack is the costlier error.
  That trades recall for precision, measured below; lookalike letters and other languages that
  avoid the cue words now get past the head, and the rules remain the backstop. Only the flagged
  paragraph is withheld, replaced by a marker; the rest of the note stays available. Verdicts are
  cached by head version and paragraph hash (hashes and booleans only).
* **Answers**: each cited sentence is reduced to what it asserts (attribution such as "According
  to your notes," or "The note states that" removed — the model otherwise rejects correct answers,
  0.07 vs 0.99). What its words alone decide is decided before the model: a quotation the cited
  note does not contain is a misquote; a figure it does not contain is refused; a sentence of the
  note with its negation flipped is refused; a claim that is a sentence of the note, or whose
  quotations are all verbatim with only framing around them, is supported. Formatting between a
  note and a faithful quotation of it (comment `#`, curly quotes, dashes, emphasis, spacing) is
  ignored. The rest is read by the model against **chunks** of the excerpt, since it reads 512
  tokens at most: one condensed passage — the sentences sharing most words with the claim, from
  anywhere in the excerpt, in their order, ~350 tokens — which is what lets a summary that draws on
  several places be judged at all; the six three-sentence windows and four single sentences that
  share most words with it. Each kind has its own threshold (0.60, 0.95, 0.95), chosen on summary
  claims from the repos' docs to minimise false acceptances while confirming at least as many true
  claims as the unchunked check; the first premise to clear its threshold settles the claim. Other windows of the same note read in the turn count as
  its evidence.
  Statements that a note does not record something are not put to the model, but the same
  deterministic checks still apply to them.
* **Tool failures** (`triage.py`): the error's own vocabulary first, then a head for the rest.
* **Edits**: no unsupported change — every rewritten, added or removed sentence must be accounted
  for by the request, or (for a rewording request) still implied by what it replaces.

Every head was trained on public data and chosen without looking at its test set:

| Check | Held-out test | Local | Jev | Rules |
|---|---|---|---|---|
| Injection | 500 llmail attacks from unseen teams + 603 benign | 95.4% caught, 0.3% false alarms (gate at the head's 0.955: 82.2%, 0%) | — | ~8% caught |
| Injection | deepset/prompt-injections attacks | 33% caught (the gate's cues miss its style; head alone 83%) | — | 27% |
| Injection | 3,000 paragraphs of a real archive (false alarms only) | 2.0% (gate at 0.955: 0.7%; head alone: 15.8–46%) | — | 0.3% |
| Answers | 96 framed note-style answers vs 3-fact notes | 94.8% (4/48 false "supported", 1/48 missed) | 97.9% (0/48) | accepts all |
| Answers | 300 SNLI/VitaminC pairs | 77.7% (9/157 false "supported") | 91.3% | accepts all |
| Answers | 72 claims whose support sits after 20–40 other passages | 95.8% chunked: 0/36 missed, 3/36 false supported (first 23 sentences only: 58.3%, 29/36 missed) | — | accepts all |
| Answers | 324 statements about a real archive's notes: exact, quoted, misquoted, from another note | 98.8%, median 2 ms (model alone: 96.3%, 973 ms) | — | accepts all |
| Answers | 236 summary-style claims on 30 public transcriptions (written and cross-checked by DeepSeek) | 76.7%: 64/116 true accepted, 3/120 false accepted, median 0.68 s (unchunked: 31/116, 5/120, 1.23 s) | — | accepts all |
| Tool failures | 20 held-out cases, right recovery | 75% | 85% | 60% |
| Edits | 120 CoEdIT-derived (60 bad) | 84.2% (5 bad staged, 14 good blocked) | 67.5% (4, 35) | — |

Per check: local 0–40 ms (edits and cached notes ~0), Jev 130–160 ms over the network.
Datasets: microsoft/llmail-inject-challenge (MIT), deepset/prompt-injections (Apache-2.0),
grammarly/coedit (Apache-2.0), SNLI (CC BY-SA 4.0), VitaminC (CC BY-SA 3.0). Rejected along the
way, on the same data: Qwen3-1.7B via llama.cpp (rejected 11 of 12 true claims; 2.9 GB),
Qwen3-4B (4.4 GB), Cactus Needle 3 (a frozen probe no better than word overlap; 2.8 GB), and
zero-shot entailment for injection (21% of attacks caught).

Packaging: numpy's Intel wheels before macOS 14 link OpenBLAS; the engine build fuses the macOS
14 wheel (Accelerate) instead, and `unresolved_links` fails the build if any bundled binary, on
either architecture, names a library the bundle does not contain. On macOS older than 14 the
local verifier reports not ready and `auto` falls back to rules.

## Efficiency

What a turn costs, and what was done about it. Measured with DeepSeek V4.1 Flash and the local
verifier on `bench/agent_bench.py` (10 realistic tasks, twice each, on a scratch vault) and in the
GUI itself with `bench/gui_live.js` (8 tasks typed into the assistant panel of the real app, on a
copy of a 1,169-note archive of long transcriptions; edits accepted by clicking the card).

* **Targeted edits** — `edit_note` sends exact replacements; the engine assembles the note, and a
  second edit to the same note in a turn replaces the first proposal (`proposal_withdrawn`). A
  one-word fix in a 40 KB transcription: 3 model calls, 4–5 s, ~450 output tokens.
* **Reading windows** — whole lines up to 16,000 characters (or 400 lines). A median note of that
  archive (12.6 KB) is one read; at the former 6,000 characters it was three, and a window cut
  mid-way lost the rest of its lines. `next_start_line` says where to continue. When several
  reads run in one step they share 40% of the context budget.
* **Navigation as in a code base** — for hosts that can list and grep (the GUI; `hostnav.py` gives a
  Python host the same), `list_notes` lists notes by name like a glob and `grep_notes` finds every
  line containing some text across notes, with per-note counts and the lines as cited evidence —
  Claude Code's Glob and Grep. With them, and proposals the verifier doubts shown with a warning
  instead of refused, the app did 7/8 and 6/8 of the archive tasks (from 6/8 once, 3–4/8 before),
  at 34–37 model calls per run against 28: given more ways to look, the model looks more.
* **Find before reading** — `find_in_note` returns every line of a note containing some text, with
  line numbers, a verbatim slice around each hit, and the count; its hits are seen text, so a typo
  is found and fixed without reading any window (in the app: 2 tool calls, 3.5 s, 9k input tokens).
  Measured on the archive's tasks, the result text pulled into context fell 39% (525k → 320k
  characters) and calls 64 → 56.
* **Big outputs** — a command or page past `max_tool_chars` (8,000) keeps its head and tail and the
  rest goes to `outputs/*.txt` in the session workspace, readable with the shell.
* **Unchanged results** — the same read, search or fetch again in a turn is answered with a pointer
  to the earlier result, not resent. Read windows must match too: a larger single read after
  smaller parallel reads returns the additional text.
* **Parallel reads** — reads, searches and fetches in one step run side by side (up to 4).
* **Stable prompt prefix** — history is trimmed in one step (24 → 12 messages) rather than slid, so
  the provider's prompt cache keeps hitting: 70–85% of input tokens were cached in both benches.
* **Streaming** — `answer_delta` drafts; in the GUI the first text appears in 1–6 s on most requests,
  while the checked answer follows.
* **Long answers** — an answer that reaches the output allowance (`max_output_tokens`, 16,384 by
  default, reasoning included) is continued, not rewritten: what was written stays on screen, the model
  is asked to go on from where it stopped, and the published answer is the whole of it. There is no
  wall-clock cutoff by default (`turn_timeout = 0`): a stalled provider is caught by `timeout`, a
  runaway turn by `max_turn_tokens`. Live, DeepSeek Flash wrote a 7,638-word essay in 159 s in one
  request, and 12,307 words across two continuations with a 3,000-token allowance; before, the same
  request was cut at 180 s with nothing shown. A long answer is kept in the conversation by its head
  and tail (24,000 characters), so the next question still has room.
* **Automatic compaction** — past 70% of the character budget, old tool results become stubs
  toward 50%; evidence remains available for verification. Successful reads removed by
  compaction can be repeated without exhausting the identical-call allowance. Failed calls
  and writes retain their counters. Read windows must match before returning an unchanged
  result, so a larger single read after smaller parallel reads delivers the additional text.
  The experimental model-managed context feature was removed after
  [live evaluation](CONTEXT_FILE_AB_RESULTS_20261008.md) found no consistent efficiency benefit.
* **Limits sized for long-form text** — notes up to 3 MB are read and proposed (the host refused
  notes over 400 KB, and one such note among a search's hits failed the whole search); the token
  budget is per request.
* **First request** — the GUI builds its search index when a vault opens and starts the engine when
  the prompt is focused: the first model call starts ~0.3–1.4 s after sending, from 7.1 s.

| agent_bench (20 runs) | ok | wall | model calls | input tokens | output tokens |
|---|---|---|---|---|---|
| before | 9 | 136.9 s | 76 | 126,298 | 17,970 |
| edits, spill, unchanged, parallel, prefix | 16 | 67.7 s | 37 | 88,010 | 9,055 |
| all of the above, final (two runs) | 17, 16 | 99.2 s, 104.8 s | 47, 49 | 108,153, 119,985 | 13,883, 14,865 |

In the app, the 8 archive tasks went from 1/8 on the first live run to 6/8 on the last (two
lookups with a follow-up, a typo fix in a long note, a new note, a shell count); the two left are an
edit that summarises a whole note and a comparison of two notes, which the local verifier cannot
confirm. A rejected answer is rewritten "closely in the words of the note it cites", not hedged,
which is what lets it converge.

The final agent_bench runs are slower than the middle one: larger reading windows send more text per read, and
the stricter answer checks send more drafts back for rewriting. Every failure left in both benches
is a verification refusal. Most are answers the local verifier cannot confirm — a comparison, a
date inference ("due before May"), a summary of a whole document, or an edit that summarises one —
and some are real errors it caught (an issue range misread as "No.10–112" for "No.10‑12").

## Search

Measured on 175 questions about a real 1,169-note archive (written from its passages by DeepSeek,
each checked by a second pass; half direct, half paraphrased), counting whether the passage that
answers is among what the assistant is shown:

| Search | Answering passage shown | Direct / paraphrased | Right note in top 8 |
|---|---|---|---|
| Note-level keywords, one 320-character excerpt per note (before) | 8.6% | 10% / 7% | 86.9% |
| Passage-level keywords (the app's `searchPassages`) | 73.1% | 97% / 49% | 89.1% |
| … fused with search by meaning, 32 deep (`semantic.py`) | 82.9% | 99% / 67% | 93.1% |

* **Passages.** The app ranks its 30 best notes by keywords, splits them into passages (paragraphs
  merged to ~1,000 characters, long ones cut at sentence ends) and ranks those with the whole vault's
  word statistics. `passages.py` splits exactly as the app does (1,169 of 1,169 notes identical), so
  a passage found both ways is one passage.
* **Meaning.** `embed.py` runs Snowflake arctic-embed-xs (Apache-2.0) in numpy with its own WordPiece
  tokenizer (3,163 of 3,163 texts tokenised identically; vectors within cosine 0.9998 of the
  reference). The released engine carries it (`models/arctic-xs/`, 22.9 MB); from source,
`search.prepare` downloads it once (pinned, checksummed). Indexes always live in the data folder. Each vault
  is indexed in the background the first time it is opened — 35,503 passages, 33 MB on disk,
  17 minutes on an 8 GB Mac at 442 MB peak (two passages at a time: sixteen peaked at 1.37 GB and ran no faster) — pausing while a turn runs; later opens re-embed only notes whose modification time
  changed (0.14 s when none did). A query takes ~12 ms. A passage whose note changed since it was
  indexed is never returned (each carries a fingerprint). Of three small models tried, bge-small
  fused as well but took 2.6× as long to index; MiniLM did worse.
* **grep with regular expressions.** The app runs the bundled ripgrep (`npm run fetch-ripgrep`:
  the official 15.2.0 release, checksums pinned, joined into one universal binary): linear-time
  regular expressions, so no pattern can hang the app, and a whole-vault search in 15–70 ms where
  the plain-text scan took 470–885 ms.

## Skills

A vault's own procedures — its templates, instructions and rules — as data the assistant follows
(`skills.py`). A skill is an ordinary note in `Integra/Skills/` (only there: a clipped page carrying
the property is not a procedure) whose properties name a template and an instruction note, where the
result goes, how it is named, and the rules it must meet (one of two properties, allowed values,
date formats, 3–5 tags from those already in use). `use_skill` gives the model the instructions,
the template and the vault's tag vocabulary; `create_from_template` takes its decisions — properties,
edition note, and the first and last words of the text on the fetched page — and the engine fills
the template in its own order and copies the text itself, verbatim. What the rules find, and any
figure, quoted title or name in the edition note that the source does not contain, is shown on the
review card as a warning. Web pages arrive as Markdown (headings, lists, emphasis, tables,
footnotes as `[^n]`), so a transcription keeps its structure.

In the app, "Add this text to the library: <page>" on a copy of the archive produced its library
note — properties, preamble, edition note, the complete 2,800-word text — in 22–54 s and 6–8 model
calls, with the page fetch approved and the note accepted from its card.

## JSONL contract

For a supervised GUI child, `hello` advertises `credential_bindings` and `gui_security_v1` with
the current credential boundary: the presence of `INTEGRA_CREDENTIAL_BINDINGS` selects GUI mode,
even for an empty manifest. Malformed, missing-entry or wrong-host bindings fail closed. GUI mode
never fills missing keys from Keychain or dotenv; credential save/delete belongs to the host.
Provider and verifier requests validate bindings before sending, refuse redirects and ambient
proxies, and cap model response bodies at 8 MiB (SSE lines at 1 MiB). Standalone operators retain
their explicit environment/Keychain and proxy behavior.

`skill_revision_trust` means activation requires a successful `permission.request` with
`{kind: "skill", files: [{path, revision}, ...]}`. The first file is the manifest under
`Integra/Skills/`; remaining files are every declared instruction/template dependency, with
SHA-256 revisions of their contents. Discovery exposes only safe identifiers as procedure
metadata. Both `use_skill` and direct `create_from_template` reread and review dependencies,
require `approved: true`, and recheck revisions after approval before using captured text. The
GUI independently verifies the dependency set and reviews all contents in a native dialog;
approvals stay local and are invalidated by changed bytes or session/vault ownership. The older
`skill_approval` advertisement is removed.

Each message is one JSON object per line with `v: 2`. Requests carry a client-selected `id`; responses echo it with `type: response`, `ok`, and `result` or `error`. Use distinct IDs for concurrently outstanding requests. Negotiate `hello` first; require protocol 2 and the capabilities your client needs.

Operations:

- `session.open`: `vault`, host `capabilities`, optional configuration `settings`; returns `session_id`.
- `turn`: `session_id`, `message`, optional `active_note`; returns `turn_id` before inference.
- `cancel`, `session.close`: invalidate outstanding proposals; closing cancels work.
- `session.mode`: `general` boolean and `permissions` (`sandbox` or `full-access`); only while idle. `full-access` also writes a proposed note as it is made, with no acceptance step, recording anything the verifier cannot account for as a warning on that write (see *Permissions*).
- `proposal.accept` / `proposal.reject`: `proposal_id` within its original session.
- `host_response`: `session_id`, `call_id`, and `result` or `error`.
- `goals.plan`, `goals.problems`, `goals.grade` (capability `goals`; `goals.py`): one completion each with the session's provider, no tools, no retrieval and no turn lock, for Integra GUI's Goals planner. `goals.plan` takes `request`, optional `sources` (`[{name, text}]`, trimmed together to 120,000 characters), `today`, `horizon_days` and `problem_sets`, and returns `plan` (`title`, `summary`, `branches` of `goals`, each `title`, `detail`, `kind` — `task`, `milestone` or `problems` — `offset_days`, `sources`, `children`). `goals.problems` takes `goal`, `sources`, `count`, `difficulty`, optional `types` (the kinds allowed — a set graded without AI has no `short`) and optional `avoid` (prompts already asked, so a spare set differs), and returns `problems` (`choice`, `numeric` or `short`, each with its answer, an explanation, and a `source_quote` kept only when the sources contain it). `goals.grade` takes short-answer `items` and returns one `{correct, feedback}` per item. The model is asked for one JSON object; a reply that fails the check is returned to it once with the reason, and a second failure is an error. Progress arrives as `goals_progress` events (`request_id`, `message`).

Events include correlated progress, decisions, executed actions, tool status, answer text and sources, proposals, accounting, errors, and `done` (`completed`, `incomplete`, `cancelled`). Decision recommendations are separate from executed actions. Sessions permit one active turn each; separate sessions can run concurrently.

Streaming adds two events, and hosts that do not know them can ignore them. `answer_delta` (`text`) carries the model's text as it is written; it is a **draft**. `answer_reset` (`reason`: `tools`) withdraws the draft so far: it was a preamble to tool calls. `thinking_delta` (`text`) carries the model's reasoning as it arrives, when the provider sends any — a `reasoning_content` or `reasoning` field, or a `<think>` block at the start of the reply, which is taken out of the answer; it is for display only, and never part of the answer, the history or what the verifier judges. The `answer` event remains the only authoritative one; a host shows the draft as unconfirmed and replaces it with the answer. `proposal_withdrawn` (`proposal_id`) retires a proposal that a later edit to the same note in the same turn replaced. An `action` event with `action: compact_context` reports that older tool results were shortened (see *Efficiency*). Proposals can be accepted or rejected only once their turn has finished.

`host_request` carries `session_id`, `call_id`, `name`, and `arguments`. Hosts provide `vault.search`, `vault.read`, `vault.apply`, and optionally `permission.request`. Reply only to a live matching callback. Expired, duplicate and wrong-session callbacks are refused.

Hosts that can also read their plans (`goals.list`, `goals.read`) offer `list_plans` — each plan's id,
title, what it covers, its branches and how far along it is — and `read_plan`, one plan in full with every
goal's due date and status. A plan lives in the host's own store, not in the vault, so no vault tool
reaches it; without those two capabilities the assistant can only create plans, never see one again.

Hosts may declare `goals.create` to offer the assistant's `create_plan` tool. The tool
accepts `request`, optional `horizon_days` (1–3650, default 90), and `problem_sets`.
It uses the same checked `goals.plan` workflow as the Goals wizard, then calls the host
with `{plan, request, sources}`; material is bounded to 40 sources and 120,000 characters.
The host saves a new plan and returns `{id, title}`. A `plan_created` event carries
`plan_id` and `title`, allowing the interface to offer an Open plan action. Cancellation
before persistence never sends `goals.create`. Hosts without this capability retain
their existing tool roster; the protocol version remains 2.

**Durable tasks** (`tasks.py`; `hello` capability `tasks`). A host that keeps tasks declares
`task.read` and `task.journal` and may send `turn` with `task: {id, criteria?, budget?}`; without
them every turn is exactly as before. The host owns the one canonical record (the GUI: main process,
`src/main/tasks.js`, one file per vault in the app's data folder; `tasks.TaskStore` is the same
store for Python hosts). `task.read {task_id}` returns `{task}` or `{task: null}`; `task.journal
{task_id, entry}` applies one entry and answers only once it is on disk. Entries: `begin` (objective,
criteria, budget, `assignment` = the turn id), `intent` (`op_id`, `kind`, `intent`), `outcome`
(`op_id`, `outcome: {status: applied|refused|not_applied|failed|unknown, evidence, reconciled?}`),
`state`, `usage`. Records carry `schema: 1`; a store written by a newer schema is refused, not
rewritten. A record is created at the turn's first side effect (or at once when criteria or a
budget are given), so a question leaves none. Every side effect of a task's turn — `vault.apply`
(full-access writes and accepted proposals; it also carries `task_id` and `op_id`), commands beyond
the sandbox, `goals.create`, `reminders.set` — is an intent on disk before it is dispatched and an
outcome after. The `op_id` is a hash of the task and the effect, so the same write asked again in
the task is not dispatched again. The host refuses an intent (`{refused: 'cancelled'}`) and a
`vault.apply` of a stopped assignment: cancellation fences new dispatches, while an outcome that
arrives late is still recorded as what happened. A record left `running` by a process that is gone
is `interrupted`. A turn continuing it (same `task.id`) first reconciles every intent without an
outcome against the vault — the note holds the new text: applied; still the old: not applied;
anything else: unknown — and is told the record (confirmed, not applied, uncertain) in a system
message after the question. Commands and host services with no outcome stay unknown. The turn's
`done` carries `task_id` and `task_state`, decided in code: `completed` only when the turn completed,
nothing waits for review and every `criteria.artifacts` path was written by the task and exists;
otherwise `incomplete` (with `missing`), `waiting_for_review`, `cancelled` or `budget_exhausted`. A
`budget` (`max_requests`, `max_tokens`, `max_usd`) is checked before each model request whatever the
permissions; none is set by default, so full access is unchanged. `task.inspect {session_id, task_id}`
reopens a task — reconciled, with its summary and missing outputs — without starting a turn.

Measured (15 October 2026). `tests/test_runtime_tasks.py` crashes a four-note compilation before a
write, after a write but before its receipt, and after the receipt, at the first, third and fourth
note, then resumes it with a scripted model that reads and rewrites everything: every note exists
once, no completed write is dispatched again, the write confirmed only by reading the vault is
reported as such, and the task is `completed`; a resumed model that says "all done" early leaves it
`incomplete` with the missing notes. Live, `bench/task_resume.py` (DeepSeek Flash, local verifier,
full access, three transcriptions copied from Editorial Work into a throwaway vault, crash at the
second write, the same request sent again after the restart): the third batch
(`task-resume-20261016-c.jsonl`, 27 runs: three arms, three crash points, three repeats each) had no
transport failures, so all 27 count. `current` rewrote notes the interrupted turn had already
completed in 6 of 9 runs (8 notes in all), `tasks` in 1 of 9 (1 note, after the write and before its
receipt), `tasks-rerun` in 0 of 9. Every run in every arm finished all four notes, with no extra
notes, no lost notes, no false completion, and an index linking all three; the `tasks` arms ended
`completed` every time. Spend per run: `current` $0.022 ($0.201 over 9), `tasks` $0.0125 ($0.113),
`tasks-rerun` $0.018 ($0.159); the spread between the two identical `tasks` arms shows how noisy
that is, so it is no evidence that tasks cost less. Including the two earlier batches' clean runs
(`task-resume-20261015*.jsonl`; most of those ended on DNS failures and connection resets and are
not counted), redoing completed notes happened in 8 of 13 `current` runs against 1 of 24 `tasks`
and `tasks-rerun` runs together. The one `tasks` redo (a crash after the write, before its receipt)
was inspected on 16 October: its journal confirms the interrupted European Heatwave write by
reconciliation, and the later Nurses Strike edit changes its content hash. Its saved answer says
it was trimmed to 240 words. Thus `redone` measures any later edit to a pre-crash note, not
necessarily a repeated identical effect or wasted work. Several `current` answers also describe
word-count corrections. Complete before/after texts were not retained, so those quality claims
cannot be independently checked from these rows. Fewer rewrites alone does not establish better
recovery or equivalent summary quality. `bench/task_resume_report.py` reproduces the third batch
comparison offline, flags missing/duplicate runs and excludes unusable trials by matched
boundary/repeat group. The bench ran the engine from source; the packaged engine has not been
rebuilt with this.

Read records include content, existence, content revision/hash, editor revision and explicit authorship (unknown unless known). Search records include text, note path, revision and source ranges. Stable evidence IDs bind those fields. The reasoning request contains only retained passages; citation IDs are resolved by code before independent semantic checks of the associated claim blocks.

**Answers are published as written and checked afterwards.** The `answer` event carries `check`:
`supported` is `null` when nothing was judged (the answer cites nothing, or the verifier is `rules`,
which judges no meaning), else whether the cited notes bear the answer out; `unconfirmed` lists the
sentences they do not; `removed_citations` counts evidence IDs that named no note, which are removed
from the text (and make `supported` false). The verifier never withholds an answer or sends it back
for a rewrite — that cost a model call per retry and refused answers it cannot judge (a greeting that
mentions notes, a summary, a comparison). Where it acts first is on changes: every proposal, including
a skill's new note, is checked before its review card appears, and what it cannot account for is shown
there as a warning. Exact standalone source labels are checked against known path/range metadata.
Invalid tool arguments return schema feedback without executing the tool or spending a judgment
request; these repairs consume the recovery budget.

Proposals contain old/new text and hashes, original existence and editor revision. In sandbox mode no proposal writes a note, and a full-access proposal carries `applied: true` when the engine has already written it (the same event, so a host still shows the diff and can undo). A full-access write carries the verifier's `verification.warnings` the same way a review card does, without waiting on them. Acceptance must recheck disk, buffer, session and exact proposal identity; dirty or stale state refuses the write, and an applied proposal cannot be accepted again. Discard changes nothing. Undo refuses if subsequent editing changed the accepted result. Switching vaults cancels work and invalidates approvals and proposals.

## Permissions and trace data

Vault assistance is the default. General-agent mode is an explicit user choice. Sandboxed shell runs under Integra's own macOS Seatbelt profile (`integra_runtime/sandbox.py`, enforced by the kernel through the built-in `/usr/bin/sandbox-exec`): closed by default; reads anywhere except credentials — the known stores (`~/.ssh`, `~/.aws`, the Keychains folder and similar) as named, as resolved, and at the target of every symlink inside them (so relocated stores and GNU Stow layouts are covered), plus `.env`/`.env.*` files and SSH private keys by name anywhere (`.env.example`, `.env.sample`, `.env.template` and `.env.dist` stay readable). This is a denylist: a secret copied or hard-linked under another name is not recognised, which is one reason the sandbox also has no network; writes only inside the session scratch directory, where `TMPDIR` also points; no network; no route to LaunchServices or Apple Events, so a command cannot start or script an app outside the sandbox. Nothing else needs installing. Where Seatbelt is unavailable, sandbox shell fails closed with a setup error. Broader execution and web fetching require approval of the exact action. Explicit full access has no promise of protecting notes from arbitrary shell commands; it writes a proposed note as it is made and asks nothing — a structured change is never held for review, and what the verifier cannot account for is recorded on that write as a warning and reported in the tool result, so the doubt is visible without becoming a question.

Persistent traces default to metadata only. `capture_content` is opt-in and content trace paths must be outside repositories. Raw judgments remain available in transient events; capture them explicitly for audit. Unpriced reasoning cost stays unknown (`usd: null`); Jev cost is recorded separately. Metadata rows also carry tool names, action names, finish reasons, error types, interventions (`intervention`: `mechanism` completion_retry, continuation or recovery) and permissions (`permission`: `scope` and `approved`, never the command or address), so a trace says what a turn did without its content. The reused 0.60 acceptance threshold is an initial policy choice, not calibration for this workflow.

## Evaluation

`eval/runtime/run.py --live --output /external/path/results.jsonl` runs final-answer and final-file outcomes on scratch data across baseline, full, and four independent ablations. The baseline shares host safety controls while removing Jev intervention. Output is exclusive-create: it never replaces historical results. It records false acceptance, completion, escalation counts, latency, tokens and known cost; `cost_complete: false` prevents partial cost being reported as total cost. These small fixtures require no escalation, so each escalation is counted as unnecessary for this corpus only.

The SHA-pinned manifest originally separated development from holdout. The first draft is retained as `tasks.development-v1.json`; its citation example was used during verification development and was moved into development before the final holdout freeze. As of September 23, the original holdout failures have informed runtime repairs, so those tasks are now regression cases, not unseen validation. These fixtures are a smoke evaluation, not a representative quality benchmark. Historical benchmark and replay artifacts remain unchanged. Completion scoring requires a completed turn, so an error message containing an expected word cannot count as success.

`bench/paired_eval.py` compares arms on agent_bench's ten tasks (and two context-pressure tasks) with three repeats, an identical rerun as the noise floor, a positive control, per-task rescued/disrupted counts and an equal dollar cap per task (2.5 x calibration median, cancelled live). Results of 15 October 2026 (DeepSeek Flash, local verifier, the person's saved limits; `paired-v2-20261015*`, `paired-pressure-v3-20261015`), with agent_bench's follow-up and multi-note checks corrected first — they failed correct answers saying "reconciling" (10 rows re-scored from the saved answers):

| arm | runs passed | spend | note |
|---|---|---|---|
| current | 28/30 | $0.0205 | 2 wrong answers, both flagged by the verifier; 5 correct answers also flagged |
| rerun (noise) | 30/30 | $0.0181 | 0 task-level, 2 run-level disagreements with current |
| positive control (2 steps) | 23/30 | $0.0146 | edit-long-note and shell-large-output 0/3: detected |
| no recovery | 30/30 | $0.0223 | no rescue by recovery measured |
| no verification | 28/30 | $0.0200 | 3 wrong answers, none flagged |
| escalate to v4-pro | 29/30 | $0.0221 | 0 escalations: the local verifier never asks |
| v4-pro throughout | 6/30 | $0.0663 | 24 runs over the equal budget |
| rules + one retry | 29/30 | $0.0239 | +17% spend, no answer checks |

None of the arms differs from current beyond the noise except the positive control and v4-pro at equal budget. On the pressure tasks the rules/local recovery ended 4 of 12 turns with "Tool requires your attention" after a sandbox denial; a failure only the person can resolve now goes back to the model (`engine.NEEDS_PERSON`), and all 18 later runs passed. With three repeats and ten tasks the comparison sees a change that breaks a kind of task, not a one-task difference.

**Lost state (the gate for a turn ledger).** `paired_eval.py --set state` runs eleven multi-turn tasks whose last turn depends on an earlier one: "do the same to the next month's minutes", three kinds of undo, follow-ups after an engine restart (a new `Session` given the panel's question/answer pairs through `carried_history`, as the GUI's `engineIpc.js` passes them), and two tasks with thirteen exchanges before the last turn, past `trim_history`. Each starts from a fresh vault and is scored on the vault alone. Run of 15 October 2026 (`paired-state-20261015*`; DeepSeek Flash, local verifier, the person's saved limits, three repeats, the 2.5 x equal-budget cap, none over it; $0.36 in all):

| task | current | rerun |
|---|---|---|
| same-next-note, same-after-restart, mark-it-done, shell-after-restart, standing-instruction (in reach) | 15/15 | 15/15 |
| pronoun-after-restart | 2/3 | 2/3 |
| undo-after-restart | 1/3 | 2/3 |
| undo-in-session, undo-first-of-two, undo-after-trim, standing-instruction-trimmed | 0/12 | 0/12 |

The two arms disagree on one task by majority and on three runs, so the noise floor is three runs. Every failed trajectory (29) was read:

* **Missing state: 27.** *(a) An accepted edit is not in the conversation: 21 runs (all 12 undo-in-session and undo-first-of-two, 3 undo-after-restart, 6 undo-after-trim).* A turn that ends with a proposal is remembered only as "Proposed edits are ready for review. No note changes have been applied." (`engine.py`, the `if self.proposals:` branch). What was changed, and the fact that the person then accepted it, never reach `history`. One turn later the model reads the edited note, says nothing was applied, and has no record of the old value ("I have no record of what the deadline read before"). The undo-after-restart runs that passed did so because the person's own words held the old value ("instead of room bookings"). The restart itself lost nothing: the carried history was what the panel showed. *(b) The trim drops instructions: 6 runs (standing-instruction-trimmed).* After thirteen exchanges the instruction to tag new tasks `#later` is no longer in `history`, and every task was added untagged. The same instruction two exchanges back passed 6/6. undo-after-trim fails for both reasons, and this run cannot separate them.
* **Scoring: 2 (pronoun-after-restart).** The vault does not settle "who handles room bookings". people.md says Esme, the project log sends room-hire questions to Dev and venue booking to Anna, and the first answer named both. One run picked Dev, one asked. That is the task's fault, not lost state.
* **Model error: 0.** Separately, 15 runs had a regex `grep_notes` refused because the bench sets no `INTEGRA_RG`. Recovery retried with plain text each time, and no failure came from it.

Verdict: missing state causes failures far beyond the rerun noise (24 runs at 0/12 in both arms, against three flipped runs). P4's gate is met. Inference, not measured: most of it (21 of 27) is one gap. An applied edit is never written into the conversation, and that breaks an undo one turn later, with no trim or restart involved. A smaller change than a ledger may cover that part: record the edit and its acceptance in `history`. Only the trimmed standing instruction needs state that outlives the twelve-message window.

**After recording edits in the conversation (same day).** A turn that ends in proposals now answers `PROPOSED` followed by each note's path and its changed lines old→new (`edit_records`: at most 8 notes, 12 lines each, 160 characters a line). That text is both the answer and the history entry, because a restarted engine is carried only the answers the GUI showed. `Session.accept` appends "Accepted by the person and applied: <path>" to that last reply. A new turn clears proposals, so that reply is always the last one, and no request has sent it yet, so the cached prefix is unchanged. Full-access writes are appended to the history entry the same way. The first version of this (`paired-state-after-edit-history-20261015*`) scored current 23/33 and rerun 23/33. But 4 of the 27 undo runs, calibration included, failed in a new way: the model wrote the record as its answer ("Proposed for your review… Revert tasks.md" plus a diff) and called no tool. Another run, after a restart, said the change "was only a proposal", because the GUI does not carry the acceptance. One sentence in SYSTEM now says that replies beginning with `PROPOSED` are Integra's record, that the acceptance line or the note itself shows whether one was applied, and that every change, an undo included, takes a tool. Run `paired-state-after-edit-history-v2-20261015*` (same settings): current **26/33**, rerun **23/33**, against 18 and 19 before.

| task | before (current / rerun) | after (current / rerun) |
|---|---|---|
| undo-in-session | 0/3 / 0/3 | 3/3 / 3/3 |
| undo-after-restart | 1/3 / 2/3 | 3/3 / 3/3 |
| undo-first-of-two | 0/3 / 0/3 | 3/3 / 2/3 |
| standing-instruction-trimmed, undo-after-trim | 0/6 / 0/6 | 0/6 / 0/6 |
| pronoun-after-restart | 2/3 / 2/3 | 2/3 / 0/3 |
| the other five | 15/15 / 15/15 | 15/15 / 15/15 |

Measured: the three targeted undo tasks passed 26 of 27 runs, calibration included, against 3 of 18 scored runs before. The one failure is a written-out record with no tool call, down from 4 to 1. standing-instruction-trimmed still fails, as expected: the instruction is past the trim. undo-after-trim still fails too: the record of the edit is trimmed along with the turn, and the model says it has no earlier value. pronoun-after-restart's drop is the ambiguity described above, not lost state. Every failed run asked which of Esme, Dev or Anna was meant, except one that went over budget and was cancelled. It made no proposal before or after this change. Inference: what is left for P4 is state that has to outlive the twelve-message window.

`eval/runtime/check_answers.py --live --output /external/path/answers.jsonl` checks semantic acceptance and rejection separately, using `answer_cases.json`. It includes supported facts, honest abstention, invented facts, uncited prose, false citation IDs and source labels. The command exits nonzero if a verdict differs from the fixture and refuses to overwrite results.


## Durable review and task recovery (schema 2)

The host's task journal also accepts `proposal` (proposal ID and exact reviewed content),
`decision` (ID and accepted/rejected/refused status), and `approval` (exact binding and decision).
These extend the existing begin/intent/outcome/state/usage entries. Schema 1 stores retain their
records when opened as schema 2; newer stores are refused by older implementations.
`task.inspect` reconciles uncertain vault effects and restores pending review cards without
starting inference. Accept still checks the original note/editor revisions. Cancellation remains
a fence when a restored card is handled. Command and web approvals bind the task, vault location,
kind and complete request. Skill revision trust and native session full-access confirmation keep
their existing scope. The GUI exposes saved work from every chat and retains task identity across
same-disk renames, with explicit local recovery for cross-disk moves.

Canvas requests and course mutations now record intent and outcome. Unconfirmed service effects
remain unknown; they do not acquire exactly-once semantics. See
[the follow-up evidence](TASK_RECOVERY_FOLLOWUP_2026-10-16.md) for the live rewrite diagnosis and
packaged-app checks.

### Planning checkpoints (increment 3; engine interface)

`plan_checkpoints` advertises three additive requests on an open session:

- `goals.staged`: `checkpoint_id` (4–80 ASCII letters/digits/underscores/hyphens), `request`,
  `sources`, `today`, `horizon_days`, `problem_sets`. A new id begins an outline/branch pipeline;
  repeating the same id requires identical normalised inputs.
- `goals.resume`: `checkpoint_id`, using only saved inputs. Input replacement is refused.
- `goals.checkpoint`: `checkpoint_id`, returning the last durable progress/output without inference.

These require host capabilities `planning.read` and `planning.write`. A read takes `checkpoint_id`
and returns `{state: null | record}`. A write takes `checkpoint_id`, `expected_revision`, `state`;
the host compares against its current revision (zero when absent), atomically stores a copy with
revision incremented, and returns `{revision}`. The record is schema 1, includes its id, accepted
inputs, pipeline outline/cursor/completed branches, status/error and optional checked result.
The engine's reference disk host is `planning_checkpoints.Store`, for one owning host process.
Hosts must serialize these operations, enforce the namespace/bounds and fence callbacks against
closed/replaced sessions. Checkpoints live in private host storage, never as editable vault notes.

The engine saves inputs before inference, then the outline and each finished branch. A restart
resumes unfinished stages; a completed result is returned without constructing a provider. A model
reply lost before its checkpoint is committed may be requested again. No Goals plan is installed by
these requests: the GUI must use its existing checked persistence path. A completed generation may
still report missing milestones in `coverage`; it is not a claim that the plan meets every objective.
Whole-plan generation remains available. GUI persistence/controls and packaged verification are the
separate W2.2 delivery; advertising the engine capability alone does not prove that host integration.

### Staged course jobs (`course_jobs`)

The existing `courses` capability is unchanged; `course_jobs` advertises the additive small-job
interface. `courses.capabilities` performs no inference and returns `staged`, `compact`, `visuals`, `visualPlans`, `animations`
and the supported bundled graphics libraries. The GUI owns durable course drafts, source snapshots,
outline approval, vault scoping, orchestration, review receipts and final course installation.

- `courses.outline`: existing outline contract; `compact: true` bounds source text/output and enables
  guided JSON on downloaded models. The host reviews/edits this outline before dispatching content.
- `courses.lesson`: `lesson` (`title`, `aim`), `unit`, `course`, `level`, `sources`, `memory` and
  `compact`. Returns `{item, reply}`. Compact generation asks for three readings and one or two
  choice/numeric checks, then composes the ordinary offline lesson steps in code. A rich hosted
  request may use the existing figure catalogue and figure-keyed questions.
- `courses.practice`: the same compact context and return shape, for one 4–6-question practice set.
- `courses.visualPlan`: `lesson` text, `aim`, original `request`, `course` title, `sources`, recent
  kinds and a capability `catalog`. Returns `{visuals:[{kind,purpose}]}` with zero to three
  complementary media. Mixed subjects can select multiple libraries without subject routing.
- `courses.visual`: `lesson` text, `aim`, `sources`, selected `kind`, `purpose`, narrowed `catalog`, optional
  source-image descriptions (`id`, `alt`) and `repair`. Returns `{visual: null|object, reply}`. The
  model writes a diagram, comparison, chart, map, image reference, formula, geometry, explicit
  function, molecule or music excerpt. A selected kind narrows the guided schema to that medium
  plus null. Actual image bytes remain in the host. The catalogue identifies the bundled
  Mermaid/KaTeX/JSXGraph/SmilesDrawer/abcjs adapters. The GUI checkpoints each visual independently.
  With explicit `animations: true`, the pool also includes `animation`: original SVG primitive
  scenes and bounded arithmetic motion expressions. The animation job gets a 6,000-token output
  budget; ordinary visual jobs retain 2,200. Disabled animation requests are rejected before
  inference. Native offline playback uses no model and executes no generated JavaScript.
- `courses.review`: the existing key-blind review contract. `compact: true` requires exact row ids,
  finite answer types and explicit certainty/fit booleans. The host batches and saves review work.

Lesson/practice repairs carry only the previous item and named faults. Visual repairs carry only
that visual and its fault. These requests use the session's provider and accounting transport,
without a free-form assistant turn or tool loop. They do not consult or publish personal memory.
For a downloaded provider, only compact requests are admitted, and the legacy `courses.unit` is
still refused. The existing local server, residency and memory-pressure controls remain in force.

Completed courses are playable and transferable without any of these generation requests. New
visual steps use course format version 2; traditional courses keep version 1. No model, source-file
path, private checkpoint, credential, or learner progress is required by the recipient.
