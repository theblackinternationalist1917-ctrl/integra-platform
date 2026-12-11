# W6.7 — increment 6's coverage and source revision provenance (engine half)

Measured 2026-10-17 11:31Z–11:38Z (tick W6.8), on the tree left by the dead chained successor
that took `ops/.build.lock` at 10:34:23Z and died at 10:50:15Z at the iteration ceiling.

## Question

The dead tick changed `src/integra_runtime/grounding.py` and `goals.py` to bound the reading in
the model's own unit and to carry each source's `path` and `revision`. Its two gate rounds
(`review-20261017T103932Z.md`, `review-20261017T104521Z.md`, both `NEEDS_WORK`) named four
blocking findings. **Which of them does the current text still have, and is the change landable?**

## Answer

None of the four, on the real check path. Each was reproduced with the reviewer's own command
and reads fixed; the two guards were then falsified.

### The reviewers' reproductions, re-run against the current text

| finding | before (the gate's own reading) | after (this reading) |
| --- | --- | --- |
| R1-b1 character cap is not a window guarantee, `read_sources` with a piece counter | 846 pieces against a 413-piece window, `C survives: False` | **372 pieces**, all three sources kept, `C survives: True` |
| R1-b1 same, with **no** piece counter | 846 / 413, `truncated=False` for B and C | still 846 / 413, **and the note says so**: "how much of it the model could see was not measured, because no tokenizer was available" |
| R1-b2 rounding drops a nonempty source | `Short` supplied 1 / read 0 / truncated True, note called it "carried no text" | `Short` supplied 1 / **read 1** / truncated False, note names `Long` as the one read in part |
| R2-b1 long claim trims the excerpt the report says was read | 343 excerpt pieces, 254 retained, `C survives: False`, C reported `read: 171` | judge saw **372 excerpt pieces, 372 retained**, claim 96 pieces, `C survives: True`, `claims_cut 1`, note says the claim was read as its opening words |
| R2-nb1 empty-excerpt wording | "Every source given carried no text" over a nonempty source excluded by allocation | "1 source(s) were given, and none of their text reached the excerpt (0 carried no text and the rest were split out of it). This is not a pass." |
| R1-nb mixed revisions | only the all-or-nothing notice (silent for a mixed set) | "1 of 2 sources carried no revision, so their part of this reading is not tied to a version (B)" |
| R2-nb2 the regression was a tautology and missed the encoder boundary | `test_the_excerpt_is_shrunk_into_the_model_window_by_its_own_tokenizer` compared provenance reads with themselves | nothing compares a value with itself; the assertions read the instrument's own output (`sum(reads) + len(reads) - 1 == report['excerpt_chars']`), and the boundary is covered separately by `test_the_real_encoder_keeps_every_piece_of_the_excerpt`, which uses `nli.Entailment` and its `encode` |

Script: `/tmp/w67-repro.py` (kept out of the repo; it is a probe, not a product file). Re-run:

```bash
cd "$HOME/Documents/Experimental Harness"
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=src .venv/bin/python /tmp/w67-repro.py
```

### Falsification — two guards, each red on its own assertion

`/tmp/w67-falsify.sh`: back the **target** state up at mutation time (`/tmp/grounding.py.target`),
assert the anchor occurs exactly once, mutate, run the test file, restore from that copy, compare
`md5`. `grounding.py` md5 `f8f3fb01049c69370f22875f88b02bcd` before and after; restored file green.

| mutation | reading |
| --- | --- |
| the fit loop disabled (`if True or pieces is None or not excerpt`) | **rc=1**, 3 tests red — `assert 846 <= 413`, `assert ((846 + 96) + 3) <= 512`, `assert 413 == 846` |
| `bounded_claim`'s bound returned early (unbounded claims) | **rc=1**, 2 tests red — `assert 1199 <= 96` (`where 96 = grounding.CLAIM_PIECES`), `assert 254 == 372` |

## Readings taken

- Engine suite: `pytest -q --ignore=tests/test_runtime_ui.py` **rc=0**, 1134 collected / 57 files.
  The ignored file is another session's untracked in-flight work (4 tests, written 11:14:02Z).
- Review gate: **did not run** — `REVIEW_RESULT rc=1 scope=working tree head=Experimental
  Harness@fff3b44 seconds=3 bound=420 timed_out=no dirty=no verdict=unknown
  report=ops/reviews/review-20261017T113622Z.md`; the CLI's own body: "You've hit your usage
  limit … try again at 10:05 AM" = **14:05Z**. The landing is **UNGATED over the current text**.
- Commits: engine `ced0497` (the change, 8 files, 571 insertions / 33 deletions). The two earlier
  rounds' reports and this tick's `NO REPORT PRODUCED` stub are committed with it.

## What this does not show

- **No round has judged these final bytes.** Both rounds on disk were run against earlier text by a
  tick that then died; fixing a round's findings in place is the W5.2 precedent, but the rule that a
  fixed-after-a-round change belongs in the corrections log with both values applies, and it is
  recorded there. The next tick that can run the gate (after 14:05Z) owes the round.
- **The GUI half is untouched** — the host collecting a source's `path` and `revision`, and the
  notice in the installed app. Queued as `W6.9`.
- Nothing was rebuilt, packaged or installed, so no installed app carries this change.
- The `pieces`-less path is *named* as unmeasured rather than fixed: a caller that injects a judge
  without a piece counter still gets a character-bounded excerpt whose fit is not measured. That is
  reported in the note; it is not a guarantee, and this probe does not claim it is one.
