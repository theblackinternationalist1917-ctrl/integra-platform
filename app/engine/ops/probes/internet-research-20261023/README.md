# Internet research implementation — 2026-10-23

Research workers now receive public internet search and page reading tools on every model call, independently of ordinary chat tool restrictions. Attached vault notes are optional; an empty input list is valid. The existing public-address validation, DNS pinning, redirect checks, TLS validation and bounded page reader are reused.

Search uses Bing's public RSS endpoint without a new API key. Search snippets are leads, not citation evidence. Fetched page text, URL, digest, retrieval time and truncation flag are durably retained separately from vault note snapshots. Completion checks reject invented URLs, revisions and quotes. Web citations open externally from the research card. Draft support checks include saved web text and explain that checking a snapshot does not establish present-day page freshness.

Each subsequent model request in a tool loop is separately reserved, billed and checked against the workflow budget. Network requests have a separate hard cap of 48 per workflow; assignments have at most eight tool rounds. Cancellation and physical model request tracking remain active throughout the tool loop.

Validation: live Bing RSS search returned ten items; https://example.com/ returned HTTP 200 and expected text. Internet-only workflow, durable source receipts, all tool-loop model calls metered, budget stopping and invented-citation refusal are covered in tests/test_research_web.py. Research/workorder/procedure focused tests: 101 passed. GUI suite: 1,036 passed; structural checks passed. These are source changes; the previously packaged application has not been replaced.
