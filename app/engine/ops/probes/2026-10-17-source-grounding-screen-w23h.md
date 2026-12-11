# W2.3h — the source-grounding notice, rendered on screen in the installed app, both routes

Tick `7495221d3dcf` (DeepSeek), 2026-10-17 03:01Z → ~03:2xZ. Queue row **W2.3h**, the half W2.3g split
off: *"drive the source-grounding report on screen in the installed app, both routes — a plan made
without staging, and one a draft produced."*

## The question

The engine answers `goals.source_check` (`cbd57c6`), the app asks it and renders the report
(`0de3b76`), and W2.3g built and **installed** an engine that answers it. Nothing so far has shown the
notice a person would read: the app's tests inject the report, and the engine's tests inject the judge.
Does the packaging, on the two routes the app really takes, render the goal the sources do not ground?

## Answer

**Yes, on both routes, in the installed `~/Applications/Integra.app` (`0.1.9`, engine md5
`66907a23…`).** The check ran with the engine's own bundled entailment model (`judge:
"local-entailment"`), and the "Plan saved" card carried the ungrounded goal's title and the model's own
reason, laid out at a real size.

## What was measured

Probe `bench/gui_source_grounding_screen.js` — drives the installed app over CDP, disposable
vault/profile, a local OpenAI-compatible **fixture provider** (no key, **spend=$0**), the engine's
bundled NLI model as the judge. Fixture vault note `July Crisis.md` says *"Russia mobilised its army in
support of Serbia."*; one goal's detail is the W2.3b actor swap (*"Austria-Hungary mobilised its army to
support Serbia against Russia."*), the other three reuse the grounded sentence.

| route | what drives it | provider calls | report (measured) | rendered |
| --- | --- | --- | --- | --- |
| **plain** (no staging) | wizard → `goals.plan` → `completed()` | 1 (one whole plan) | `status: unresolved`, `judge: local-entailment`, `sources: 1`, `goals: 4`, `checked: 4`, `unsupported: ['Explain the Austro-Hungarian response']` | card box **490×212** at (251,172); notice list **424×32** naming the goal |
| **draft** ("Save progress between stages") | wizard → `goals.draft` → `completed()` | 3 (outline + 2 branches) | identical: `unresolved`, `local-entailment`, `unsupported: ['Explain the Austro-Hungarian response']` | card box **560×212** at (360,172); notice list **494×32** naming the goal |

The card's own text (both routes):

```
Plan saved
1 of 4 goals read were not grounded in the sources — a question to answer, not a rejection.
  Explain the Austro-Hungarian response — the sources do not support this: Austria-Hungary mobilised its army to support Serbia against Russia.
```

`[renderer:error|warning]` lines in either run's console: **0**. The grounded goal
(*"Explain Russia's mobilisation"*) is **not** in the `unsupported` list, and the milestone goal whose
detail reuses the grounded sentence is not either.

## Falsification — two negative controls, each red on its own assertion

The positive run is `rc=0`; a gate that cannot fail certifies nothing, so two controls were run against
the same binary and both must go red. `node --check` on the script is `rc=0`.

| control | mutation | reading | rc |
| --- | --- | --- | --- |
| `WF_CONTROL=nomaterial` | no source chip added | `material: []`, no card (`cardText: ""`), wizard closed | **1** |
| `WF_CONTROL=grounded` | material added, every goal's detail = the grounded sentence | `material: ["July Crisis×"]`, report **`no_unsupported_found`**, `unsupported: []`, no card | **1** |

The `grounded` control is the strong one: the material was present and the check **ran** (report status
is `no_unsupported_found`, not `unchecked`), and the notice was still absent — so the card appears
*because* the report names an ungrounded goal, not because the wizard always shows one. Both controls
fail at the same assertion, `plain: the "Plan saved" card rendered`, with `cardText: ""`.

## What this does not show

- **A model choosing the plan.** The provider is a scripted fixture: it is the *link the demo cannot
  cover*. The check's input is a plan a fixture wrote, so this says nothing about whether a live model
  would write goals that contradict its sources — that is W2.3b/W2.3d's territory, measured there with
  an injected judge. What is exercised here is the app→engine→local-model→renderer path end to end.
- **The `unchecked` branch.** The bundled model was `ready()` in the installed engine, so the notice
  rendered the `unresolved` form. The path where no model is available (the engine's own words, "this
  is not a pass") is covered in the app's unit tests, not here.
- **The `no_unsupported_found` / no-material paths as *renders*.** Both were exercised only as
  controls, in that they must and do produce no card; that is the claim, not a defect.
- **The branch-rewrite flash** (`goalsBranchAi` naming the count). Not driven here; that surface has
  its own unit test (`test/goalsGroundingSurface.test.mjs`).
- **A distributable artifact** (ad-hoc signature, blocker B3).

## Gates

This tick changed **no app or engine source file** — the diff is one new bench script plus the
write-back. The bench script is not reached by any suite (no test enumerates `bench/`), so the engine
suite was not re-run for a documentation change; the W2.3g pinned readings stand. The script parses
(`node --check`, rc=0) and runs (`rc=0`). The review gate **could not run** — Codex is usage-limited
until **03:56Z** (blocker B1) — so this tick is **UNGATED**, and the re-review of `cbd57c6..0334857`
still belongs to a tick that lands after 03:56Z.

## Re-run

```sh
cd ~/Documents/Experimental\ Harness
node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w23h-out
WF_CONTROL=nomaterial node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w23h-c1   # rc=1
WF_CONTROL=grounded    node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w23h-c2   # rc=1
```

Artifacts (`/tmp`, not committed): `result.json`, `plain.png`, `draft.png`, `plain.log`, `draft.log`.
The screenshots carry the rendered card; this tick had no vision provider available, so the rendered
claim rests on the DOM text **and the measured card boxes**, not on an inspected image — say so rather
than implying the pixels were read.
