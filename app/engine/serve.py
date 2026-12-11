#!/usr/bin/env python3
"""serve.py — the decision plane as a subprocess: one JSON line in, one JSON line out.

    python serve.py                                    # live, if TYPESAFE_API_KEY is set
    python serve.py --transport replay --fixture tests/fixtures/vault.json
    python serve.py --events vault_turn,before_write --trace traces/serve.jsonl

The wire shape is `decision_plane.wire`, which is also what the conformance test parses
with — run that test before changing anything here.

Three properties, each of them somebody's bad afternoon:

* **One line, one answer, in order, flushed.** A host that pipelines requests gets answers
  back in the order it sent them, correlated by `id`. Nothing is buffered until exit.
* **A bad line is a line.** A malformed request, an unregistered event, a refusal from the
  provider or from the budget guard all come back as `ok: false` and the loop keeps
  reading. The plane dying must not be the same event as the plane refusing.
* **Nothing is read from the environment except the key.** No config file, no argv secrets.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from decision_plane import (  # noqa: E402
    POLICY_FACTORIES,
    FakeTransport,
    LiveTransport,
    ReplayTransport,
    TraceWriter,
    plane_with,
    wire,
)


def build_transport(args):
    if args.transport == "replay":
        if not args.fixture:
            raise SystemExit("--transport replay needs --fixture")
        return ReplayTransport(args.fixture)
    if args.transport == "fake":
        return FakeTransport(seed=args.seed)
    if args.transport == "openai":
        # The substituted backend. It declares `unmeasured`, and that label rides onto every
        # answer this server sends, so a host cannot mistake its verdict for the one the
        # thresholds were fitted on.
        from decision_plane.backends import OpenAICompatTransport

        return OpenAICompatTransport(model=args.model, base_url=args.base_url)
    return LiveTransport()


def serve(plane, reader, writer) -> int:
    """The loop. One request line in, one answer line out, until the input ends."""
    for line in reader:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req_id, event, state = wire.parse_request(line)
            evaluation = plane.evaluate(event, state)
            answer = wire.response(
                req_id=req_id,
                event=event,
                decisions=evaluation.decisions,
                batch=wire.batch_to_dict(evaluation.batch),
            )
        except wire.ProtocolError as exc:
            answer = wire.error(
                req_id=wire.salvage_id(line), error_type="ProtocolError", message=str(exc)
            )
        except Exception as exc:  # a refusal is an answer; the server keeps serving
            answer = wire.error(
                req_id=req_id or wire.salvage_id(line),
                error_type=type(exc).__name__,
                message=str(exc),
            )
        writer.write(wire.encode(answer) + "\n")
        writer.flush()
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description="serve the decision plane over stdio: one JSON line in, one out"
    )
    ap.add_argument("--transport", choices=["live", "replay", "fake", "openai"], default="live")
    ap.add_argument("--fixture", help="fixture journal, for --transport replay")
    ap.add_argument("--model", help="model id, for --transport openai")
    ap.add_argument("--base-url", help="OpenAI-compatible base URL, for --transport openai")
    ap.add_argument("--seed", default="", help="FakeTransport seed")
    ap.add_argument(
        "--events",
        default=",".join(POLICY_FACTORIES),
        help=f"comma-separated events to serve (default: all of {', '.join(POLICY_FACTORIES)})",
    )
    ap.add_argument("--trace", help="append one TraceWriter JSONL row per call")
    args = ap.parse_args()

    events = [e.strip() for e in args.events.split(",") if e.strip()]
    plane = plane_with(
        build_transport(args),
        events=events,
        on_trace=TraceWriter(args.trace) if args.trace else None,
    )
    return serve(plane, sys.stdin, sys.stdout)


if __name__ == "__main__":
    raise SystemExit(main())
