# W5.2 — does a `list_operations` path lookup list every candidate, as its own description promised?

**Tick:** `7495221d3dcf` (Integra — Remaining Workflows Tick), 2026-10-17. **Spend:** $0 — no model was
called; the one review (Codex) rides the operator's ChatGPT window.

## The question

`src/integra_runtime/tools.py` described `list_operations` as answering a path with **every candidate**
("if more than one change matches, the answer says so and lists every candidate: ask which one rather
than picking"), while `engine.py`'s `tool_list_operations` read `limit=int(args.get('limit') or 20)` —
one default for every shape of call. W5.1's gate reproduced the consequence:

```
21 20 True          # 21 changes on one path: total 21, 20 rows returned, ambiguous True
```

The 21st candidate — possibly the one the person meant — was not in the answer, and the note asked
"ask which one is meant" over a list that was already incomplete.

## The answer, before and after

The population a path lookup can return is bounded by the history itself (`continuity.KEEP_EDITS = 100`
rows), so "every candidate" is bounded and cheap; the cap was never protecting anything for this shape of
call. The fix makes the description true rather than softening it:

- `operation_rows(edits, path=None, limit=None)` — `limit` is now the caller's own decision; without it
  every matching row comes back (`return (rows[:limit] if limit is not None else rows), len(rows)`).
- `tool_list_operations` applies `OPERATIONS_SHOWN = 20` **only** to a whole-history listing; a lookup by
  note path is uncapped unless the caller passes `limit`, which is always honoured.
- Wherever rows are withheld the note says so, and for a path it adds that the candidate list is
  incomplete — so a capped answer can never read as a complete one.

| call (21 confirmed changes on `tasks.md`) | total | rows | withheld? | note |
| --- | --- | --- | --- | --- |
| `{path: tasks.md}` before the change | 21 | 20 | yes, silently | "21 confirmed changes touch that path; ask which one is meant." |
| `{path: tasks.md}` after the change | 21 | 21 | no | the ambiguity sentence, nothing withheld |
| `{path: tasks.md, limit: 5}` | 21 | 5 | yes, stated | "Only 5 of 21 matching changes are shown: … The candidates listed are not all of them, so ask for the rest before picking." |
| `{}` (whole history) | 21 | 20 | yes, stated | "Only 20 of 21 matching changes are shown: ask again with a higher limit to see the rest." |

## Falsification (each red on its own assertion, file restored from a copy)

| mutation | reading |
| --- | --- |
| the cap applied to a path lookup too (`if limit is None: limit=OPERATIONS_SHOWN`) — the reviewer's own defect | `rc=1`, `assert (21, 20) == (21, 21)` |
| the incompleteness sentence deleted from the capped path branch | `rc=1`, `assert 'not all of them' in capped['note']` |

`src/integra_runtime/engine.py` was copied to `/tmp/engine.py.orig` **before** the first mutation and
restored from that copy (`cmp` byte-identical), never with `git checkout --`, because the file carried the
whole change. Restored md5 `391ed6fa1339255d5707903d453a8cef`.

## The gate's one non-blocking finding, fixed in place rather than queued

The review (`ops/reviews/review-20261017T055956Z.md`, rc=0, 50 s, `verdict: MINOR`, no blocking findings)
measured a claim this tick had *introduced* and got backwards: the new description said a whole-history
listing "shows the 20 most recent", and it returns the **oldest** 20 — its reproduction reads
`21 20 op0 op19`, the newest operation omitted. The wording is now "the 20 oldest", and the ordering it
claims is pinned by two assertions in the new regression (`capped['operations'][0]['id'] == 'op0'` and the
same for the whole-history listing). Registered rather than smoothed: the committed text differs by one
word from the text the gate read.

## What this does not show

- **No model called the tool.** The change is to the answer's shape and to the sentence describing it; a
  live turn choosing to look up an earlier operation is not exercised here (spend=$0).
- **The description's prose is not asserted by a test** — what the regression pins is the *behaviour*
  (population, cap, ordering, and that withheld rows are stated), not the wording. A future edit could
  still make the sentence drift from the code; the gate is what caught this one.
- **The cap is not removed everywhere:** a whole-history listing still shows the oldest 20 rows. That is
  deliberate — it is the model asking for everything at once — and W5.2's finding did not ask to change
  it.

Re-run: `.venv/bin/python -m pytest -q tests/test_runtime_continuity.py` (all 17 pass, rc=0);
the single regression alone: `.venv/bin/python -m pytest -q tests/test_runtime_continuity.py::test_a_path_lookup_lists_every_retained_candidate_not_a_capped_page`.
