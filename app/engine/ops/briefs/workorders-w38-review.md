# W3.8 review scope

Apply `ops/REVIEW_CHARTER.md`. This change advances increment 4's packaged execution evidence; it does not claim real-provider quality or attribution of the historical stall.

Read the actual source files directly, since retained JSON/screenshots may truncate the inline diff:
- `bench/gui_workorders_live.js`: replay exact archived synthetic responses, track server-side HTTP finish/close without calling it a client receipt, record run-start script bytes, wait for preload after restart, use current Research tab, assert displayed drafts and durable request/usage counts.
- `bench/http_delivery.js`, `bench/http_delivery.test.js`: real loopback completed/disconnected response tests; the disconnect assertion goes red when the status is forced false.
- `bench/workorders_local.js`: packaged engine + GUI workflow store with real local inference, bound observations, clean up on failure/signals.

Evidence: `bench/results/workorders-native-20261018-w38/result.json` passes both modes. `bench/results/workorders-gui-replay-20261018-w38-recorded/result.json` is the final UI run (if still running, use `workorders-gui-replay-20261018-w38-final/result.json`). The C replay `workorders-c-receipt-20261018-w38` intentionally fails at missing archived response 3; its receipt-check isolates acceptance/accounting/adaptation of response 2. This is not a completed C workflow or proof of its historical cause.

Actual local inference attempts were preserved as failures: two GUI runs refused model setup for RAM; the headless run started one request and was unloaded under memory pressure. Initial harness bugs (obsolete selector and preload race) are retained in the failed replay runs. No GUI/runtime source changed. No user app or vault was modified. No installer was installed or published. No paid request occurred. Review correctness, cleanup, evidence labels and honest failure handling; avoid reading every large fixture row before reviewing the source.
