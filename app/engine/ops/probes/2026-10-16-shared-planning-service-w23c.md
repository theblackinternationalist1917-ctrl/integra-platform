# W2.3c: both planning entry points use the selected generation policy

Interactive Codex, lease acquired 2026-10-17 00:04:12Z (16 October locally). DeepSeek's preceding run
ended with a max-iteration/provider routing error, its recorded owner pid 16383 was gone, and its
queue write-back was incomplete. Released that dead owner's lease through the helper and acquired a
new one; preserved its pending W2.3/W2.3b/W2.4 queue rows as the starting handoff. B5/B6 untouched.

## Audit and resulting behavior

The dedicated server's `goals.plan` selected `goals_apple` for Apple/downloaded models. The assistant's
`tool_create_plan` called `goals.run` directly, bypassing that selection. This mattered because the
downloaded model's whole-plan path had known accuracy failures: it must keep the checked small
pipeline. `goals_service.py` now supplies one policy for the dedicated generation requests and the
assistant's plan tool:

| Selected backend | Both entry points |
| --- | --- |
| Apple Goals enabled | Apple pipeline first; configured-provider fallback only after its explicit refusal/unavailability |
| Downloaded local model | Small pipeline; refusal is an error, no whole-plan fallback |
| Hosted provider without Apple Goals | Existing checked whole-plan generation |

Checkpointed hosted/local/Apple generation remains the explicit `goals.staged`/`resume` path. Coverage
needs no model; branch expansion/repair retain their existing restrictions. The assistant still bounds
generation, journals `goals.create`, and saves through the checked host capability. No GUI source change.

The audit also found that non-checkpointed small plans truncated the global objective to 500 chars.
They now retain the full request in each branch prompt; the model's existing measured window still
decides whether it fits. A constraint after that cutoff reaches every small-model request in regression.

## Review finding and cancellation fix

Review `ops/reviews/review-20261017T000634Z.md` found a real gap introduced by the shared selection:
`bounded()` returned Cancelled while the small pipeline continued making branch requests. No host
save occurred, but further inference did. Fixed by carrying the caller's cancellation check into plan
stages, model decoding retries, hosted shape retries, and fallback boundaries. The Apple/downloaded
adapter checks before each retry and after replies; the hosted staged adapter carries the same hook.

Five new cases cover Apple/local selection with retained material and checked host save, refusal with
no fallback/save, cancellation after an outline, and cancellation during a decoding error. The latter
two wait for the worker to stop and assert exactly one inference and no host save. No second review
round; the blocking finding was fixed and verified locally. The reviewer's full suite hit the known
keychain sandbox restriction; the operator's full suite below passed.

Falsifications: disabling selected-backend routing, dropping the stage cancellation callback, and
removing adapter retry checks each fail their targeted assertions. Restored files byte-for-byte.
Restored service SHA256 `5fa8f3e1fab4834ba0487948e9ee4e0fa928762a044d4fc444f1a0c88c9dfb20`;
Apple adapter `71f26185fcb9f9b774033b84d88c7dca2d1ed910210ba995a5e3cfa219c5ab6d`.
An in-memory restoration of the 500-character cutoff fails both backend constraint cases; no disk
source was changed for that mutation. Full final engine pytest exits 0: **1081 collected / 3 skipped**.

## Historical comparison

`bench/planning_compare.py --selftest` rechecks all four recorded Qwen suite artifacts, including the
initial staged failure, on the same three subjects. Its diagnostics use current **normalization and
validation**, not raw historical validity. Source labels and phrase presence are explicitly proxies;
they do not prove factual support, complete coverage or good prerequisites.

Whole-plan succeeds on all three subjects; staged's first iteration fails one, later iterations
succeed on all three. Many goals in both forms lack source references (whole-plan Markets: 0/11;
latest staged Enzymes: 4/22, history: 4/19, Markets: 4/21). An earlier staged enzyme result lacks the
denaturation term. More nodes are not evidence of better coverage. Context limits and historical
versions differ, so no causal quality or speed ranking is claimed. Preserve whole-plan availability.
Artifact: `bench/results/planning-compare-20261016-w23b.json`; selftest corruptions exercise source,
duplicate, topic-presence and invalid-structure readings. A fresh current-code local comparison and
packaged route probe are the next evidence item, not outcomes inferred from these historical runs.

## Remaining boundaries

Dependency validation/cycles work for host-supplied edges. No agent assignment producer exists yet;
personal Goals ordering/canvas links must not be silently reinterpreted as executable assignments.
Typed assignment acceptance criteria and source-evidence handoffs belong to increment 4's work orders.
The current goal `detail` is a human completion description, not a verified agent acceptance result.
Broader source coverage/provenance work remains increment 6. Increment 3 is not declared finished by
this source change. New engine SHA256 `fe02348290f76250be34371938f46f77c60b941f24afb71bce7bbebbce24f5f9`;
packaged installed behavior and fresh comparison are recorded in the follow-up evidence item.
Spend=$0 external inference.
