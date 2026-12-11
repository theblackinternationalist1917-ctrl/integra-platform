"""Recompute the M0 repeat ranges from committed append-only traces."""

from __future__ import annotations

import argparse
import math
import statistics
from pathlib import Path
from typing import Any, Sequence

from decision_plane.trace import read_jsonl
from triage_holdout import HOLDOUT


def _p95(values: Sequence[float]) -> float:
    return sorted(values)[max(0, math.ceil(0.95 * len(values)) - 1)]


def batching_summary(rows: Sequence[dict[str, Any]]) -> list[dict[str, float]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        groups.setdefault(row["battery"], []).append(row)
    result = []
    for battery, samples in sorted(groups.items(), key=lambda item: int(item[0].split("_")[-1])):
        latency = [float(row["latency_ms"]) for row in samples]
        result.append(
            {
                "questions": float(len(samples[0]["questions"])),
                "repeats": float(len(samples)),
                "p50_ms": statistics.median(latency),
                "min_ms": min(latency),
                "max_ms": max(latency),
                "input_tokens": float(samples[0]["input_tokens"]),
                "usd": float(samples[0]["usd"]),
            }
        )
    return result


def triage_summary(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    n = len(HOLDOUT)
    if not rows or len(rows) % n:
        raise ValueError(f"triage trace must contain complete {n}-case runs")
    runs = []
    for start in range(0, len(rows), n):
        part = rows[start : start + n]
        exact = acceptable = 0
        for case, row in zip(HOLDOUT, part):
            action = row["decisions"]["tool_result"]["action"]
            exact += action == case.expect_recovery
            acceptable += action == case.expect_recovery or action in case.also_ok
        latency = [float(row["latency_ms"]) for row in part]
        runs.append(
            {
                "acceptable": acceptable / n,
                "exact": exact / n,
                "p50_ms": statistics.median(latency),
                "p95_ms": _p95(latency),
            }
        )

    spreads: list[float] = []
    for case_index in range(n):
        answers = [rows[run * n + case_index]["answers"] for run in range(len(runs))]
        for qid in answers[0]:
            values = []
            for answer in answers:
                item = answer[qid]
                if "noul" in item:
                    values.append(float(item["noul"]))
                elif "confidence" in item:
                    values.append(float(item["confidence"]))
            if len(values) == len(runs):
                spreads.append(max(values) - min(values))
    return {
        "runs": runs,
        "acceptable_range": (min(r["acceptable"] for r in runs), max(r["acceptable"] for r in runs)),
        "exact_range": (min(r["exact"] for r in runs), max(r["exact"] for r in runs)),
        "signal_spread_median": statistics.median(spreads),
        "signal_spread_p95": _p95(spreads),
        "signal_spread_max": max(spreads),
    }


def render(batching: Sequence[dict[str, Any]], triage: dict[str, Any]) -> str:
    lines = [
        "# M0 trace replay", "",
        "| questions | repeats | p50 ms | min–max ms | tokens | $/call |",
        "| ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in batching:
        lines.append(
            f"| {int(row['questions'])} | {int(row['repeats'])} | {row['p50_ms']:.0f} | "
            f"{row['min_ms']:.0f}–{row['max_ms']:.0f} | {int(row['input_tokens'])} | "
            f"${row['usd']:.6f} |"
        )
    acceptable = triage["acceptable_range"]
    exact = triage["exact_range"]
    lines.extend(
        [
            "", f"Triage acceptable recovery: {acceptable[0]:.0%}–{acceptable[1]:.0%}",
            f"Triage exact recovery: {exact[0]:.0%}–{exact[1]:.0%}",
            "Answer-signal repeat spread (median / p95 / max): "
            f"{triage['signal_spread_median']:.2f} / {triage['signal_spread_p95']:.2f} / "
            f"{triage['signal_spread_max']:.2f}",
        ]
    )
    return "\n".join(lines) + "\n"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batching", default="traces/m0-batching.jsonl")
    parser.add_argument("--triage", default="traces/m0-triage-holdout.jsonl")
    args = parser.parse_args(argv)
    print(
        render(
            batching_summary(read_jsonl(Path(args.batching))),
            triage_summary(read_jsonl(Path(args.triage))),
        ),
        end="",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
