# Probe — increment 5's first slice: earlier-operation lookup and conflict-safe rollback (tick W5.1)

**Question.** A dead tick of this lane left `list_operations`/`revert_operation` uncommitted in the
harness tree, with a gate report (`ops/reviews/review-20261017T050047Z.md`) naming **two blocking
findings** against them. Were those findings fixed by the edits it made after that report, and does the
behaviour the plan row requires ("revision checks, earlier-operation lookup and conflict-safe rollback")
actually hold?

**Answer.** Both findings are fixed in the tree it left, each verified here against the reviewer's own
reproduction rather than asserted; the third boundary the reviewer asked for (a legacy record that cannot
say whether the note existed) is now pinned too. The slice works; the rest of increment 5 is untouched.

## What was measured

| reading | before (the dead tick's own two edits, undone by mutation) | as landed |
| --- | --- | --- |
| an undo of an edit to a pre-existing **empty** note | the note was **deleted** (`exists=False`, `original_restored=False`) — the reviewer's finding 1 | refused: `exists=True`, note content unchanged, error `This would empty an existing note; that is never proposed` |
| an undo whose history kept only **part** of the replaced text | restored a shorter note and reported it applied (`status applied`) — the reviewer's finding 2 | refused: `The text change … replaced was kept only in part …`, nothing written |
| a legacy record with no `exists` and no previous text | (not exercised by the reviewer) | refused: `… whether undoing it removes the note cannot be told` |

Reproduction (the reviewer's own command, extended to print the record's own `exists`/`truncated`):
`PYTHONPATH=src:tests .venv/bin/python /tmp/wf-repro.py` — writes to a temporary directory only.

## Falsifications (rule 9) — each mutation red on its own assertion

`/tmp/wf-w5-falsify.py`, one anchored mutation of `engine.py` at a time, each run against **its own**
test only, the file restored from a **copy** in a `finally`:

| mutation | test | result |
| --- | --- | --- |
| `if entry.get('exists') is False:` → `if not previous:` (creation inferred from empty previous text — the defect itself) | `test_undoing_an_edit_of_a_note_that_was_already_empty_does_not_remove_it` | **rc=1** — `AssertionError` on `(…/'blank.md').exists` |
| `if content_hash(previous)!=entry.get('old_hash'):` → `if False:` (kept text taken as the whole note) | `test_an_undo_refuses_when_the_history_kept_only_part_of_the_replaced_text` | **rc=1** — the undo came back `{'status': 'applied', 'written': True}` |
| `if entry.get('exists') is None and not previous:` → `if False:` (legacy record guessed at) | `test_a_record_that_cannot_say_whether_the_note_existed_is_refused` | **rc=1** — the refusal read `This would empty an existing note…` instead |

`cmp /tmp/wf-engine.py.orig src/integra_runtime/engine.py` → **byte-identical** after the sweep. Restored
from the copy, never `git checkout --`, because the file carries the whole uncommitted slice.

## Gates

- engine `pytest -q` **rc=0**, 41 s, 1110 collected (re-derived with `--collect-only`: 56 files / 1110);
  the four `tests/test_docs.py` pins moved 1107 → 1110 in the same change.
- gate (one round, the harness tree alone): `REVIEW_RESULT rc=0 … verdict=MINOR`, 53 s,
  `ops/reviews/review-20261017T054358Z.md` — **no blocking findings**; one non-blocking finding, queued
  verbatim as **W5.2** (a path lookup's default limit of 20 can omit a disambiguation candidate).
  The reviewer's own suite read **UNVERIFIED** (its sandbox dies at `security create-keychain`), and it
  invoked the **10** added tests directly, all passing.
- no app path was touched, so the app gates do not apply.

## What this does not show

- **No live model ran** (spend=$0): the tools were executed directly, so what a model *chooses* to call
  from a prompt is not exercised — the keyless link, as ever.
- **The empty-note undo refuses rather than restoring the empty note.** `propose()` carries an
  engine-wide invariant that an existing note is never proposed empty, so the one case where the note's
  previous text *was* empty cannot be undone through this path. That is a refusal with its reason and
  nothing is written, which is what the finding asked for; restoring the empty text is not implemented.
- **The rest of increment 5 is untouched:** coherent multi-note/Goals proposals, per-item acceptance and
  partial recovery, and supported-artifact-operation checks.
- The dead tick's tree was taken over **without knowing why it died** (no process, no write for 40
  minutes, lease stale at `age=2803s`); a 5-hour provider window is the likely cause and is not proven.
