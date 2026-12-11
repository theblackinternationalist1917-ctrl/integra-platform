# Probe — increment 3 entry points: a completion cannot write a dependency edge (W2.3a)

**Date:** 2026-10-16 · **Tick:** W2.3 (build lane `7495221d3dcf`) · **Spend:** $0 (no live
inference; every reading below is local and keyless)

## The question

Handoff §5 asks for *"explicit dependency semantics for agent assignments"* and names two planning
entry points to audit: the dedicated `goals.*` requests (the server picks the model) and the
inspected assistant tool `tool_create_plan` (which calls `goals.run` directly). §5 also says to
audit them *"without assuming those paths are already equivalent"*, and its acceptance criterion
requires detecting a dependency cycle. So: **can anything the product produces actually carry a
dependency edge, and do the two generation paths treat the field the same way?**

## What was measured

`planning.py` owns `depends_on`, checks it for existence and cycles (`validate`) and reports it
(`coverage.dependency_edges`, `ready`/`blocked`). Three producers feed it. Grep of both repos
(engine `src/`, app `src/` excluding `vendor/`) finds `depends_on` written in exactly one producer:
the app sends **`depends_on: []`** on every goal it hands the engine
(`…/Integra GUI/src/main/goals/branchPlanning.js:48`). No engine path *assigns* one.

The two *generation* paths then disagree about the same undeclared field:

| path | shaper | a completion that emits `depends_on` | reading |
| --- | --- | --- | --- |
| whole plan (`goals.plan`, both entry points) | `goals.check_plan` | field dropped | `check_plan kept depends_on -> None` |
| one branch (`goals.expand` / `goals.repair`) | `planning._check_goals` | **update refused** | `RAISED ValueError: goal 'vnx29oa6x2' depends on an unknown goal 'zzzz_not_an_id'` |

Neither prompt declares the field — `EXPAND` and `REPAIR` offer `title`, `detail`, `kind`,
`offset_days`, `sources`, `children` only — so a model emitting it is emitting an undeclared field
naming ids it cannot know: the host assigns ids *after* the reply is shaped. Every edge it emitted
was therefore unresolvable, and `validate` refused **the whole branch**. The person's
`Write this branch with AI…` failed on a field the feature never offered.

The branch path's shaper (`_shape_goal`) is the *same* helper the host's own `apply` ops use, where
`depends_on` naming host ids is legitimate — so the model path inherited host semantics it cannot
satisfy. `planning.py`'s own header states the rule that was broken: *"the host — never the
completion — assigns ids, dates, dependency edges and coverage."*

Reproduce (keyless, in-repo):

```bash
cd ~/Documents/Experimental\ Harness && PYTHONPATH=src .venv/bin/python - <<'PY'
import json
from integra_runtime import planning
from integra_runtime.providers import Response, StubProvider
PLAN={'title':'T','summary':'','branches':[{'title':'A','summary':'','goals':[
  {'title':'g1','detail':'','kind':'task','offset_days':1,'sources':[],'children':[]}]}]}
plan=planning.prepare(PLAN); bid=plan['branches'][0]['id']
reply={'goals':[{'title':'one','offset_days':2},
                {'title':'two','offset_days':3,'depends_on':['zzzz_not_an_id']}]}
prov=StubProvider(Response(text=json.dumps(reply)),Response(text=json.dumps(reply)))
try:
    planning.expand({'plan':plan,'node':bid,'request':'x','horizon_days':30}, prov, lambda t:None)
    print('OK')
except Exception as e: print('RAISED', type(e).__name__, e)
PY
```

### The fix, and its falsification

Three review rounds shaped this; each round's finding was reproduced here before anything was
changed, and every one was correct.

1. **The completion writes no dependency edge.** `planning._check_goals` strips `depends_on` from the
   reply's goals before shaping them, as `goals.check_plan` already did.
2. **The strip is recursive.** The first attempt guarded only top-level goals; a nested child's edge
   still reached `validate` (gate round 1 — `nested depends_on: ['nosuchgoal']` →
   `ValueError: … an unknown goal 'nosuchgoal'`). `_without_completion_edges` walks every depth.
3. **A retained goal keeps the host's own edges.** Dropping the field outright also dropped edges the
   *host* had already assigned to a goal the repair keeps, turning a blocked goal **READY**
   (gate round 2: `dependency retained: False ready: True`). `_restore_host_edges` puts them back from
   the trusted input branch, so the behaviour does not depend on the model echoing anything.
4. **The restore is scoped to the branch being rewritten.** Restoring from a whole-plan map handed a
   *fresh* goal the prerequisites of a same-id goal in **another** branch, because `apply` re-issues a
   collided id but keeps the copied edges (gate round 3: `id reassigned: True dependencies: ['anchor']
   ready: False`). `_host_edges` now reads only the target branch.

A self-inflicted defect of this tick's own, caught before the commit: the fix's first working version
called `_host_edges({'branches': [parent]})`, but `_host_edges` already wraps its argument as a plan —
so it double-wrapped, found no goals, returned `{}`, and **the restore silently never fired**. The
test caught it (`assert [] == ['2x4hf5ces0']`) and reading the helper against its call site named it;
shipping it would have been a green-looking gate over no behaviour.

- Test: `tests/test_runtime_planning.py::test_a_completion_cannot_write_a_dependency_edge_and_does_not_break_the_branch`
  — both operations, three nesting depths, the host-edge creation and retention case, and the
  foreign-id collision case.
- Falsified four ways, each red on its own assertion, each restored byte-for-byte from a copy:
  remove the strip → `ValueError: … depends on an unknown goal`; remove the recursive walk → the same;
  remove the restore → `assert [] == ['b0ob9zus12']`; restore from the whole plan instead of the branch
  → `assert ['jk3il5c9xp'] == []`. File md5 after restoration `b11f2fe79f0bd5ac70ec8dd0ca7d8a7e`.
- Gate: four rounds, `NEEDS_WORK` → `NEEDS_WORK` → `NEEDS_WORK` → **`READY`**
  (`ops/reviews/review-20261016T234302Z.md`, `…T234739Z.md`, `…T235156Z.md`, `…T235809Z.md`). The
  lane's rule is one round; rounds 2–4 were run because each round's blocking finding *changed the
  diff's shape*, which is that rule's own stated exception. The reviewer's suite reading is
  `UNVERIFIED` in all four (its sandbox dies at `tests/conftest.py:23` on `security create-keychain`);
  the unrestricted run here is green.

## The self-inflicted defect this tick found (F7)

The full engine suite was **red on HEAD before this tick touched anything**, and this is recorded
because the lane gates on a green suite and a red HEAD blocks both lanes.

- Reading: `tests/test_runtime_goals.py::test_the_server_answers_goals_ops_from_the_synthetic_provider`
  → `FAILED … StopIteration`, **three consecutive solo runs**, and identically with this tick's patch
  `git stash`ed, and identically in a `git worktree` at `8324aec^`.
- Cause: the demo `goals.plan` this test waits for **costs 7.6 s plain and 8.4 s with problem sets**
  on this box (measured, 17 progress rows), against a hard-coded **5 s** wall in the test's `ask()`
  helper. The pin sat *under* the program's own cost, so it reddened on an idle machine as well as a
  loaded one — the anti-pattern the skill names ("a maximum measures the machine's contention; a
  floor measures the program"). The 23:29Z `rc=0` this lane recorded for the suite was a faster
  window, not a different tree.
- Repair: the ceiling goes to 60 s and says why. **The class is NOT closed** — the same 5 s wall sits
  in `tests/test_runtime.py:428` and `tests/test_runtime_shutdown.py:48,63`, whose predicates were
  not checked here; they are queued, not claimed fixed.

## What this does not show

- **No live model was called.** The defect was reproduced with a `StubProvider` emitting the field
  deliberately, so this shows what the *engine* does with such a reply, not how often a real model
  volunteers `depends_on`. Frequency is unmeasured and needs a keyed run.
- **The staged-vs-whole-plan comparison §5 asks for is not in this record.** W2.3's remaining scope —
  auditing the two entry points' *intent* against each other, comparing staged and whole-plan
  generation on representative workloads, and assessing semantic coverage / assignment acceptance
  gaps — is queued as W2.3b. What is established here is one concrete, falsified defect in that
  surface.
- **No packaged-app run.** The changed code is engine-side and covered by the suite; the packaged
  sign-off for increment 3 is W2.2b's, which this does not replace or extend.
