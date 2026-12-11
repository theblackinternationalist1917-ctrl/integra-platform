# Context management comparison — 8 October 2026

> Historical experiment: removed from the runtime on 8 October 2026 after evaluation.
> Results are preserved; experimental settings and benchmark commands below describe the tested revision.

**Result: no demonstrated benefit from model self-editing yet.** The experimental configuration used fewer input tokens and less wall time overall on the long-task comparison, but both modes passed only two of four runs and the model made zero memory edits. Keep automatic context management as the default; model-managed context remains opt-in.

**Interpretation correction:** This was an implementation-limited integration trial, not a
faithful evaluation of CLM. Integra exposes predefined observation-summary tools rather than
an arbitrarily editable live context file. Context size is available only on inspection;
automatic fallback can run before the model has an opportunity to react to pressure. Older
assistant messages and reasoning are outside the model's editable surface. The test did not
require successful live self-editing as an activation check, and it changed fallback thresholds
between arms. Zero edits therefore leaves implementation, prompting and model behavior
unresolved; it is not evidence against CLM's effectiveness.

The [paper's Appendix E](https://arxiv.org/html/2609.37725v1#A5) explicitly gives CLM
an editing reminder 2,048 tokens before the budget, and its diagnostic benchmarks include
method-specific usage guidance. This integration omitted that runtime reminder and used
only a short static prompt. That is a concrete implementation mismatch to resolve before
interpreting the absence of self-edits.

## Method

24 valid live runs using Integra’s configured `deepseek-flash` provider: four tasks repeated twice in each mode at 30,000 input characters, then the two long tasks repeated twice in each mode at 60,000 characters. Modes alternate order per task and repeat. Each run starts with a fresh session and disposable synthetic vault. Corpus hashes match within every pair. No user vault was changed.

Tasks: factual lookup, an exact edit to a long note, and matching all required references from three or six outlines into a generated note. Pass means the generated artifact or answer passes a fixed check and the reasoning turn completes. The reference check validates catalogue IDs and paths, not exhaustive reading compliance or attachment to a real Integra plan. Proposed changes are accepted by the simulated host.

Both modes use the same provider, 4,096-token initial output allowance, 200,000-token turn budget, 40-step limit, 300-second turn timeout, rules verifier and keyword retrieval. Model mode adds its tools/prompt and changes emergency compaction from 70% to 90% of the context budget. This is a comparison of configurations, not an isolation of the effect of self-editing. Cached provider tokens and output tokens are measured separately; no dollar-cost or FLOP estimates are inferred.

## Results

| Budget and workload | Mode | Passed | Wall seconds | Model calls | Input tokens | Uncached input | Output tokens | Memory edits | Fallbacks |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 30,000; all tasks | automatic | 4/8 | 78.9 | 41 | 192,474 | 58,202 | 10,048 | 0 | 21 |
| 30,000; all tasks | model | 5/8 | 67.8 | 34 | 177,411 | 51,075 | 9,648 | 0 | 12 |
| 60,000; long tasks | automatic | 2/4 | 123.6 | 67 | 551,164 | 134,268 | 12,220 | 0 | 38 |
| 60,000; long tasks | model | 2/4 | 101.0 | 41 | 399,707 | 86,363 | 14,340 | 0 | 9 |

At 60,000 characters, experimental mode used **27.5% fewer input tokens** and **18.2% less wall time**, with **17.3% more output tokens**. Both passed 2/4, but on different task repeats. Totals include failed runs, so these are observed consumption differences, not the cost of completing identical work.

On the short tasks, both modes passed 4/4. Experimental mode used 39,836 input tokens versus 29,985 (**32.9% more**), and took 15.5 seconds versus 14.5 seconds. The extra tools and instructions add overhead when memory management is unnecessary.

## What the test establishes

- DeepSeek called `read_context` 21 times across two stress-test runs, but never called `edit_context`. Archived-context inspection/recovery was used; model self-editing remained inactive.
- At 60,000 characters, automatic mode completed both three-outline runs; experimental mode completed one three-outline and one six-outline run. Neither was consistently reliable.
- Automatic mode’s two six-outline runs repeatedly reread material (16 and 13 duplicate read calls) and hit the token budget. Experimental mode avoided repeated exact source-note reads but one six-outline run still exceeded the context budget.
- Differences may come from the changed fallback threshold, prompt/tool exposure, model sampling and shared provider caching. Two repeats are insufficient to establish a reliable improvement.
- The first live attempt uncovered a DeepSeek compatibility issue with synthetic assistant messages. Working notes now use an explicitly untrusted contextual envelope; that fix was included in all valid runs. A simulated-acceptance scoring bug was also fixed before these runs.

## Artifacts and reproduction

- [30k raw results](../bench/results/context-ab-clm-20261008-r2.jsonl) and [task breakdown](../bench/results/context-ab-clm-20261008-r2.md).
- [60k raw results](../bench/results/context-ab-clm-20261008-60k.jsonl) and [task breakdown](../bench/results/context-ab-clm-20261008-60k.md).
- `bench/results/context-ab-clm-20261008.*` is an invalid preliminary run, excluded from all numbers above.

On this Mac, the normal GUI credential API can supply the configured provider to the benchmark without placing keys in arguments or logs:

```sh
'../Integra GUI/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' bench/context_ab_gui.cjs --label NEW-LABEL --repeats 2
'../Integra GUI/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' bench/context_ab_gui.cjs --label NEW-LABEL-60k --repeats 2 --only references-3,references-6 --max-input-chars 60000
```

The Python runner also accepts an environment-supplied provider credential and explicit provider/model arguments. Each label must be fresh; results are appended after every completed run.

Full regression validation after the changes: **981 passed, 6 skipped**.
