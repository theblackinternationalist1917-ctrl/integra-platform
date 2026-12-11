# W6.4 — one corpus artifact read by both suites (the W6.2 gate's first non-blocking finding)

**Question.** The W6.2 gate found that the "shared" fixture behind `vault.links` was **two hand
copies** — `FIXTURE` in the GUI's `test/vaultLinks.test.js` and `SHARED` in the harness's
`tests/test_runtime_links.py` — with the same expected readings in both, agreeing *by construction*
and nothing refusing the day they stop. Its minimal fix: load **one** corpus artifact from both
suites.

**Answer.** One artifact now drives both suites: `Integra GUI/test/fixtures/links-corpus.json`
(the seven notes both suites already used, byte-identical to the two literals it replaces — verified
`d == expected` in Python before anything was run). It lives in the **GUI** checkout because that
suite runs standalone and always loads it; the harness suite loads the same file from the same
checkout, skipping only where the *checkout* is absent — the convention `tests/test_runtime_nav.py`
already uses for the GUI's ripgrep binary.

| reading | app (`node --test test/vaultLinks.test.js`) | harness (`pytest -q tests/test_runtime_links.py`) |
| --- | --- | --- |
| corpus as committed | rc=0, **12 pass / 0 fail** | rc=0, **12 passed** |
| **one content edit** to the artifact (`Hub.md` loses `[[Same]]`; the key count stays **7**, so the loader count assertion cannot be the cause) | **rc=1**, 7 `not ok` (4, 5, 6, 8, 9, 10, 11) | **rc=1**, `FAILED …read_one_fixture_the_same`, `assert (1, 1) == (1, 2)` at `tests/test_runtime_links.py:322` |
| **one key removed** (`Self.md`, 7 → 6) — the loader's own reading | **rc=1**, `AssertionError … does not carry the seven-note corpus` | **rc=1**, `AssertionError … does not carry the 7-note corpus` |

Every mutated run was restored from a copy and the artifact re-hashed (`md5` before == after, and the
mutated hash differed), twice; the restored focused suites are green.

**The gate's one finding against this change, reproduced and closed.** Round 1 of the tick's gate read
`MINOR`, and its finding 1 was correct: the skip condition was on the **corpus file**, so a missing
artifact *skipped* the harness test instead of failing it — contradicting the loader comment two lines
above it. Fixed with the reviewer's own minimal wording ("skip only when the checkout is absent; let a
missing fixture fail"): `GUI_CHECKOUT` carries the `skipif`, and the test asserts
`GUI_CORPUS.is_file()` before reading. The reviewer's reproduction re-run against the fix: the corpus
moved aside (`mv`, not deleted) with the checkout present → **rc=1, `FAILED` (not skipped)**,
`AssertionError: …/links-corpus.json is missing though the GUI checkout is present`; restored
byte-for-byte, focused suite green. This landed **after** the round read the diff — recorded in the
state file's corrections log with both expressions.

**What this does not show.** (1) A fresh harness checkout with no GUI beside it **skips** this one
test, so the harness suite alone does not guard the corpus — the GUI suite always loads it, which is
why the artifact lives there; the skip is named in the test's own `reason`. (2) No live model is
involved: the corpus feeds the reference host's and the GUI index's own resolution code, nothing else.
(3) The two suites still assert their readings in their own words — only the *input* is shared, not
the assertions — so this closes drift in the corpus and not in what each suite claims about it.

**Re-run lines.**

```sh
cd ~/Documents/Integra\ GUI && node --test test/vaultLinks.test.js          # rc=0, 12 pass
cd ~/Documents/Experimental\ Harness && .venv/bin/python -m pytest -q tests/test_runtime_links.py
```

**Full gates on this change.** Engine `pytest -q` **rc=0, 57 files / 1123 collected** (unchanged: no
test added or removed, so the four `tests/test_docs.py` suite-size pins did not move) — run twice, once
before and once after the gate finding was closed. App `npm run check` rc=0 and `npm test` **rc=0, 926
passed / 0 failed** (unchanged count). No UI path changed, so `npm run smoke` does not apply. Gate:
`REVIEW_RESULT rc=0 … verdict=MINOR verdict report=ops/reviews/review-20261017T100718Z.md … 120 s` over
both trees. The reviewer's suite read **UNVERIFIED** (`security create-keychain`, the stated sandbox
limit) and its GUI full-suite run was interrupted — its `node --test test/vaultLinks.test.js
test/localModels.test.js` run read 19 passed / 0 failed. The diff it read carried **B5** (three
`localModels*` app files) and **B6** (`bench/web_readers.py`, `bench/results/web-readers-2026-10-15.json`),
which this tick did not write — its finding 2 is against `bench/web_readers.py` and belongs to B6's
session, not to this lane. `spend=$0`.
