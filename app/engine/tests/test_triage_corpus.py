from __future__ import annotations

from triage_cases import CASES
from triage_holdout import HOLDOUT


def test_triage_corpora_sizes_ids_and_holdout_separation_are_pinned():
    assert len(CASES) == 64
    assert len(HOLDOUT) == 20
    dev_ids = {case.id for case in CASES}
    holdout_ids = {case.id for case in HOLDOUT}
    assert len(dev_ids) == len(CASES)
    assert len(holdout_ids) == len(HOLDOUT)
    assert dev_ids.isdisjoint(holdout_ids)
    assert {"dev_clean_eslint", "dev_clean_clippy", "dev_clean_shellcheck"} <= dev_ids
