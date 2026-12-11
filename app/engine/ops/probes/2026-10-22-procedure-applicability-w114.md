# Increment 10, W11.4 — applicability enforced against a comparison's cases

**Question.** Increment 10 asks for "provenance/applicability" alongside matched, isolated comparisons.
W11.1 stored a candidate's `applicability` with its version; W11.3 made a shared-run comparison refused.
Neither made the store *read* the claim: `propose(applicability={"scope": "triage"})` was recorded, and then
`compare` would measure that candidate on any cases at all and record the result as evidence for a swap in
a scope nothing had been measured in. Was that hole real, and what closes it?

**Answer.** Real, and closed at `compare`. The measured pair, run at 2026-10-22 11:0–11:2Z on the fixed
source and on the same source with the guard's own line mutated:

| leg | mutation | reading |
| --- | --- | --- |
| A | `outside = [case["case"] for case in prepared if case["scope"] != scope]` → `outside = []` | rc=1, **3** failures: the two scope refusals and the wire refusal — and no other test |
| B | `_match` records `"scope": None` for every case | rc=1, **22** failures — nothing is ever in scope, so every in-scope comparison is refused: the guard's matching direction is load-bearing, not decorative |
| C | the propose-time `bad_applicability` check → `if False:` | rc=1, **1** failure: the scope-that-names-nothing test |
| — | restored from the pre-mutation copy | md5 `0d5c942c…` == backup, suite **rc=0**, 43 passed |

**What it enforces.** A candidate that claims `scope` can only be measured on cases that state the same
scope (compared after strip + casefold). A case stating another scope, or none, is refused `not_applicable`
with the case ids and the claim in the reply, and **nothing is recorded** — no evidence entry, no
`record["evidence"]` — so a swap has nothing to cite. A case that states no scope is deliberately *not*
read as in-scope: an absent field would pass exactly the comparisons that say least about what they ran.
A scope that is present but empty, non-string, or `applicability` that is not a record is refused at
`propose` (`bad_applicability`), because a claim that cannot be checked must not become a version.

**What it discloses.** `scope` is the one applicability key a case can be checked against. Every other key
(`when`, and whatever a host writes) is prose the store cannot enforce, so each piece of evidence now
carries `applicability`, `scope`, `enforced` and `unenforced` — a comparison against a candidate claiming
`{"scope": "triage", "when": "goal text present"}` reads `enforced: ["scope"]`, `unenforced: ["when"]`,
and an unscoped candidate reads `scope: null`, `enforced: []`. The record says how much of the claim it
applied instead of implying all of it.

**Tests.** 5 new: four in `tests/test_runtime_procedures.py` (out-of-scope refused and nothing recorded;
an unscoped case refused; the enforced/unenforced disclosure, including the open-ended candidate; the
propose-time refusals) and one in `tests/test_runtime_procedures_wire.py` (the refusal is a decision, not a
transport error, and the scope rides the recorded evidence). 18 existing fixtures in the two files were
given `"scope": "triage"` — the scope their candidate already claimed, so no assertion changed and no
test's own claim moved. Targeted: **rc=0, 43 passed**.

**Re-run.**
```bash
cd ~/Documents/Experimental\ Harness
bash /tmp/wf-1122-sweep.sh                                  # the three mutations and the restore
PYTHONPYCACHEPREFIX=/tmp/pyc .venv/bin/python -m pytest -q \
  tests/test_runtime_procedures.py tests/test_runtime_procedures_wire.py
```

**What this does not show.** No host calls the store, so nothing was rebuilt, packaged or installed and no
packaged behaviour is claimed. Which cases a procedure *should* be measured on is still the host's to
choose — this store can only refuse the ones outside a claim, not choose a population. `when` is stored and
named, not enforced: a candidate whose prose limit is violated is measured and adopted with `unenforced`
saying so. And the full suite is red on one pre-existing doc-pin reading, not on this change: committed
`HEAD` collects **1350** in 70 files, this slice's five tests take that to **1355**, and the working tree
reads **1409** because eight untracked test files another session owns contribute **54**. The four claims
are updated to **1409**, which is the working-tree population this gate has always been kept green against.
