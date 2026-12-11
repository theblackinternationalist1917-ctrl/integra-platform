# Review brief — whole codebase, before the harness work

Written 2026-09-18 for an external review (Astra). Read `ops/BUILD_STATE.md` first: it carries the
rules this repository is written to. The point of this brief is that **nothing here has to be taken
on trust** — every claim below names the artifact that decides it.

## What the system is

`src/decision_plane/` is a layer that asks a second model a batch of pointed questions at two
moments (turn start, after each tool result) and returns a decision plus one line of guidance.
`src/demo_agent/` is a host that runs 100 tasks with the plane on or off behind a single switch.
`bench/` measures it. `ops/` is the work record: findings, build log, rules, leases.

## What to attack, in order of value

1. **`src/decision_plane/policy.py`** — the decision function. It is the whole product: thresholds in
   one dict, diagnoses competing on margin, safety overrides keeping absolute bars. Ask whether any
   branch is unreachable, any threshold untested, and whether the comment above each rule is true of
   the code beneath it (F-014 was exactly that: a comment claiming diagnoses never meet an absolute
   bar, over a `signal_floor` that was one).
2. **`bench/report.py`** — the verdict. Two populations are printed; the verdict must rest on the
   matched pairs and on a difference larger than `SPREAD_POINTS` for that metric. Check the spread
   table against `ops/probes/2026-09-18-verdict-population.md`, and check F-031 (the efficiency
   branch cannot fire on flat-rate artifacts).
3. **The digest boundary** (`hooks.py`, `specs/post_tool.py`) — what a host must hand over. F-019 and
   F-020 live here: a fact added to the digest changes the request fingerprint and once silently
   invalidated the whole recorded fixture corpus (F-023).
4. **The claims, not the diffs.** `ops/CLAIMS_M1.md` and `ops/CLAIMS_M2M3.md` are the two briefs used
   for the earlier claim audits; the same technique applies to the whole tree now.

## How to run it

```
.venv/bin/python -m pytest -q            # suite; the count is pinned by tests/test_docs.py
sh ops/lease_test.sh && sh ops/build_lease_test.sh   # lease properties
PYTHONPATH=src .venv/bin/python bench/report.py bench/results/m4-r3.jsonl   # re-derive the verdict
```

## What is known to be open or unproven

- **F-031** (open): the verdict cannot express "same quality, fewer calls".
- **F-010 by design**: five build-log timing cells are unrepairable; a guard now refuses new ones.
- **Not built, deliberately**: transcript compaction, persistent memory, sandboxing, permissions.
  The plan refuses them for this phase; they are harness concerns, not layer concerns.
- **The measurement's honest state**: efficiency is a call-count saving; quality is a small cost,
  unresolved except for `qwen`'s task success (resolved at -2.5 to -2.7 points against a 2.3 spread).
  The clean third pass is the strongest evidence and is not a win.

## Discipline this repo expects of a reviewer

Cite only what exists (finding ids, SHAs — verify with `git cat-file -e`), distinguish a reproduced
failure from a predicted one, and prefer a falsification recipe ("delete this line; does a test
fail?") over an opinion. Rule 13 in `ops/BUILD_STATE.md` is the standard.
