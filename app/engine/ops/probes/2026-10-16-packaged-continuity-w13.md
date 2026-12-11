# W1.3 — continuity through the installed app and bundled engine

Interactive Codex session, 2026-10-16. Lease `codex-continuity-1792158689-26663`.
Run: `node bench/gui_continuity.js /Users/anonymous/Applications/Integra.app bench/results/packaged-continuity-20261016-w13`.
Final run completed 13:57:07Z, exit 0. Two earlier runs at 13:53/13:54Z used the weaker reference
oracle rejected by review; they are superseded. The committed artifact is the final stronger run.

Installed engine SHA256: `428413b5b8959c31c0a642d7e80969819ce17f29fe8afa52bf004a6c3387bb63`.
The GUI is the clean `c32de1f` build installed by W1.2. Disposable vault/profile under the temp folder;
no full-access mode, real vault or external provider. Sandbox proposals were accepted by the test.
40 local HTTP requests including the provider's stream-negotiation fallbacks; live inference spend=$0.

## Observed and asserted

1. A direct standing instruction is retained: `For the rest of this conversation: end new task lines with #later.`
2. Read and propose changing Anna's booking from 6 May to 9 May; click Accept change and verify exact file bytes.
3. Send 14 filler turns. Inspect state: one exact rule and one confirmed edit.
4. Identify the app's child engine (PID 28091 in this run), SIGKILL it and await the unavailable event.
5. Reopen the engine via the app's normal IPC. State is identical to the pre-kill inspection.
6. Ask to undo the earlier date change. The fixture refuses success unless the actual provider request
   contains the retained instruction and a confirmed `tasks.md` record with SHA256 hashes of the exact
   OLD/NEW content and correctly directed full-line diff, with the original user prompts
   absent from carried history. These assertions pass on all three model steps. Read the current note,
   propose restoring its original bytes, click Accept change, verify exact original bytes on disk.
7. Quit and restart the app, reopen the same chat using AI activity's `history.openChat` IPC.
   State is identical: one rule, two confirmed edits. A new model request again sees retained evidence
   while the original prompts are outside carried history.
8. Start a new chat: zero rules and zero edit references. Reopen the earlier chat.
9. Click Instructions; the textarea shows the exact retained rule. Edit it to `From now on: end new
   task lines with #next.`, click Save correction, inspect the single corrected rule.
10. Click Forget; inspect zero rules with the two confirmed edits retained. Restart the whole app
    again, reopen the original chat, and inspect the same forgotten state (no rule resurrection).

Artifacts: `bench/results/packaged-continuity-20261016-w13/result.json`, request-boundary observations,
app log and three screenshots. Screenshots provide UI context; the assertions use state, provider requests and actual disk contents,
not screenshot text.

## Source-test sensitivity

Copied `src/integra_runtime/continuity.py` aside, changed `context()` to return an empty string, and
ran `.venv/bin/python -m pytest tests/test_runtime_continuity.py -q`: exit 1, five tests fail (standing
instruction, exact edit reference, correction, note-data labeling, nonpersistent-host retention).
Restored from the copy and verified with `cmp`; all six tests then pass. The restored source also
matches the Python source installed into the packaging build environment byte-for-byte. This probe
advanced the source file's mtime while leaving its contents unchanged: a later timestamp-only build
freshness scan will therefore list it. The installed binary was not modified by this mutation.

## Limits

The installed app's persistence, context delivery, review acceptance, correction and forgetting paths
are exercised with a deterministic provider. The fixture does not measure a live model's judgment
or instruction following. The prior matched live P4 comparison is separate; F6's missing rerun noise
counters remain open. No packaged planning checkpoint or branch-operation sign-off is claimed.


## Review and oracle correction

Review `ops/reviews/review-20261016T135513Z.md` (85 s) found that the first reference assertion merely
searched for two dates. Reversed evidence and dates for another file passed it, so the earlier
sign-off was unsupported. Fixed before commit: parse the retained JSON, require `path: tasks.md`,
`status: applied`, no truncation, exact OLD/NEW SHA256 hashes, and the full correctly directed deleted
and added lines. `node bench/gui_continuity.js --selftest` accepts the correct record and rejects
an unrelated path, swapped hashes and contents, reversed diff alone, unconfirmed proposal and
unstructured date-only text. The installed-app test was then rerun end-to-end and passed (the committed
13:57:07Z result). No second review round, per lane rule 5.

Full engine suite: exit 0, 1058 collected / 3 skipped. No GUI source changed in this item.
