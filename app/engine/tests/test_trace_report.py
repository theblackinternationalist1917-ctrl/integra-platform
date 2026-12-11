from __future__ import annotations

from decision_plane.trace import read_jsonl
from trace_report import batching_summary, render, triage_summary


def test_committed_m0_traces_are_complete_and_recomputable():
    batching = batching_summary(read_jsonl("traces/m0-batching.jsonl"))
    triage = triage_summary(read_jsonl("traces/m0-triage-holdout.jsonl"))
    assert [int(row["questions"]) for row in batching] == [1, 5, 10, 25]
    assert all(row["repeats"] == 3 for row in batching)
    assert len(triage["runs"]) == 3
    assert triage["acceptable_range"] == (0.8, 0.8)
    assert triage["exact_range"] == (0.6, 0.65)
    text = render(batching, triage)
    assert "80%–80%" in text
    assert "60%–65%" in text
