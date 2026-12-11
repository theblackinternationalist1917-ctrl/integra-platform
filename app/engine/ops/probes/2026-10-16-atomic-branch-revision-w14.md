# W1.4 — publish a branch revision without a read-to-save gap

Operator session (Codex), started 2026-10-16 13:36Z. Writer lease token
`codex-workflows-1792157789-18112`. No live model calls: spend=$0.

## Reproduction

Using the actual `GoalStore` in memory, start a branch expansion with a deferred engine reply.
Wrap its last `raw()` so that, after reading the old plan, it starts a normal page `save()` adding
`note: "page edit"`, then returns the old reference. Answer the engine with a renamed goal.
Before the fix, expansion fulfilled and the saved goal had the AI title with `note: ""`.
The reproduction used `/unused` with `write` stubbed; no real vault or profile was touched.

## Change

`GoalStore.revise(id, change)` loads the store, then synchronously reads the current plan, checks and
transforms a clone, cleans it, and publishes the private plan in the map before awaiting disk writing.
Branch planning runs its conflict check and branch merge inside that callback. This removes the
`raw()` → `save()` → `raw()` → `put()` → `load()` await chain at the commit boundary.
Shared plans still use the source's existing base-aware merge and permission checks.

## Verification

`node --test test/goalsBranch.test.js`: 14 passed, 0 failed. The new regression queues a genuine page
save from a microtask during the revision callback and checks that the saved plan retains both the
AI title and the page note, then opens a fresh store and compares the disk copy.

Falsification: replace `revise()` with `await raw(); return save(change(clone))` and run
`node --test --test-name-pattern='page save queued' test/goalsBranch.test.js`.
Exit 1, actual title `Boxes`, expected `AI boxes`. Restored from `/tmp/integra-w14-store.orig`.

`npm run check && npm test`: exit 0, 889 passed, 0 failed.
`npm run smoke`: exit 0, renderer loads and editor mounts.

## Limits

This is a deterministic scheduling regression against the real store, not packaged-app sign-off.
It does not claim remote shared-vault transactions are synchronous; those keep the existing source
merge contract. It does not add revision enforcement to ordinary whole-plan page saves.
The runtime bundle remains stale relative to `planning.py`; packaging must rebuild it first.

## Review and final correction

Review `ops/reviews/review-20261016T133813Z.md` (191 seconds) found that a page save already in flight
could still overwrite the new synchronous publication. The original regression missed that ordering.
This was fixed before committing: page saves, revisions, grader updates, sharing and deletion now
run through a common store mutation queue, distinct from its file-write queue. Rejection releases
the queue for subsequent operations. No nested public mutation call is made inside that queue.

The reviewer's ordering is regression test 14. Bypassing the mutation queue makes that test fail
(exit 1, actual `Boxes`, expected `AI boxes`); restored from `/tmp/integra-w14-store-final.orig`,
verified with `cmp`. All 14 targeted tests then pass. Final full GUI suite: 889 passed, 0 failed,
exit 0; check and smoke exit 0. Engine suite exit 0 (1058 collected, 3 skipped). No second review
round was run, per lane rule 5. The earlier read-then-save mutation was measured before the shared
queue was introduced; the final queue mutation guards the ordering raised by review.

GUI commit: `c32de1f`. Packaged-app checks remain outstanding. Other sessions' local-model changes,
web-reader bench files, and uncommitted lane operator records are preserved and not staged.
