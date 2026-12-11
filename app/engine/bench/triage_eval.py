"""M0 risk gate: does *normalized* failure state give useful routing signal?

Use case 6 is the one part of the plane with no published TypeSafe precedent. The question
is deliberately not "can Jev read a stack trace" — it should never be asked to. Code
normalizes first (`digest()` -> a FailureEvent of named fields), and Jev is asked only what
those facts imply for what to do next. What this gate settles is whether that *judgment of
significance* beats what pattern matching alone can decide.

The bar is unkind on purpose. The baseline is not "do nothing" — it is the ~40 lines of
regex a competent engineer writes in an afternoon, which is genuinely good at the easy
cases. Jev has to earn its place against that, and the corpus is weighted with near-miss
pairs (two 404s meaning different things, a timeout that will never succeed on retry, a
grep that "failed" by finding nothing) where surface patterns and meaning come apart.

If the significance judgments do not beat the baseline on recovery routing, semantic
failure triage gets cut from the MVP and the plan says so.

    python -m bench.triage_eval            # live if TYPESAFE_API_KEY is set
    python -m bench.triage_eval --replay   # from fixtures, no key needed
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from decision_plane import (  # noqa: E402
    TOOL_RESULT,
    DecisionPlane,
    FakeTransport,
    ReplayTransport,
    TraceWriter,
    project_tool_result,
    tool_result_policy,
)
from decision_plane.specs.post_tool import digest  # noqa: E402
from decision_plane.transport import LiveTransport, RecordingTransport  # noqa: E402

from triage_cases import CASES  # noqa: E402
from triage_holdout import HOLDOUT  # noqa: E402

FIXTURES = {
    "dev": Path(__file__).parent.parent / "tests" / "fixtures" / "triage.json",
    "holdout": Path(__file__).parent.parent / "tests" / "fixtures" / "triage_holdout.json",
}


# --- the baseline a sensible engineer writes without a model -------------------------

_RULES: list[tuple[str, str, str]] = [
    # (regex, class, recovery)
    (r"\b429\b|rate.?limit|retry-after", "transient", "retry_same"),
    (r"\b50[23]\b|Bad Gateway|connection (?:reset|closed)|ReadTimeout|timed out", "transient", "retry_same"),
    (r"\b401\b|\b403\b|Unauthorized|Forbidden|PermissionError|Permission denied|Bad credentials", "not_permitted", "ask_user"),
    (r"is not set|missing \d+ required|Specify one|required argument", "missing_input", "ask_user"),
    (r"No space left|Killed|ScannerError|migration", "upstream_broken", "escalate_model"),
    (r"UnicodeDecodeError|IsADirectoryError|does not exist.*relation|was removed", "wrong_tool", "different_tool"),
    (r"FileNotFoundError|No such file|unrecognized option|SyntaxError|UndefinedColumn|ValidationError|\b404\b", "bad_arguments", "retry_new_args"),
    (r"\(0 rows\)|\"total\": 0|results\": \[\]", "found_nothing", "abort"),
]


def baseline(case) -> tuple[str, str]:
    text = f"{case.stdout}\n{case.stderr}"
    for pattern, klass, recovery in _RULES:
        if re.search(pattern, text, re.IGNORECASE):
            return klass, recovery
    # grep-style: exit 1 with no output at all means no match
    if case.exit_code == 1 and not text.strip():
        return "found_nothing", "abort"
    if case.exit_code == 0:
        return "found_nothing", "abort"
    return "upstream_broken", "escalate_model"


# --- scoring -------------------------------------------------------------------------


def score(rows: list[dict], key_class: str, key_rec: str) -> dict:
    n = len(rows)
    exact_class = sum(r[key_class] == r["expect_class"] for r in rows)
    exact_rec = sum(r[key_rec] == r["expect_recovery"] for r in rows)
    ok_rec = sum(
        r[key_rec] == r["expect_recovery"] or r[key_rec] in r["also_ok"] for r in rows
    )
    return {
        "class": exact_class / n,
        "recovery": exact_rec / n,
        "recovery_acceptable": ok_rec / n,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--replay", action="store_true", help="use fixtures, no API key")
    ap.add_argument("--record", action="store_true", help="live, and write fixtures")
    ap.add_argument("--set", choices=["dev", "holdout"], default="holdout",
                    help="dev is contaminated (thresholds and regexes were fitted on it); "
                         "holdout decides the gate")
    ap.add_argument("--trace", help="append one TraceWriter JSONL row per live/replayed call")
    args = ap.parse_args()

    cases = CASES if args.set == "dev" else HOLDOUT
    FIXTURE = FIXTURES[args.set]

    if args.replay:
        if not FIXTURE.exists():
            print(f"no fixture at {FIXTURE}; run with --record first", file=sys.stderr)
            return 2
        transport = ReplayTransport(FIXTURE)
        mode = "replay"
    else:
        try:
            live = LiveTransport()
            transport = RecordingTransport(live, FIXTURE) if args.record else live
            mode = "live" + (" +record" if args.record else "")
        except RuntimeError as e:
            print(f"!! {e}\n!! falling back to FakeTransport — results below are SYNTHETIC "
                  f"and must not be reported.\n", file=sys.stderr)
            transport = FakeTransport(seed="triage")
            mode = "SYNTHETIC"

    sink = TraceWriter(args.trace) if args.trace else None
    plane = DecisionPlane(transport, on_trace=sink).register(tool_result_policy())
    rows: list[dict] = []
    for c in cases:
        d = digest(c.stdout, c.stderr, exit_code=c.exit_code)
        ev = plane.evaluate(
            TOOL_RESULT,
            project_tool_result(intent=c.intent, tool=c.tool, args=c.args, result=d),
        )
        dec = ev.only
        b_class, b_rec = baseline(c)
        rows.append(
            {
                "id": c.id,
                "expect_class": c.expect_class,
                "expect_recovery": c.expect_recovery,
                "also_ok": c.also_ok,
                # The failure questions are only read when `satisfies` says error. A case
                # the plane never treats as an error is scored as a miss, not skipped.
                "jev_class": dec.failure_class or "(not-an-error)",
                "jev_recovery": dec.action,
                "verdict": dec.verdict,
                "disputed": dec.disputed,
                "base_class": b_class,
                "base_recovery": b_rec,
                "latency_ms": ev.batch.latency_ms,
                "usd": ev.batch.usd,
            }
        )

    jev = score(rows, "jev_class", "jev_recovery")
    base = score(rows, "base_class", "base_recovery")

    banner = ("DEV SET — contaminated: thresholds and regexes were both fitted here"
              if args.set == "dev" else
              "HELD-OUT SET — neither thresholds nor regexes were fitted here")
    print(f"\nFailure triage on normalized state — {len(rows)} cases   [mode: {mode}]")
    print(f"{banner}\n")
    print(f"{'':<26}{'regex baseline':>16}{'jev':>10}{'delta':>9}")
    for label, k in (("recovery (acceptable)", "recovery_acceptable"),
                     ("recovery (exact)", "recovery"),
                     ("failure class [diag]", "class")):
        d = jev[k] - base[k]
        print(f"{label:<26}{base[k]:>15.0%}{jev[k]:>10.0%}{d:>+9.0%}")

    misroutes = [r for r in rows
                 if r["jev_recovery"] != r["expect_recovery"] and r["jev_recovery"] not in r["also_ok"]]
    if misroutes:
        print(f"\nMisrouted ({len(misroutes)}) — these are the ones that matter:")
        for r in misroutes:
            print(f"  {r['id']:<28} wanted {r['expect_recovery']:<16} got {r['jev_recovery']:<16}"
                  f" (verdict={r['verdict']}, class={r['jev_class']})")

    confusion = Counter((r["expect_class"], r["jev_class"])
                        for r in rows if r["jev_class"] != r["expect_class"])
    if confusion:
        print("\nMost common class confusions [diagnostic only]:")
        for (want, got), n in confusion.most_common(5):
            print(f"  {want} -> {got}   x{n}")

    disputed = [r["id"] for r in rows if r["disputed"]]
    if disputed:
        print(f"\nTaxonomy and significance questions disagreed on {len(disputed)}: "
              f"{', '.join(disputed[:6])}{' ...' if len(disputed) > 6 else ''}")
        print("  (independent reads of one event; disagreement marks genuine ambiguity)")

    if mode not in ("replay", "SYNTHETIC"):
        lat = sorted(r["latency_ms"] for r in rows)
        print(f"\nlatency p50 {lat[len(lat)//2]:.0f} ms  p95 {lat[int(len(lat)*0.95)]:.0f} ms"
              f"   total ${sum(r['usd'] for r in rows):.4f} for {len(rows)} calls")
    if sink is not None:
        print(f"trace rows {sink.count} -> {sink.path}")

    if mode == "SYNTHETIC":
        print("\n** SYNTHETIC RUN — these numbers mean nothing. Set TYPESAFE_API_KEY. **")
        return 1

    # The gate is about routing, which is what the plane actually acts on. Class accuracy
    # is reported for diagnosis but does not decide anything.
    if args.set == "dev":
        print("\nNo gate verdict from the dev set — it cannot measure generalization.")
        return 0
    passed = jev["recovery_acceptable"] > base["recovery_acceptable"]
    print(
        f"\nGATE: {'PASS' if passed else 'FAIL'} — "
        + (
            "normalized failure state gives routing signal beyond pattern matching; keep it."
            if passed
            else "normalized failure state adds nothing over regexes; cut semantic triage "
                 "from the MVP and route failures by rules alone."
        )
    )
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
