# W3.6 — bounded research completion wait

The user paused installer work and asked to fix the research stall, then continue unfinished engine work.

## Reproduced defect and change

`Runner.infer` waited indefinitely on its result queue. The provider's socket timeout does not bound a response which continues sending bytes, or an adapter which never returns. A loopback HTTP test sends whitespace every 10 ms with a 100 ms socket timeout; the old coordinator is still running after one second. A separately blocked adapter reproduces the same missing coordinator deadline.

The coordinator now uses the configured request timeout as a completion deadline; local inference retains its existing minimum 600-second allowance. It reports an interrupted workflow and an actionable error, without marking the model request cancelled or refunding it. The physical request remains in LIVE and its durable in-flight reservation remains present, so resume cannot launch a duplicate. Late usage is recorded; a late draft cannot publish after the coordinator has stopped. A retry is never automatic. Restarting the app does not make an uncertain request free: the existing crash recovery keeps its request count and unknown accounting.

## Verification

Three new cases cover blocked adapters, a real trickling loopback HTTP response, late usage/no late artifact/no overlapping retry, and the retained local allowance. The focused suite passes. Full combined engine suite: 1183 collected / 3 skipped, exit 0. No upstream requests or paid model calls.

Disabling only the completion deadline makes both stall regressions fail on their liveness assertions. Source restored byte-identically, SHA-256 `cc12c52e2af3cb24fc6183058904338aa2bfa2e05962a6979ddc431f15068dc9`. Committed logs and hashes: `bench/results/workorders-liveness-20261017/`. Reproduce with `.venv/bin/python -m pytest -q tests/test_workorders_liveness.py`.

## Historical evidence limits

Luna-C's proxy recorded HTTP 200 before the currently saved fixture calls `res.end`; that is not a client delivery receipt. Its last observed workflow revision was 9 with the second request in flight; app teardown occurred about 131 seconds after the proxy row and before the null-page error. That old result's script hash differs from the current source. This patch fixes a deterministically reproduced liveness gap; it does not retrospectively establish the cause of that particular run. A fresh actual-GUI replay records HTTP finish/close separately.

The deadline bounds the wait for provider completion, not provider-factory setup or host persistence. An accounting write holds the journal lock; recording an interruption waits for that write. The real protocol host callback has its own 180-second deadline, but an unresponsive custom host can still strand persistence. The bounded review reproduced that separate limitation, and its blocking finding was the earlier overbroad accounting-callback claim; that claim and the code comment were narrowed. No independent termination of a host filesystem write is claimed. It does not terminate an already dispatched SDK call. Those limitations remain explicit rather than allowing an unsafe overlapping retry.

Review: `ops/reviews/review-20261017T215158Z.md`, NEEDS_WORK, one 70-second round. Its blocking claim finding is addressed above. Reviewer pytest was blocked by sandbox keychain creation; the operator full suite passed. No second review round. Installers are paused and do not contain this change.
