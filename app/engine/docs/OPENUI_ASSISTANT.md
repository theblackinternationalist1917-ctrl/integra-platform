# OpenUI assistant views

Integra's Electron GUI uses `@openuidev/lang-core` 1.0.1 directly, with a small
native DOM component catalog in the adjacent Integra GUI project's
`src/renderer/js/assistantUI.js`. It does not replace the existing chat or
require a Gateway account. Dependencies are pinned in the GUI's package lock
and are included through its existing import-map and packaging paths.

The GUI advertises `ui.openui` when opening an engine session. Only hosts with
that capability receive the optional rich-response instructions in
`src/integra_runtime/ui.py`. Other hosts continue to request ordinary answers.
Both the updated GUI and runtime must be included in the next packaged build;
existing bundled engine binaries do not gain the new prompt from source edits.

Answers can mix Markdown and fenced `openui` blocks. The supported components
are Stack, Card, Text, Metric, Table, BarChart, FlowDiagram, Columns, and FollowUp. Citations remain in
surrounding prose and the existing source list. Ordinary Markdown, tool actions,
and reviewed changes retain their existing paths. Incomplete rich blocks show
“Building view…” until closed; malformed/unsupported blocks show an expandable
source fallback. This integration does not implement the full OpenUI reactive
state, query, mutation, or action APIs.

Visuals live inline in the conversation. The model receives the current assistant
layout with every turn: a compact side panel or expanded main workspace. In the
expanded workspace it may choose diagrams, comparisons, charts, and side-by-side
explanations whenever they help. Columns adapts to the available width. FlowDiagram
draws directed node/edge relationships, lays them out horizontally with enough
space, and uses a vertical layout in a compact panel. Its textual connection list
remains available in either layout. Existing responses reflow without replacement
when switching layouts. The conversation can use a wider canvas for visual replies.
There is no per-response Expand view button or modal.

Follow-up controls and welcome suggestions fill the composer, allowing the person
to review and send a request. They never invoke model or host operations themselves.

Verification:

- GUI: `npm run check` and the assistant UI, citation, warning, and plan tests.
- Runtime: `pytest tests/test_runtime_ui.py tests/test_runtime_streaming.py tests/test_runtime.py`.
- Real Electron: `node bench/gui_openui.js` from the harness. Uses a disposable
  vault/profile and a synthetic answer to check rendering and interactions.
  Screenshots are under `bench/results/openui/`.

## Live DeepSeek verification (2026-10-17)

`bench/run_openui_deepseek.js` reads the existing DeepSeek credential using the
GUI's OS-backed store, then launches `bench/gui_openui_deepseek.js`. Run it with
the GUI's Electron binary from the harness root. The credential is passed in a
child environment and is never logged or saved. The GUI runs against the current
Python source runtime, with a disposable three-row enzyme note and profile,
`deepseek-flash`, and the rules verifier to isolate generation/rendering behavior.

The initial three live tasks passed after the citation correction below; the current
rerun also exercises an inline diagram in the expanded assistant:

1. DeepSeek generated a comparison with a three-row table, numerical bar chart,
   summary metrics and follow-up control. The response rendered in the side panel,
   wide assistant without a fallback. Data matched the fixture.
2. The generated follow-up control populated the composer; sending that request
   completed another real model turn.
3. A relationship-mapping request produces an inline FlowDiagram without asking
   for a specific component; switching the assistant layout reflows the same diagram.
4. A request for one short plain-text answer produces no rich view.

All turns streamed, completed without engine errors, retained clickable citations,
and showed no raw evidence IDs in the final answer. The fixture note was unchanged.
`bench/results/openui-deepseek/results.json` contains the exact prompts, answers,
provider accounting and DOM checks; accompanying PNGs show the actual generated UI.
This is a small integration test, not a broad model-quality evaluation.

The first live run exposed parenthesized evidence IDs when the rules verifier did
not otherwise prescribe citation syntax. OpenUI's hint now explicitly requires the
existing `[e...]` syntax whenever citing. The repeated live run confirmed numbered
citations and source links. The original citation run is retained in `first-run-citation-failure.json`.
`previous-modal-run.json` and `comparison-expanded.png` are historical evidence from
the earlier interpretation; the current implementation has no response modal.
Current layout screenshots are `diagram-wide.png` and `diagram-panel.png`.
