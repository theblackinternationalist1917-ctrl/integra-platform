"""Probe the provider's rate limits deliberately, and measure rather than assume.

    PYTHONPATH=src .venv/bin/python bench/probe_rate_limits.py --selftest      # free
    PYTHONPATH=src .venv/bin/python bench/probe_rate_limits.py --calls 200 --interval 0.5
    PYTHONPATH=src .venv/bin/python bench/probe_rate_limits.py --plan          # no calls

**Three unknowns were stacked here, and they are the reason this is a probe rather than a
loop.** The brief says so, and naming them is what makes each one falsifiable:

1. **Does early access rate-limit at all, and what does a refusal look like?** Nothing in
   this repo has ever seen a TypeSafe refusal. If one exists, its *body* is the artifact —
   a reset time, if stated, is what a pacing script would have to read, and a parser
   written against an imagined body is a parser that matches nothing (the `pace_run.sh`
   self-test rule exists because that happened once already, with `grep`'s BRE and a greedy
   capture).
2. **Does the SDK's own `RetryPolicy` absorb a refusal?** This is the one that bites. If
   the client retries internally, a throttle is invisible as an error and shows up as
   **latency** — so "0 errors" would not mean "no throttling", it would mean "we did not
   look at the tail". The probe therefore reports latency by quartile as well as error
   counts, and that comparison is the measurement, not decoration.
3. **What is latency at a steady rate** against the burst figures already recorded (p50
   199 ms / p95 484 ms over the corpus, 541 ms on the first single call)? A tail that grows
   across the run is backoff or queueing, not the code under test.

Nothing is retried here and nothing is paced *to* a window — `ops/pace_run.sh` exists for
the opposite intent. This one calls at a fixed interval and reports what came back.

`--selftest` exercises the summariser on synthetic rows whose answers are hand-computable,
because the alternative is debugging a percentile on a run that cost money.
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from decision_plane import (  # noqa: E402
    VAULT_TURN,
    LiveTransport,
    RecordingTransport,
    plane_with,
    project_vault_turn,
)
from decision_plane.batch import USD_PER_INPUT_TOKEN  # noqa: E402

FAULTS = ROOT / "tests" / "fixtures" / "faults.json"
TRACES = ROOT / "traces"

ROSTER = {
    "read_note": "Show the contents of one named note.",
    "search_vault": "Find notes whose text matches a query.",
    "list_vault": "List the notes in a folder.",
}


class RefusalCapture:
    """A transport that journals **only** refusals, and nothing else.

    The obvious tool for this is `RecordingTransport(inner, path, record_errors=True)` and it
    is the wrong one: `RecordingTransport` journals every *successful* call as well, so
    pointing it at `tests/fixtures/faults.json` wrote **200 ordinary rows** into a committed
    fault corpus. The suite caught it three ways — a row with `fault=None`, a "fault
    fixture" that no longer refused anything (`test_the_awkward_rows_are_refused_over_the_pipe_too`
    → `DID NOT RAISE`), and the parametrised budget sweep jumping 313 → 519. A capture file
    for refusals has to be structurally incapable of holding anything else, which is what
    this is: it delegates `send`, and on the way out it writes a row only if the call threw.
    """

    def __init__(self, inner, journal: RecordingTransport) -> None:
        self.inner = inner
        self.journal = journal
        self.refusals = 0

    def send(self, state: dict, questions: dict, model: str):
        try:
            return self.inner.send(state, questions, model)
        except Exception as exc:
            self.refusals += 1
            self.journal.record_error(
                state,
                questions,
                model,
                error_type=type(exc).__name__,
                status=getattr(exc, "status_code", None) or getattr(exc, "status", None),
                message=str(exc),
                body=getattr(exc, "body", "") or str(exc),
            )
            raise


def quantile(sorted_values: list[float], q: float) -> float:
    """Nearest-rank quantile. On a sorted list, `q` in [0, 1]. No interpolation, because an
    interpolated p95 of 200 readings is a number no reading produced."""
    if not sorted_values:
        return 0.0
    idx = min(int(q * len(sorted_values)), len(sorted_values) - 1)
    return sorted_values[idx]


def summarise(rows: list[dict]) -> dict:
    """Everything the probe reports, computed from the rows it collected."""
    ok = [r for r in rows if not r.get("error")]
    errors = [r for r in rows if r.get("error")]
    lat = sorted(r["latency_ms"] for r in ok)
    out = {
        "calls": len(rows),
        "ok": len(ok),
        "errors": len(errors),
        "error_types": {},
        "tokens": sum(r.get("input_tokens", 0) for r in ok),
        "latency": {},
        "quartiles": [],
    }
    for r in errors:
        out["error_types"][r["error"]["type"]] = out["error_types"].get(r["error"]["type"], 0) + 1
    if lat:
        out["latency"] = {
            "p50": quantile(lat, 0.50),
            "p90": quantile(lat, 0.90),
            "p95": quantile(lat, 0.95),
            "max": lat[-1],
            "mean": round(statistics.fmean(lat), 1),
        }
    # Latency by quartile of the run: this is unknown 2's instrument. A tail that grows is
    # retries or queueing; a tail that is flat while errors stay at zero is neither.
    n = len(ok)
    if n >= 8:
        for i in range(4):
            chunk = sorted(r["latency_ms"] for r in ok[i * n // 4 : (i + 1) * n // 4])
            if chunk:
                out["quartiles"].append(
                    {
                        "quarter": i + 1,
                        "n": len(chunk),
                        "p50": quantile(chunk, 0.50),
                        "max": chunk[-1],
                    }
                )
    return out


def selftest() -> int:
    """Hand-computable inputs, so the summariser is checked without spending anything."""
    rows = [{"latency_ms": float(i), "input_tokens": 100} for i in range(1, 21)]
    s = summarise(rows)
    assert s["calls"] == 20 and s["ok"] == 20 and s["errors"] == 0, s
    assert s["tokens"] == 2000, s
    # Nearest rank over 1..20: p50 -> index 10 -> 11.0; p95 -> index 19 -> 20.0.
    assert s["latency"]["p50"] == 11.0, s["latency"]
    assert s["latency"]["p95"] == 20.0, s["latency"]
    assert s["latency"]["max"] == 20.0, s["latency"]
    # Four quartiles of five readings each; the last holds 16..20, so its p50 is 18.0.
    assert [q["n"] for q in s["quartiles"]] == [5, 5, 5, 5], s["quartiles"]
    assert [q["p50"] for q in s["quartiles"]] == [3.0, 8.0, 13.0, 18.0], s["quartiles"]

    mixed = summarise(
        [
            {"latency_ms": 100.0, "input_tokens": 10},
            {"latency_ms": 200.0, "input_tokens": 0, "error": {"type": "Throttled", "message": "x"}},
            {"latency_ms": 300.0, "input_tokens": 20},
            {"latency_ms": 400.0, "input_tokens": 0, "error": {"type": "Throttled", "message": "y"}},
        ]
    )
    assert mixed["ok"] == 2 and mixed["errors"] == 2, mixed
    assert mixed["error_types"] == {"Throttled": 2}, mixed["error_types"]
    # Nearest rank with `idx = min(int(q * n), n - 1)`: over two readings, p50 is the upper
    # one, 300.0. The first version of this assertion said 200.0 — the *expectation* was
    # wrong, not the summariser, which is the whole reason the self-test is hand-computable
    # here rather than discovered on a paid run.
    assert mixed["latency"]["p50"] == 300.0, mixed["latency"]
    assert mixed["tokens"] == 30, mixed  # a refused call bills nothing

    assert summarise([])["calls"] == 0
    assert quantile([], 0.5) == 0.0
    print("selftest OK — nearest-rank quantiles, quartile split, error tally, zero-token refusals")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--calls", type=int, default=200)
    ap.add_argument("--interval", type=float, default=0.5, help="seconds between calls")
    ap.add_argument("--out", default=None, help="per-call JSONL (default traces/rate-probe-<ts>.jsonl)")
    ap.add_argument("--capture", default=str(FAULTS),
                    help="fixture the first real refusal is journalled into")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--plan", action="store_true", help="print the plan and make no calls")
    args = ap.parse_args()

    if args.selftest:
        return selftest()

    print(
        f"probe: {args.calls} calls at one every {args.interval}s "
        f"(~{args.calls * args.interval:.0f}s of pacing), bare vault_turn battery\n"
        f"unknowns: (1) does early access refuse at all, and with what body; "
        f"(2) does the SDK's RetryPolicy absorb a refusal into latency; "
        f"(3) what is steady-rate latency against the recorded burst figures"
    )
    if args.plan:
        print("\n--plan: no calls made.")
        return 0

    out_path = Path(args.out) if args.out else TRACES / f"rate-probe-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}.jsonl"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # `RefusalCapture`, not `RecordingTransport(record_errors=True)` — see its docstring.
    # One live transport, reused: the journal only ever writes rows through `record_error`,
    # so its `inner` is never asked to send and a second SDK client would be pure cost.
    live = LiveTransport()
    transport = RefusalCapture(live, RecordingTransport(live, args.capture))
    plane = plane_with(transport, events=[VAULT_TURN])
    rows: list[dict] = []
    started = time.perf_counter()
    print(f"\ncapturing refusals to {Path(args.capture).name}, per-call rows to {out_path.name}\n")

    for i in range(args.calls):
        target = started + i * args.interval
        sleep = target - time.perf_counter()
        if sleep > 0:
            time.sleep(sleep)
        state = project_vault_turn(
            user_message=f"What does note {i} say about the retry policy?",
            roster=ROSTER,
            active_note={"path": f"notes/probe/{i:04d}.md", "title": f"Probe note {i}"},
        )
        row = {"i": i, "at": round(time.perf_counter() - started, 3)}
        began = time.perf_counter()
        try:
            ev = plane.evaluate(VAULT_TURN, state)
            row.update(
                {
                    "latency_ms": ev.batch.latency_ms,
                    "input_tokens": ev.batch.input_tokens,
                    "usd": ev.batch.usd,
                    "model": ev.batch.model,
                }
            )
        except Exception as exc:
            row.update(
                {
                    "latency_ms": (time.perf_counter() - began) * 1000,
                    "input_tokens": 0,
                    "error": {"type": type(exc).__name__, "message": str(exc)[:400]},
                }
            )
            print(f"  refusal at call {i}: {type(exc).__name__}: {str(exc)[:180]}")
        rows.append(row)
        if (i + 1) % 25 == 0:
            done = [r for r in rows if "error" not in r]
            print(f"  {i + 1:>4}/{args.calls}  ok {len(done)}  errors {len(rows) - len(done)}  "
                  f"p50 {quantile(sorted(r['latency_ms'] for r in done), 0.5):.0f} ms")
        if sum(1 for r in rows if "error" in r) >= 5:
            print("  five refusals seen — stopping rather than grinding through the limit")
            break

    elapsed = time.perf_counter() - started
    out_path.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    s = summarise(rows)
    print(f"\n{'-' * 74}")
    print(f"calls        {s['calls']}   ok {s['ok']}   errors {s['errors']} {s['error_types'] or ''}")
    print(f"rate         {s['calls'] / elapsed:.2f} calls/s achieved over {elapsed:.0f}s "
          f"(asked for {1 / args.interval:.2f})")
    print(f"tokens       {s['tokens']:,}   spend ${s['tokens'] * USD_PER_INPUT_TOKEN:.4f}")
    if s["latency"]:
        lat = s["latency"]
        print(f"latency      p50 {lat['p50']:.0f} ms  p90 {lat['p90']:.0f}  p95 {lat['p95']:.0f}  "
              f"max {lat['max']:.0f}  mean {lat['mean']:.0f}")
        print("by quartile  " + "   ".join(
            f"q{q['quarter']} p50 {q['p50']:.0f}/max {q['max']:.0f}" for q in s["quartiles"]
        ))
        if len(s["quartiles"]) == 4:
            first, last = s["quartiles"][0], s["quartiles"][-1]
            drift = (last["p50"] - first["p50"]) / first["p50"] * 100 if first["p50"] else 0.0
            print(f"drift        p50 moved {drift:+.0f}% from the first quarter to the last")
    print(f"\nrows -> {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
