# W3.5 — release only known undispatched request reservations

Measured native proof: `bench/results/workorders-dispatch-native/result.json` records its UTC start
and end. Engine SHA-256: `bc462d73403ddc52e2209bd68e837770f346eca91b1e671e1abccd94e66edf6d`.

Before the fix, a provider-factory exception left `requests=1` and one in-flight token despite no
completion having begun. Resuming with explicit token/USD limits converted that token to unknown
usage and stopped at `needs_input`. The request budget could not be used after fixing credentials.

The inference setup/start block now releases its durable reservation if it fails before starting
the completion thread. It clears that token, restores the request/attempt counts, queues the same
unfinished version, preserves pause/cancel/revision state and records `not_started` with its cause.
The SDK invocation and its failures remain outside this block: after dispatch, failures retain the
request charge and conservative unknown accounting. Process loss still follows existing lost-receipt
reconciliation; this change never guesses that a crash or network error was free.

Five regression cases cover factory failure, adapter setup failure, thread-start failure, a pause
during setup, and an exception after dispatch. All 29 combined work-order cases pass. Removing the
reservation cleanup fails the four non-dispatch/pause cases; the dispatched-error case still passes.
The source was restored byte-identical (SHA-256
`858c8ee20c9aa2797e4754ee9ad3a4b9ab0e81a3851b902c8c2e60906fb5c0bf`).
Full engine suite: exit 0, 1112 collected / 3 skipped; four documentation pins updated.

The rebuilt native engine runs against a loopback-only fixture in `bench/workorders_dispatch.py`:

1. Missing credential fails provider setup: interrupted, zero requests, zero HTTP calls, no pending
   receipt, complete known accounting.
2. Restart the engine with a fixture credential and reuse the persisted workflow under the same
   one-request/token/USD budget: completed with one receipted request.
3. A separate workflow receives an injected HTTP 503 after dispatch: interrupted with one request
   and unknown accounting. Resume becomes needs_input without another HTTP request.

There are exactly two local HTTP requests and zero upstream calls. Token receipts/pricing inside
the loopback fixture are synthetic, not measured provider usage or spend. No canonical note write,
real vault, renderer edit or visible app launch occurs. This is a frozen-engine protocol proof,
not a new full-GUI or live-provider quality claim.

Re-run: `.venv/bin/python bench/workorders_dispatch.py dist/workorders-dispatch/integra-engine/integra-engine bench/results/workorders-dispatch-native`.

The one review attempt reached its 90-second bound without a final verdict, after reporting
keychain-related suite setup errors: `ops/reviews/review-20261017T212904Z.md`. Marked **UNGATED**;
operator full-suite and native proof pass, but they are not a substitute for a completed review.
The unrelated historical Luna-C stall remains unattributed.
