# W2.3d (engine half) — source-grounded plan checking

Tick `7495221d3dcf`, 2026-10-17. Engine-only; the app half is queued as W2.3e. No model was called
live: the judge was injected, so this cost nothing (`spend=$0`).

## The question

W2.3b (2026-10-16) measured that a supplied history fixture — **Russia mobilised to support
Serbia** — was contradicted by *both* planning algorithms, which wrote "Serbia's mobilization" and
"Austria-Hungary's mobilization of Serbia", and that every structural check and every phrase/label
proxy passed them. Does a bounded, honest check exist that reads a plan's goals against its sources
and reports the ones the sources do not ground, without claiming to verify anything?

## The answer

Yes, with the local entailment model the verifier already ships (`nli.py`). New
`src/integra_runtime/grounding.py` reads each goal's `detail` against the source text and returns a
report whose status is one of `unchecked` / `unresolved` / `no_unsupported_found` — **never**
`verified`. A low entailment score is reported as a question ("the sources do not support this"),
not a rejection. Wired as the `goals.source_check` op (`server.py`, `goals.run`) and attached to
`goals.plan` / `goals.expand` / `goals.repair` replies as a `grounding` sibling, off by default
behind `check_sources` so generation only loads the model when a caller asks.

## What was measured

| reading | value |
| --- | --- |
| engine suite | `pytest -q` **rc=0**, **1095 collected / 3 skipped** |
| new tests | `tests/test_runtime_grounding.py` **12 passed**, keyless, injected judge |
| recorded actor-swap case | the goal naming Austria-Hungary is listed in `unsupported`; status `unresolved` |
| falsify — model branch disabled (`if False`) | **6 tests red**, restored byte-for-byte (md5 `0d8794e2c6fa351c2f705ec1db26d5c2`) |
| falsify — bound disabled (`if False`) | **1 test red** (`test_the_bound_is_reported_not_hidden`), restored |
| falsify — favourable note claims "verified" | **1 test red** (`test_the_check_never_claims_verification`), restored |
| review gate | `REVIEW_RESULT rc=1 … verdict=unknown` at 00:41:00Z — Codex usage-limited; **UNGATED** |

## What this does not show

- **No live model was exercised.** The judge is injected in every test; `grounding.default_judge()`
  (the real `nli.Entailment`) was resolved once and reported `ready()=True` on this machine, but its
  *quality* on plan goals is not measured here — only that the wiring, the bound and the vocabulary
  behave. The recorded actor-swap case is reproduced with a synthetic judge, not by running the
  model on the fixture.
- **Nothing the person sees has changed.** The app does not yet pass `check_sources` or call
  `goals.source_check`, so the GUI ignores the `grounding` key. Surfacing the report (a notice
  listing ungrounded goals) and its packaged proof are **W2.3e**.
- **The bound (16 goals) leaves large plans partly unchecked**, by design; the report says so in
  words rather than letting unexamined goals read as checked.
- The check decides only what `verifiers.verbatim` can (a misquote, a changed figure) before it
  calls the model, so it is not a pure entailment pass.

## Re-run

```bash
cd ~/Documents/Experimental\ Harness
.venv/bin/python -m pytest tests/test_runtime_grounding.py -q     # 12 tests, keyless
.venv/bin/python -m pytest -q                                     # full suite, rc gates the commit
```
