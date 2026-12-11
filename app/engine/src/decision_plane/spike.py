"""M0 contract check and the batching measurement the architecture rests on.

Two things get verified here, both against the live API:

1. **Contract.** That the SDK's response really does carry what `normalize()` expects, so
   fixtures and traces are not built on a guess.

2. **The claim the whole design depends on.** The docs say questions are evaluated in
   parallel and extra ones add no latency. Every design choice in this plane — two hook
   points, maximal batteries, speculative questions asked and discarded — follows from
   that being true. So we measure it ourselves rather than citing it.

    python -m decision_plane.spike              # contract + batching curve
    python -m decision_plane.spike --record     # also refresh tests/fixtures/spike.json
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from pathlib import Path

from .batch import USD_PER_INPUT_TOKEN, ask, normalize, to_wire, usage_tokens
from .plane import Evaluation
from .questions import Battery, QuestionSpec
from .state import DecisionState
from .transport import LiveTransport, RecordingTransport
from .trace import TraceWriter

FIXTURE = Path(__file__).resolve().parent.parent.parent / "tests" / "fixtures" / "spike.json"

DOC = (
    "The retry policy applies to idempotent requests only. A request that times out is "
    "retried up to three times with exponential backoff starting at 200 ms. Requests that "
    "return 4xx are never retried, with the exception of 429, which honours the "
    "retry-after header. Write operations are retried only when the client supplies an "
    "idempotency key. The circuit breaker opens after twenty consecutive failures and "
    "half-opens after thirty seconds."
)


def probe_questions(n: int) -> Battery:
    """n independent yes/no judgments over the same document."""
    pool = [
        "Are requests that return 4xx retried?",
        "Is there a limit on how many times a request is retried?",
        "Does the policy mention exponential backoff?",
        "Are write operations retried unconditionally?",
        "Does the policy describe a circuit breaker?",
        "Is an idempotency key required for retrying writes?",
        "Does the policy treat 429 differently from other 4xx responses?",
        "Is the initial backoff longer than one second?",
        "Does the circuit breaker reopen automatically?",
        "Does the policy apply to non-idempotent requests by default?",
    ]
    specs = [
        QuestionSpec(
            id=f"q{i}",
            kind="noul",
            reads=("policy",),
            instructions=f"Reading `policy`: {pool[i % len(pool)]}",
        )
        for i in range(n)
    ]
    return Battery(f"probe_{n}", specs)


def contract_check(transport) -> None:
    print("=" * 72)
    print("CONTRACT CHECK")
    print("=" * 72)
    state = DecisionState().set("policy", DOC)
    battery = Battery(
        "contract",
        [
            QuestionSpec("a_noul", "noul", "Reading `policy`: are 4xx responses retried?",
                         reads=("policy",)),
            QuestionSpec("a_choice", "choice",
                         "Reading `policy`: what kind of document is this?",
                         criteria={"policy": "A rule or policy statement",
                                   "tutorial": "Step-by-step instructions",
                                   "changelog": "A list of changes"},
                         reads=("policy",)),
            QuestionSpec("a_score", "score",
                         "Reading `policy`: how strict is this retry policy?",
                         criteria=["Permissive; retries almost anything",
                                   "Balanced; retries with clear limits",
                                   "Strict; retries only in narrow cases"],
                         reads=("policy",)),
        ],
    )
    raw = transport.send(state.as_payload(), to_wire(battery), "jev-latest")
    print(f"response type      : {type(raw).__name__}")
    print(f"usage.input_tokens : {usage_tokens(raw)}")
    norm = normalize(raw)
    print("normalized answers :")
    print(json.dumps(norm, indent=2)[:1400])

    expected = {"a_noul": {"type", "noul"},
                "a_choice": {"type", "choice", "probabilities", "confidence"},
                "a_score": {"type", "score", "probabilities", "confidence"}}
    ok = True
    for qid, want in expected.items():
        got = set(norm.get(qid, {}))
        missing = want - got
        if missing:
            ok = False
            print(f"  !! {qid}: missing {sorted(missing)}")
    print(f"\ncontract: {'OK — normalize() matches the live response' if ok else 'MISMATCH'}")


def batching_curve(transport, repeats: int = 3, trace: TraceWriter | None = None) -> None:
    print()
    print("=" * 72)
    print("BATCHING — does question count cost latency?")
    print("=" * 72)
    state = DecisionState().set("policy", DOC)
    print(f"{'questions':>10}{'p50 ms':>10}{'min':>8}{'max':>8}{'tokens':>9}{'$/call':>12}{'$/judgment':>13}")
    first_latency = None
    for n in (1, 5, 10, 25):
        battery = probe_questions(n)
        samples = [ask(transport, state, battery) for _ in range(repeats)]
        if trace is not None:
            for sample in samples:
                trace(Evaluation(
                    event="spike_batching",
                    decisions={},
                    batch=sample,
                    state=state.as_payload(),
                    questions=to_wire(battery),
                ))
        lat = [s.latency_ms for s in samples]
        p50 = statistics.median(lat)
        first_latency = first_latency or p50
        tok = samples[0].input_tokens
        usd = tok * USD_PER_INPUT_TOKEN
        print(f"{n:>10}{p50:>10.0f}{min(lat):>8.0f}{max(lat):>8.0f}{tok:>9,}{usd:>12.6f}{usd/n:>13.8f}")

    print("\nRead: if the p50 column stays roughly flat as questions rise 1 -> 25, the")
    print("architecture holds — batteries should be maximal and hook points minimal.")
    print("If it rises linearly, the design must change.")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--record", action="store_true", help="write responses to the fixture")
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--trace", help="append batching samples through TraceWriter")
    args = ap.parse_args()

    try:
        transport = LiveTransport()
    except RuntimeError as e:
        print(f"{e}\n\nThe spike is a live contract check; it has nothing to verify without "
              f"a key.", file=sys.stderr)
        return 2
    if args.record:
        transport = RecordingTransport(transport, FIXTURE)

    contract_check(transport)
    trace = TraceWriter(args.trace) if args.trace else None
    batching_curve(transport, repeats=args.repeats, trace=trace)
    if args.record:
        print(f"\nfixtures written to {FIXTURE}")
    if trace is not None:
        print(f"trace rows written to {trace.path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
