# F6: measure the recorded continuity rerun honestly

2026-10-16, interactive Codex, after W2.2b. No inference request or raw observation changed.

`bench/paired_eval.py::summarise` omitted `continuity-rerun` from the noise measurements. Its ordinary
arm comparison is against the disabled `continuity-baseline`; using that comparison as noise would
also be wrong. Noise now compares **continuity-rerun versus continuity**, separately from each arm's
baseline result. Existing rerun/current and tight-rerun/tight comparisons remain supported.

All noise comparisons now report the reference, matched task/repeat count and unmatched count.
Run-level flips and task-majority flips use only matched observations. No pairs means JSON null for
disagreement, so a missing arm cannot masquerade as zero noise. Majorities can hide a single changed
run; both levels are retained explicitly.

Reanalysis of `bench/results/paired-continuity-20261016-d.jsonl` gives **6 matched pairs, 0 unmatched,
0 run flips, 0 task-majority flips**. Both continuity arms still pass 3/3 on each of the two tasks;
the disabled baseline passes 0/3 on each. This is a small matched sample, not a broader reliability
estimate. Original traces and summary remain unchanged. The new
`bench/results/paired-continuity-20261016-d-noise-reanalysis.json` records the raw-file and summarizer
SHA256s. Reproduce offline:

```python
import json, sys
from pathlib import Path
sys.path.insert(0, 'bench')
from paired_eval import summarise
raw = Path('bench/results/paired-continuity-20261016-d.jsonl').read_text()
result = summarise([json.loads(line) for line in raw.splitlines()])
saved = json.loads(Path('bench/results/paired-continuity-20261016-d-noise-reanalysis.json').read_text())
assert result == saved['arms']
```

Four new cases exercise the real artifact's single-run and majority changes and missing/unmatched
observations for all three rerun families. Removing the continuity arm or using its disabled baseline
as the noise reference each makes those tests fail. Restored `paired_eval.py` byte-for-byte, SHA256
`bdd19d059c51e8c384171dbc649af6cd2214dd0a05c07bcf486cae47ee6863db`.

Focused tests/docs checks exit 0; full engine `pytest -q` exits 0 with **1075 collected / 3 skipped**;
collection exits 0. All four documentation count pins updated. Review
`ops/reviews/review-20261016T232840Z.md` is READY, no findings. The reviewer independently reproduced
the six-pair result and four new cases; its full suite hit the known keychain sandbox restriction.
Its verdict excludes the reanalysis artifact created during review; the reproduction assertion above
was checked separately against that artifact before commit. No production runtime or GUI changes,
so W2.2b's installed behavior remains the current production verification. B5/B6 untouched.
Spend=$0 live inference; review uses the operator's ChatGPT window.
