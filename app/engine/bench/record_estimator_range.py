"""Record billed calls outside the range the token estimator was fitted over (F-016).

The estimator's constants in `state.py` are fitted, and the shipped guard is deliberately
more conservative than the fitted formula. Both claims were checked only against recorded
requests between 538 and 4,155 characters — the span of `spike.json` and the two triage
fixtures. Nothing in the repo could therefore test *what the guard does outside that span*,
which is the range a real state can reach: a one-line state is far below it, and a full
agent transcript far above it.

This script records live calls at both ends and appends them to
`tests/fixtures/estimator_range.json` as an ordinary fixture journal, so the offline suite
(`tests/test_budget_calibration.py`) can check the guard there without a key. It is a
recording instrument, like `spike.py --record` and `triage_eval.py --record`: live by hand,
replayed forever after.

    PYTHONPATH=src .venv/bin/python bench/record_estimator_range.py            # dry: no writes
    PYTHONPATH=src .venv/bin/python bench/record_estimator_range.py --record   # live + write

Cost is a handful of calls at ~$0.00005 each; the largest one is ~30k characters, well
under Jev's 64k published limit.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from decision_plane.batch import ask, to_wire  # noqa: E402
from decision_plane.questions import Battery, QuestionSpec  # noqa: E402
from decision_plane.state import DecisionState, content_chars, estimate_request  # noqa: E402
from decision_plane.transport import LiveTransport, RecordingTransport  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "estimator_range.json"

# Target total request size in characters (state + question, as the estimator counts it).
# 538 is the smallest and 4,155 the largest request recorded before this file existed, so
# the 150 and 30,000 points are the extrapolation cases and the middle ones bracket them.
TARGETS = (150, 400, 9_000, 20_000, 30_000)

PROSE = (
    "The retry policy applies to idempotent requests only. A request that times out is "
    "retried up to three times with exponential backoff starting at 200 ms. "
)


def battery() -> Battery:
    return Battery(
        "estimator_range",
        [
            QuestionSpec(
                id="is_retried",
                kind="noul",
                instructions="Reading `note`: are timed-out requests retried?",
                reads=("note",),
            )
        ],
    )


def request_state(target_chars: int, spec: Battery) -> tuple[DecisionState, int]:
    """A state whose serialized request is `target_chars` characters, as near as matters."""
    doc = (PROSE * (target_chars // len(PROSE) + 1))[: max(0, target_chars - 300)]
    state = DecisionState().set("note", doc)
    total = 0
    for _ in range(3):
        state = DecisionState().set("note", doc)
        total = content_chars(state.as_payload()) + sum(
            content_chars(q) for q in to_wire(spec).values()
        )
        if total == target_chars:
            break
        doc = doc[: max(0, len(doc) + target_chars - total)]
    return state, total


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--record", action="store_true", help="append the calls to the fixture")
    args = ap.parse_args()

    spec = battery()
    try:
        transport = LiveTransport()
    except RuntimeError as e:
        print(f"{e}\n\nRecording is live; there is nothing to do without a key.", file=sys.stderr)
        return 2
    recorder = RecordingTransport(transport, FIXTURE) if args.record else None
    send = recorder.send if recorder else transport.send

    print(f"{'chars':>8}{'billed':>9}{'estimated':>11}{'margin':>9}{'ratio':>8}")
    for target in TARGETS:
        state, chars = request_state(target, spec)
        payload, questions = state.as_payload(), to_wire(spec)
        raw = send(payload, questions, "jev-latest")
        billed = int(
            (raw.get("usage") or {}).get("input_tokens", 0)
            if isinstance(raw, dict)
            else getattr(getattr(raw, "usage", None), "input_tokens", 0)
        )
        estimated = estimate_request(payload, *questions.values())
        print(
            f"{chars:>8,}{billed:>9,}{estimated:>11,}{estimated - billed:>9,}"
            f"{estimated / billed:>8.2f}"
        )
        # The guard is the production path, not `estimate_request`; exercise it too so a
        # refusal shows up here rather than in a benchmark run.
        report = DecisionState(payload).inspect(spec)
        print(f"{'':>8}guard={report.total_tokens:,} fits={report.fits} {report.headroom()}")

    if recorder is None:
        print("\n(dry run — pass --record to append these calls to " f"{FIXTURE.name})")
    else:
        print(f"\n{len(TARGETS)} rows appended to {FIXTURE}")
        print(json.dumps({"model": "jev-latest", "targets": list(TARGETS)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
