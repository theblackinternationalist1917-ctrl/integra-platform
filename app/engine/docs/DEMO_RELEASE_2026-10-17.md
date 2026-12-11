# Integra demo release — 17 October 2026

The user requested reconciliation and commits of the parallel sessions, GitHub synchronization,
then installers in this order: Mac, Windows, Linux AppImage only. No Flatpak was requested.

## Mac — built and verified

GUI source is `105fe5a` (including research styling, writing palette, expanded workspace and reconnect
integration). The runtime includes the sequential/adaptive work orders and durable resume acknowledgement.
The combined engine source suite passed: 1175 collected, 3 skipped, exit 0. GUI/port checks passed;
the port GUI suite recorded 959 passed, 2 skipped. No provider API was called for release verification.

Installers under `/Users/anonymous/Documents/Integra GUI/dist/demo-20261017-final/`:

| Target | File | SHA-256 |
| --- | --- | --- |
| Apple silicon | Integra-0.1.9-apple-silicon.dmg | 5addafac26833fe098be62e0e0f9bfb028ca1a362241ea1c58b989f89cde5f8b |
| Intel | Integra-0.1.9-intel.dmg | 55f5c2e2159590cad51881353f82422c03cdd35c48e665885e96aa07efce6c4c |

Both apps pass strict/deep codesign verification; both DMGs pass hdiutil verification. Packaged
`src/`, `assets/` and `package.json` match the current GUI source byte-for-byte. Both embedded
engines match the built runtime SHA-256 `eddd53d316be7735f66871ad54f9a82e757800598dfb853cfc4992c26d792bc1`.
The actual bundled engine also passes the headless restart, budget reuse, adaptive handoff and
concurrent-inspection probe in `bench/results/demo-durable-start-native/result.json`.

These are locally ad-hoc signed builds. There are no Developer ID identities on this Mac; they are
not notarized releases. Full artifact verification is recorded by the GUI's
`build/demo-release-verification.json`.

## Windows and Linux

The existing GitHub repository is `theblackinternationalist1917-ctrl/integra_project`, local checkout
`/Users/anonymous/Documents/Integra Windows`, with the platform ports retained in its shared source.
The existing Windows Actions runner is blocked: its check annotation says "The job was not started
because an Actions budget is preventing further use." No successful new Windows binary is claimed.

A new AppImage-only source snapshot is being built in the existing local Ubuntu 22.04 guest, in
fresh `/home/integra/demo-20261017` directories. Existing guest source/dependencies are preserved;
the snapshot's per-file manifest identifies reconciled working files rather than its old base HEAD.
No .deb or Flatpak is part of this release request. The final delivery record will name actual
artifacts, hashes and outstanding failures.

## Review and remaining research

Durable acknowledgement fix `f9b6227` passed review with a minor documentation issue corrected.
The combined engine reconciliation review hit its 60-second bound without a final verdict:
`ops/reviews/review-20261017T212149Z.md`; this larger integration is **UNGATED**, with full source
tests and packaged-runtime proof retained. A scoped documentation invocation failed its whole-suite
size assertion, and exposed table-splitting blank lines introduced during log append; the blank
lines were removed and the full suite subsequently passed.

The unfinished research is handed to Hermes via `docs/WORKFLOW_HANDOFF_2026-10-17.md`, referenced in
its existing job prompt and notepad. Its Go credential is expired. A separate engine correctness
follow-up concerns known pre-dispatch failures consuming request reservations; it is outside this
frozen demo snapshot until independently verified. The historical Luna-C stall remains unattributed.
