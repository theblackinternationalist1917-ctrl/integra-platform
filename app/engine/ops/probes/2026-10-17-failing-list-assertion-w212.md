# W2.12 — the failing-check assertion: does it guard *no list*, or only an empty one?

**Question.** W2.11's gate found that `bench/gui_source_grounding_screen.js`'s failing branch claimed
"no grounds list was rendered" while asserting only that `.gw-grounds li` was empty
(`assert((r.groundsRendered || []).length === 0, …)`, then line 177). The reviewer reproduced a pass
with a list that exists and holds nothing. Does that reading actually fail to guard the claim — and if
so, what reading does guard it, and does the app really render no list in the failing case?

**Answer.** The gap the reviewer found is real, and it is now closed with a reading of the element's
*existence*. Measured in the installed packaged app, three inputs give three distinct readings, and the
old assertion is green on two of them where the claim holds on only one:

| run | control | assertion under test | `.gw-grounds` present | `noticeRect` | `.gw-grounds li` | rc |
| --- | --- | --- | --- | --- | --- | --- |
| **A** | `failing-list` (empty list injected) | the new one | **true** | — (fails before) | — | **1** |
| **B** | `failing-list` (empty list injected) | the **old** one, restored from a copy | **true** | `{w:424,h:0,x:284,y:334}` | `[]` | **0** |
| **C** | `failing` (the genuine failing check) | the new one | **false** | `null` | `[]` | 0 |
| **D** | none (positive routes, installed engine) | the new one | **true** | `{w:424,h:32}` / `{w:494,h:32}` | 1 item | 0 |

- **B is the reviewer's reproduction, reproduced in the app rather than in a snippet** — the same run
  the gate read, with an empty list standing in the DOM, and the old assertion passes it (`rc=0`,
  `{"passed":true,…,"statuses":{"plain":"rejected"}}`). The injected list measures **424×0**: a real
  element with zero height, which is why `noticeRect` alone does not separate it from absence for a
  reader who only looks at the box's truthiness.
- **A is the falsification** — the new assertion on that same input: `rc=1`,
  `plain: no grounds list element was rendered at all (present=true, items=[])`, `true !== false` at
  `bench/gui_source_grounding_screen.js:201`. A gate that only printed its readings would have exited 0
  here; this one asserts the claim.
- **C is the claim holding** — the genuine failing check, new assertion, `rc=0`: `groundsPresent
  false`, `noticeRect null`, card **490×185**, card text *"The plan could not be read against its
  material: Unknown operation: goals.source_check, so the goals were not checked. This is not a
  pass."*, direct call rejected naming `goals.source_check`, material chip present so the check was
  **asked** rather than skipped, renderer error/warning lines **0**.
- **D is the counterpart population** — the positive routes with the installed engine (no
  `INTEGRA_ENGINE` override) still read W2.3h's own geometry exactly: plain card **490×212** / notice
  **424×32**; draft (3 provider calls) card **560×212** / notice **494×32**, both `unresolved` with
  `judge local-entailment` and `groundsPresent true` holding one item. So the three states a reader can
  meet — absent, present-and-empty, present-with-one — are each a measured reading, not an inference.

**What changed.** `bench/gui_source_grounding_screen.js`: a new `groundsPresent` reading
(`!!document.querySelector('.gw-grounds')`) taken beside `noticeRect`, asserted with
`assert.equal(r.groundsPresent, false, …)` in the failing branch ahead of the (kept) empty-list check;
a new `WF_CONTROL=failing-list` negative control that puts an empty `ul.gw-grounds` into the card over
CDP after the card renders, so the assertion is falsified by mutating the **input it reads** rather
than by editing the source; and the header comment names the control and this record. The
`failing-list` control is deliberately a *failing-route* variant: the grounds list only appears on the
unresolved card, so the empty-list state has to be manufactured on the route where no list is drawn.

**What this does not show.**
- **The injected list is synthetic.** A over CDP `document.createElement` is not the app's renderer
  producing an empty list; it is the input the assertion reads. The app is not claimed to have this
  defect — W2.11's retained run recorded `noticeRect: null`, which is absence.
- **No model chose anything.** The provider is a local fixture and the judge is the engine's bundled
  entailment model; the demo's blind link (a real model deciding to ask for the check) is unchanged
  from W2.3h and W2.11.
- **The screenshots were not visually inspected** (no vision provider available this tick); the
  rendered claim rests on the DOM text and the measured boxes.
- **The reviewer's own suite read UNVERIFIED** (1111 errors in 21.24 s from `tests/conftest.py:23` on
  `security create-keychain`) and it reported the packaged runs as UNVERIFIED because it cannot launch
  an app in its sandbox — so the three-run table above is this tick's reading, reproducible with the
  lines below, not a second vendor's confirmation of it.
- **The app's own source is untouched.** No renderer or main-process file changed, so nothing here
  measures the app's behaviour beyond the surfaces already driven; the app suite is not applicable.

**Re-run lines** (from `~/Documents/Experimental Harness`; the app is the W2.11 install at
`~/Applications/Integra.app`, engine overridden with the build that predates `goals.source_check`):

```sh
export INTEGRA_ENGINE="$PWD/dist/runtime-20261016-w23-final/integra-engine/integra-engine"
# A — the new assertion against an empty list that exists: expect rc=1, red on the absence assertion
WF_CONTROL=failing-list node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w212-A
# B — the old assertion against the same input (restore that one line first): expect rc=0
WF_CONTROL=failing-list node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w212-B
# C — the genuine failing path, new assertion: expect rc=0
WF_CONTROL=failing node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w212-C
# D — positive routes, installed engine (do not export INTEGRA_ENGINE): expect rc=0, W2.3h's geometry
node bench/gui_source_grounding_screen.js "$HOME/Applications/Integra.app" /tmp/wf-w212-D
```

Run B's restore is the mutation's counterfactual: `cp /tmp/wf-w212-orig.js …` is the *pre-tick* file,
so the mutation was made in place and the file restored from a copy taken before it — `cmp`
byte-identical, `node --check` rc=0 — never `git checkout --`.

**Gate.** `REVIEW_RESULT rc=0 scope=working tree head=Experimental Harness@8e736fa seconds=69
bound=420 timed_out=no dirty=no verdict=MINOR report=ops/reviews/review-20261017T063232Z.md
model=gpt-6.1-sol`, reviewed as **one tree, the harness**: this tick changed no other tree and the app's
only dirt is B5's three files. No blocking findings. Its two non-blocking findings are closed in this
same tick: the probe this script's comment pointed at (which did not exist when the diff was read) now
does, and the comment's geometry clause — wrong, since `box()` returns a rectangle for a present
zero-size element — is corrected, with both values in the state file's corrections log.
