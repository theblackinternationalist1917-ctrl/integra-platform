# Context management

The experimental model-controlled context feature was removed on 8 October 2026. The
configured provider could use it, but the controlled comparison did not establish a
consistent efficiency benefit. Its editing tools, configuration option, context-file
machinery and special reminder/grace schedule are no longer part of the runtime.

Automatic compaction runs at 70% of the character budget and shortens old results toward
50%. Successful read calls whose results were compacted regain their retry allowance;
failed calls and writes do not.

Keeping compacted shell and web results in the workspace (as spilled output is) was tried on
15 October 2026 and not kept: on context-pressure tasks (`bench/paired_eval.py`, tight arms) it
changed neither completion (6/6 both ways) nor spend beyond run-to-run spread, and DeepSeek recovered
dropped listings with a new, narrower command rather than a repeat that would ask the person. A read is treated as unchanged only when its actual text
window matches, so smaller parallel reads cannot suppress a later larger read.

[Evaluation and limitations](CONTEXT_FILE_AB_RESULTS_20261008.md) and raw result files remain
available. The withdrawn benchmark scripts and a restoration patch are archived under
`bench/archive/context-file-20261008/`. They are historical artifacts, not active tooling.
