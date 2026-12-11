# W6.6 — the app-boundary proof: a chat turn in the installed app that calls `note_links`

**Date:** 2026-10-17 · **Tick:** W6.6 · **Repos:** `~/Documents/Experimental Harness` (the drive, the
preserved probe and the record). The GUI repo is **untouched** — its only dirt is B5, another session's.
**Item:** queue row **W6.6** — increment 6's first slice, the app-boundary proof the W6.3 gate required
(`ops/reviews/review-20261017T090520Z.md`, verdict NEEDS_WORK, blocking finding 1). **spend=$0** — no
live model call; the provider is a local fixture, and the only shared instrument used is the review gate.

## The question

W6.3 drove the **installed engine** as a host from a script (`/tmp/wf-w63-probe.py`) and proved the
binary offers `note_links` and answers `vault.links`. That is not the app boundary: the host in that
drive answered the op itself, so the **GUI's own `VaultHost`**, the renderer and what a person reads in
`#chat` stayed unmeasured. The reviewer said so and marked the row PART DONE. This tick drives the
composer of `~/Applications/Integra.app`.

## Answer

**The installed app answers it, and the citation a person reads is the tool's own evidence.** A turn
typed into the composer makes the app's `VaultHost` return the `Index.md:2` link row, the engine
publishes that row as cited evidence, and the answer bubble renders it as `1  Index.md:2–2` with one
citation mark — on the installed engine, and on no other.

## The drive

`bench/gui_note_links_screen.js <Integra.app> [outDir]` — CDP against the packaged bundle, disposable
vault and `--user-data-dir`, a throwaway keychain, and a **local OpenAI-compatible fixture** (±no key,
no spend) that refuses streaming. The fixture's first reply asks for `note_links` on `Index.md`; its
**second reply cites the evidence id the tool result just carried**, which is a hash (`e` + 16 hex) of
the path, revision, span and text the *host* returned — so an answer that cites it is proof the app's
own host answered `vault.links`, not that the fixture decided to render a citation. The vault fixture is
`Index.md` (`See [[Beta]].` on line 2) and `Beta.md`.

```sh
# re-run (keyless, free; ~20 s per run, one app launch each)
cd ~/Documents/Experimental\ Harness
node bench/gui_note_links_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w66-A
WF_ENGINE="<pre-W6.1 engine>" node bench/gui_note_links_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w66-C
WF_ENGINE="<pre-W6.1 engine>" WF_EXPECT=none node bench/gui_note_links_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w66-B
WF_EXPECT=none node bench/gui_note_links_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w66-D
```

`<pre-W6.1 engine>` = `~/Documents/Integra GUI/dist/workflows-20261017-w63/previous.noindex/Integra.app/Contents/Resources/engine/integra-engine`
(md5 `e94ef4ad5051fcea0efaa40156494818`). The installed engine is md5 `3e5a6c55e7976c885b68797793e4cef2`
(W6.3's build, W6.1's code).

| run | engine (md5) | `WF_EXPECT` | rc | answer bubble | cites | `.sources` | tool `note_links` | tool payload |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A** | installed `3e5a6c55…` | `links` | **0** | *"Index.md links to Beta.md"* | **1** | **`1  Index.md:2–2`** | finished, no error | `path: Index.md`, evidence row `Index.md:2` = `See [[Beta]].` |
| **B** | displaced `e94ef4ad…` | `none` | **0** | *"Index.md links to Beta.md."* | **0** | `[]` | finished, `Tool is unavailable in this session: note_links` | none |
| **C** | displaced `e94ef4ad…` | `links` | **1** | — | — | — | refused | **no tool payload at all** (the op never ran) |
| **D** | installed `3e5a6c55…` | `none` | **1** | carries the citation | 1 | `1  Index.md:2–2` | finished, no error | `Index.md:2` |

`[renderer:error\|warning]` lines: **0** in every run; engine `error` events: **0**; provider requests: **2**
(one tool call, one final text) in every run.

**C and D are the falsification pair, and the same assertion produces both:** A's claim — the rendered
citation is the `Index.md:2` line and the host returned it — goes **red** on the pre-W6.1 engine (C,
`no tool payload`), and the control's own expectation goes **red** on the engine that has the tool (D).
B is the control's own reading (the capability gate inside the pair): the same turn, same fixture, same
vault, and no citation because the engine never offered the tool.

## The preserved probe

The W6.3 wire drive lived in `/tmp` (the W6.3 gate's non-blocking finding: *"preserve the probe in the
repository"*). It is now `scripts/engine_links_probe.py`, re-run from its new home:

```sh
.venv/bin/python scripts/engine_links_probe.py "$HOME/Applications/Integra.app/Contents/Resources/engine/integra-engine" /tmp/wf-w63-vault --assert          # ASSERT PASS, rc=0
.venv/bin/python scripts/engine_links_probe.py "$HOME/Applications/Integra.app/Contents/Resources/engine/integra-engine" /tmp/wf-w63-vault --no-links --assert  # ASSERT PASS, rc=0 (capability gate)
.venv/bin/python scripts/engine_links_probe.py <pre-W6.1 engine> /tmp/wf-w63-vault --assert                                                                     # ASSERT FAIL, rc=1
```

## The gate, two rounds

| round | report | verdict | reading |
| --- | --- | --- | --- |
| 1 | `ops/reviews/review-20261017T093925Z.md` (73 s) | **NEEDS_WORK** | three blocking findings, **all in this tick's own two new files** — (1) the probe skipped its cleanup whenever `--assert` ran, so both a passing and a failing run left the engine unterminated; (2) the probe's positive assertion accepted an **empty** answer and a **refused** tool; (3) the GUI assertion matched `Index.md:` prefix-wide, so a citation to the wrong line passed |
| 2 | `ops/reviews/review-20261017T094402Z.md` (58 s) | **MINOR** | no blocking; one non-blocking — the span regex matched the *prefix* of `2–20` |

**All three blocking findings were reproduced first and are fixed, each falsified.** (1) cleanup now runs
in a `finally` that terminates and waits for the engine and shuts the server down; proved by running the
failing assertion — `probe rc=1`, `ASSERT FAIL`, **0** `integra-engine` processes left. (2) the positive
case now requires non-blank answer text, no refusal error, and the reference host's own `Index.md:2` row
(`[[Other]]`) in the tool payload; seven cases drive the real assertion block by AST — empty answer **red**,
positive-case refusal **red**, no row **red**, wrong line **red**, control without its expected refusal
**red**, control with it **green**, true positive **green**. (3) the GUI assertion now reads the tool
result out of the request the fixture received and requires `path == Index.md` and a row at line 2 whose
text carries `[[Beta]]`, plus a rendered `Index.md:2–2`; seven `vm` cases — wrong line, no sources, no
citation mark, tool error, no row, wrong note and a prefix span `2–20` **all red**, true positive **green**.

The round-2 non-blocking finding is fixed **in place** (the W5.2 precedent) — `2[–-]2(?!\d)` — and
falsified with `Index.md:2–20` and `Index.md:2–21` red, `Index.md:2–2` green. It landed **after** the
round-2 gate, so the diff that round read did not contain it; recorded rather than implied. No third
round: the lane's rule is one round, and the shape-change exception was already spent on round 2.

## What this does not show

- **A model choosing the call.** The provider is a local fixture that asks for `note_links` by
  construction; whether a real model would reach for links is unmeasured (the demo provider never asks
  for them). The link that a key would settle.
- **The other link surfaces.** Only the *outgoing* edge of one note on one line is driven; backlinks,
  ambiguity (`ambiguous`), an unreadable listed note and the truncation notice are W6.1's engine
  readings and W6.2's app readings, not re-driven in the UI here.
- **The full-screen/expanded panel and the AI-activity page.** The drive reads the side panel's `#chat`.
- **A distributable artifact.** Nothing was rebuilt, packaged or installed this tick; the app under the
  drive is W6.3's install, verified there.
- **The suites.** No file under `src/` or `tests/` changed in either repo, so neither suite was re-run —
  W6.2's readings stand (engine `rc=0`, 1123 collected; app `rc=0`, 926 passed / 0 failed). The gate's
  own engine run reads **UNVERIFIED** (`tests/conftest.py:23`, `security create-keychain` — the sandbox).
