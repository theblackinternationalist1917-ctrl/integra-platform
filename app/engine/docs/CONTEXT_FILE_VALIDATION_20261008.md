# File-backed context revision: validation status

> Historical experiment: removed from the runtime on 8 October 2026 after evaluation.
> Results are preserved; experimental settings and benchmark commands below describe the tested revision.

The source revision replaces the restricted summary-only surface with an arbitrary working
file, including completed read groups and their assistant reasoning. It adds sandboxed
`context_shell`, preserves original observations outside that shell's writable workspace,
and fixes the `kind` event-argument collision that could report a successful edit as a failure.
Invalid directory edits are retained and the last accepted file restored.

Both comparison arms now use a 70% pressure threshold and identical two-request grace.
This automatic baseline differs from the prior immediate-compaction policy. Model mode
receives a character-based reminder and context gauge; it does not reproduce exact token
scheduling or Suffix Cache Reuse from the CLM paper.

Validation on 8 October 2026:

- Full suite before the final invalid-directory recovery patch: **985 passed, 6 skipped**.
- Context suite after that patch: **15 passed**. This run used an explicitly unused test
  Keychain path; context tests use synthetic providers and do not require credentials.
- Broader runtime/context/streaming rerun: **86 passed, 1 failed**. The real-server protocol
  test timed out during session opening. macOS Keychain operations were hanging concurrently;
  that cause has not been independently confirmed. This is not a fully green final rerun.
- `git diff --check`: passed.
- Live activation: **not validated**. An initial trial was aborted after discovering the
  event-argument collision. Subsequent trials failed before launching Python because the
  normal GUI credential loader returned Keychain authorization errors and temporarily
  unavailable `safeStorage.decryptStringAsync`. No new efficiency results were produced.

The test harness now refuses to run the comparison unless a separate real-provider activation
trial proves that a context-shell edit changes a subsequent request, removes original filler,
retains the exact verification token, and preserves the original read in the archive.
Forced activation is excluded from A/B task scores. Use Integra's configured provider through
`bench/context_ab_gui.cjs`; credentials remain in the normal store and child environment.

The revised live gate and controlled comparison remain pending restored credential access.
The changes are source edits; the installed Integra application has not been rebuilt.
See [the design](CONTEXT_MANAGEMENT.md) and [historical results](CONTEXT_AB_RESULTS_20261008.md).

## Validation after credential access was restored

The complete suite now passes: **986 passed, 6 skipped** (992 collected).
The configured DeepSeek Flash provider passed live activation in 6.349 seconds:
one file edit saved 12,473 characters; a subsequent actual request retained the exact token
and omitted the original read group and filler. Original evidence remained archived, and
no activation errors were recorded.

The first revised comparison was stopped after the launcher omitted `INTEGRA_RG`, causing
regular-expression search errors in both arms. That partial run is explicitly excluded.
The launcher now passes the installed application's bundled ripgrep; the corrected comparison
is tracked separately under `bench/results/context-ab-file-rg-20261008.*`.

The corrected 16-run comparison and separate two-run transport supplemental pair are now
complete. Live activation passed in both. The [controlled results](CONTEXT_FILE_AB_RESULTS_20261008.md)
confirm actual file editing but do not establish an overall efficiency improvement.
