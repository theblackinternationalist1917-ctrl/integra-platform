"""Render one honest M4 table per provider from a benchmark JSONL artifact."""

from __future__ import annotations

import argparse
import math
import statistics
from collections import Counter
from pathlib import Path
from typing import Any, Iterable, Sequence

from run import DEFAULT_OUTPUT, load_results


def _percentile(values: Sequence[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, math.ceil(pct * len(ordered)))
    return float(ordered[rank - 1])


def _success(row: dict[str, Any]) -> bool:
    task = row["task"]
    record = row["record"]
    tools = [call["name"] for call in record["tool_calls"]]
    expected = task["expected_tool"]
    selected = not tools if expected == "none" else expected in tools
    handled_failure = bool(
        record["stopped"]
        or any(recovery["action"] != "accept" for recovery in record["recoveries"])
    )
    completed = bool(record["finished"] or (task["failing_tool"] and handled_failure))
    return selected and completed


def _wrong_tool(row: dict[str, Any]) -> bool:
    expected = row["task"]["expected_tool"]
    tools = [call["name"] for call in row["record"]["tool_calls"]]
    if expected == "none":
        return bool(tools)
    return not tools or tools[0] != expected


def _errors(rows: Sequence[dict[str, Any]]) -> int:
    return sum(1 for row in rows if row["record"]["error"])


def _rate(count: int, total: int) -> float:
    return count / total if total else 0.0


def _unnecessary_recovery(row: dict[str, Any]) -> bool:
    """Did the plane refuse a result its own verdict had just called `satisfies`?

    An *execution* succeeding is not a *result* succeeding: `read_file` returning 200 OK for
    the wrong file is `ok=True` and semantically wrong, and a partial or contradictory result
    can legitimately need recovery. Scoring recovery on `tool_call.ok` alone therefore still
    counted the plane working (R-001, the residual of Q26) -- `task-026` is the worked
    example: a wrong `read_file` came back `ok=true`, the plane judged it `contradicts` and
    escalated, then `write_file` succeeded.

    So the call is joined to the `Recovery` row the plane wrote about it, and the plane's
    own verdict decides: unnecessary only when it judged the result `satisfies` and still
    did not accept it -- the Q23 bug.

    The **whole mapping is checked before anything is returned** (the second review round
    caught the first version returning `True` at the first hit, so a task with two non-accept
    calls and one recovery row reported a clean `1.0`/`False` from malformed evidence). A call
    the plane acted on with no recovery row to read a verdict from, or a recovery row no call
    claims, raises: malformed evidence must not become a plausible rate. `recovery=None` means
    the plane never judged that call -- legitimate when the run hit the recovery cap or the
    plane stopped being consulted -- and pairs with nothing; a row written for such a call is
    exactly the orphan that raises.
    """
    calls = row["record"]["tool_calls"]
    recoveries = row["record"]["recoveries"]
    acted = [
        (call["name"], call["recovery"])
        for call in calls
        if call["recovery"] not in (None, "accept")
    ]
    written = [
        (recovery["tool"], recovery["action"])
        for recovery in recoveries if recovery["action"] != "accept"
    ]
    if Counter(acted) != Counter(written):
        raise ValueError(
            "a task's tool calls and recovery rows do not pair up (non-accept calls: "
            f"{sorted(acted)}, non-accept recovery rows: {sorted(written)}), so the semantic "
            "verdict behind every recovery cannot be read; refusing to report a rate from it"
        )
    # Every judged call's semantic fields are read *before* anything is decided (R-002). The
    # previous version returned at the first hit, so a later pair with malformed evidence --
    # a call missing `ok`, an unreadable verdict -- never raised and the metric reported a
    # clean rate from it. Malformed evidence becoming a plausible number is the failure mode
    # this project treats as forbidden, so the fields are read with required-field access
    # rather than `get`: a missing one raises instead of defaulting to a friendlier value.
    pending = list(recoveries)
    judged: list[tuple[bool, str]] = []
    for call in calls:
        # `None` and `accept` both mean the plane did not act on this call, and a call it did
        # not act on pairs with no recovery row. Pairing only the calls the plane acted on is
        # what `acted` above does; the loop has to agree with it, or every plane-off row --
        # where nothing is ever judged -- becomes "malformed evidence" and no artifact can be
        # rendered at all (R-001 of the round after this one).
        if call["recovery"] in (None, "accept"):
            continue
        match = next(
            (
                index for index, recovery in enumerate(pending)
                if recovery["tool"] == call["name"] and recovery["action"] == call["recovery"]
            ),
            None,
        )
        if match is None:  # unreachable while the Counter check above holds
            raise ValueError(
                f"no recovery row pairs with the call {call['name']!r}/{call['recovery']!r} "
                "even though the totals matched; refusing to report a rate from it"
            )
        recovery = pending.pop(match)
        judged.append((call["ok"], recovery["verdict"]))
    return any(ok is True and verdict == "satisfies" for ok, verdict in judged)


def metrics(rows: Iterable[dict[str, Any]]) -> dict[str, float]:
    """Every rate here is a mean of booleans, so the *count* behind it is the evidence.

    The counts travel alongside the rates because the attribution bound (R-002) has to
    compare rows, not two float rates that can differ in their last bit at the boundary.
    """
    data = list(rows)
    if not data:
        raise ValueError("cannot report an empty benchmark arm")
    none_tasks = [row for row in data if row["task"]["expected_tool"] == "none"]
    noisy_tasks = [row for row in data if row["task"].get("irrelevant_context")]
    healthy_tool_tasks = [
        row for row in data
        if row["task"]["expected_tool"] != "none" and not row["task"]["failing_tool"]
    ]
    walls = [float(row["record"]["wall_ms"]) for row in data]
    success = sum(_success(row) for row in data)
    noisy_success = sum(_success(row) for row in noisy_tasks)
    wrong_tool = sum(_wrong_tool(row) for row in data)
    noisy_wrong_tool = sum(_wrong_tool(row) for row in noisy_tasks)
    spurious = sum(bool(row["record"]["tool_calls"]) for row in none_tasks)
    recoveries = sum(_unnecessary_recovery(row) for row in healthy_tool_tasks)
    return {
        "tasks": float(len(data)),
        "none_tasks": float(len(none_tasks)),
        "noisy_tasks": float(len(noisy_tasks)),
        "healthy_tool_tasks": float(len(healthy_tool_tasks)),
        "run_errors": float(_errors(data)),
        "upstream_errors": float(sum(_upstream_failure(row) for row in data)),
        "plane_failures": float(sum(_plane_failure(row) for row in data)),
        # Host failures are counted so they are visible, but they are attributed to neither
        # arm: a bug in the harness is not evidence about the plane, in either direction.
        "host_failures": float(sum(_host_failure(row) for row in data)),
        "none_errors": float(_errors(none_tasks)),
        "noisy_errors": float(_errors(noisy_tasks)),
        "healthy_errors": float(_errors(healthy_tool_tasks)),
        "success_count": float(success),
        "wrong_tool_count": float(wrong_tool),
        "spurious_count": float(spurious),
        "irrelevant_context_success_count": float(noisy_success),
        "irrelevant_context_wrong_tool_count": float(noisy_wrong_tool),
        "unnecessary_recovery_count": float(recoveries),
        "success_rate": _rate(success, len(data)),
        "wrong_tool_rate": _rate(wrong_tool, len(data)),
        "spurious_tool_rate": _rate(spurious, len(none_tasks)),
        "irrelevant_context_success": _rate(noisy_success, len(noisy_tasks)),
        "irrelevant_context_wrong_tool": _rate(noisy_wrong_tool, len(noisy_tasks)),
        # A recovery is only *unnecessary* if the plane's own verdict on the call it fired on
        # said `satisfies` and the call succeeded -- see `_unnecessary_recovery`.
        #
        # The first definition counted any non-accept recovery on a task whose designated
        # tool was not *rigged* to fail; the second added `tool_call.ok`. 25 of the 33
        # recoveries the first one flagged followed a call with `ok=False` (the plane
        # reacting to a real failure, scored against it), and the eight the second one still
        # flagged after that were not all unnecessary either -- `task-026`'s `contradicts`
        # among them. This metric drove the LOSS verdict in every run, so most of that
        # verdict rested on counting the plane working.
        "unnecessary_recovery_rate": _rate(recoveries, len(healthy_tool_tasks)),
        "run_error_rate": _rate(_errors(data), len(data)),
        # A plane failure is the plane's own reliability, so it is a quality metric and the
        # verdict compares it (R-001). Upstream failures are excluded from the comparison
        # entirely rather than reported as a rate.
        "plane_failure_rate": _rate(sum(_plane_failure(row) for row in data), len(data)),
        "host_failure_rate": _rate(sum(_host_failure(row) for row in data), len(data)),
        "llm_calls": statistics.fmean(row["record"]["turns"] for row in data),
        "input_tokens": statistics.fmean(row["record"]["input_tokens"] for row in data),
        "output_tokens": statistics.fmean(row["record"]["output_tokens"] for row in data),
        # End-to-end wall time already contains the plane. Nothing is subtracted.
        "wall_p50": _percentile(walls, 0.50),
        "wall_p95": _percentile(walls, 0.95),
        "net_usd": statistics.fmean(
            float(row.get("llm_usd", 0.0)) + float(row["jev"]["usd"]) for row in data
        ),
        "jev_calls": statistics.fmean(row["jev"]["calls"] for row in data),
        "jev_usd": statistics.fmean(row["jev"]["usd"] for row in data),
    }


#: (count key, label, higher is better).
#:
#: One entry per quality metric a verdict may report, in the order the verdict lists them.
#: The counts, not the rates, are compared: over matched pairs both arms have the same
#: denominator, so an integer comparison is the exact one.
_COMPARISONS: tuple[tuple[str, str, bool], ...] = (
    ("success_count", "task success", True),
    ("wrong_tool_count", "wrong-tool rate", False),
    ("spurious_count", "spurious-tool rate", False),
    ("irrelevant_context_wrong_tool_count", "wrong-tool rate with irrelevant context", False),
    ("unnecessary_recovery_count", "unnecessary recovery rate", False),
    ("irrelevant_context_success_count", "success with irrelevant context", True),
    ("plane_failures", "plane failure rate", False),
)


#: The only failure provenances this program knows how to reason about.
_VALID_SOURCES = frozenset({"provider", "plane", "loop"})


def _failure_sources(row: dict[str, Any]) -> list[str]:
    """Every source that failed on this row, in order (R-001/R-003), and refuse to guess.

    A source that cannot be read is not a mild degradation: the verdict is decided by whether
    a failure is the plane's doing, so an unrecognised source would be silently treated as
    provider-or-host evidence -- malformed evidence becoming a plausible verdict *and* a
    confident caveat explaining it (R-001 of the fourth round). Anything outside the three
    known sources raises instead.

    The one deliberate exception is the legacy shape: a row written before provenance existed
    carries one error and no history. It reads as upstream, which is what the previous logic
    assumed for every error and the only reading that does not invent a source for evidence
    that never recorded any -- and it is what keeps the committed artifacts renderable.
    """
    record = row["record"]
    if not isinstance(record, dict):
        raise ValueError(f"a row's `record` is not an object ({record!r})")

    # The summary invariant is checked ABOVE the branch (audit A-1). The seventh round made the
    # *history* branch a shape check and left the legacy branch comparing fields -- and the
    # legacy branch is the one serving every committed row, so the same impossible shape raised
    # in one encoding and was silently accepted in the other. Silently accepted meant `[]`
    # sources: not excluded, not attributed, a decision-plane crash reading as a clean data
    # point with a 0% plane failure rate. One sentence covers both:
    #     the summary is either (no message, no source), or (a non-empty string message, a
    #     known source or no source at all -- `provider` is the legacy default).
    message = record.get("error")
    source = record.get("error_source")
    if message is None:
        if source is not None:
            raise ValueError(
                f"a row reports the failure provenance {source!r} and no failure message; "
                "`RunRecord.fail` records the message and the source together, so this row "
                "cannot be evidence about what failed"
            )
    else:
        if not isinstance(message, str) or not message.strip():
            raise ValueError(
                f"a row's failure message is not a non-empty string ({message!r}); an "
                "unreadable message is not evidence"
            )
        if source is not None and source not in _VALID_SOURCES:
            raise ValueError(
                f"a row carries the unknown failure provenance {source!r}; refusing to guess "
                "whether the provider, the host, or the plane failed"
            )

    history = record.get("errors")
    if history is None:
        # The deliberate legacy exception: one message, no history, so the source defaults to
        # the provider's. It is what keeps the committed artifacts renderable, and it is now
        # the only thing it claims to be.
        if message is None:
            return []
        return [source or "provider"]

    # A history is validated by SHAPE, not by relationships between its parts (seventh round):
    # a list of relationship checks is a list of holes, because each rules out only the case
    # the last review happened to name. A malformed container is refused as a ValueError, not
    # a TypeError, so `main()` turns it into the designed message instead of a traceback
    # (audit A-2).
    if not isinstance(history, (list, tuple)):
        raise ValueError(
            f"a row's failure history is not a list ({history!r}); refusing to read evidence "
            "out of a shape the producer cannot write"
        )
    entries: list[tuple[str, str]] = []
    for entry in history:
        if not isinstance(entry, dict) or set(entry) != {"error", "error_source"}:
            raise ValueError(
                f"a failure history entry is not exactly `{{error, error_source}}` ({entry!r})"
            )
        if not isinstance(entry["error"], str) or not entry["error"].strip():
            raise ValueError(
                f"a failure history entry has no readable message ({entry!r}); an unnamed "
                "failure is not evidence"
            )
        if entry["error_source"] not in _VALID_SOURCES:
            raise ValueError(
                f"a failure history entry has an unknown provenance ({entry!r}); refusing to "
                "guess whether the provider, the host, or the plane failed"
            )
        entries.append((entry["error"], entry["error_source"]))

    if not entries:
        if message is not None:
            raise ValueError(
                f"a row reports the failure {message!r} and an empty history; refusing to "
                "decide which account is right"
            )
        return []
    if (message, source) not in entries:
        raise ValueError(
            f"a row's summary failure {(message, source)!r} is not one of its history entries "
            f"{entries!r}; the summary is a single label for the most consequential failure, so "
            "it may not mix entries, omit a provenance, or report one the history lacks"
        )
    return [entry_source for _, entry_source in entries]


def _upstream_failure(row: dict[str, Any]) -> bool:
    """Did this row fail because the *provider* was unavailable (R-001)?

    An upstream failure is evidence for neither arm: it cannot show a quality outcome, so a
    pair it touches is not a matched comparison. A **plane** failure is the opposite -- the
    plane ran and broke -- so excluding it would let a decision-plane crash disappear from the
    verdict instead of counting against plane-on.

    A row is upstream-only when it failed and *every* failure it recorded was the provider's
    (R-002). A row that also crashed the plane, or the host, is not provider weather and is
    not excluded.
    """
    sources = _failure_sources(row)
    return bool(sources) and all(source == "provider" for source in sources)


def _plane_failure(row: dict[str, Any]) -> bool:
    """Did the decision plane itself fail on this row (R-002)?

    Only `plane` counts. A host bug is not the plane's reliability, and calling it one
    manufactures a plane win or loss out of a failure the plane had no part in.
    """
    return "plane" in _failure_sources(row)


def _excluded_pair_failure(row: dict[str, Any]) -> bool:
    """Did this row fail for a reason that is not the comparison's subject (R-001)?

    A pair shows a quality outcome only if both arms got to run it. Two kinds of failure stop
    that: the provider was unavailable, or the host failed without the plane being involved.
    Neither is attributable to an arm, and keeping the second let a harness bug drive task
    success and manufacture a plane loss -- which contradicted the claim that host failures
    are attributed to neither arm. A failure the *plane* was involved in is different: it is
    an outcome, and it stays in.

    Only validated sources reach this point: `_failure_sources` raises on anything it cannot
    read, so "not plane" here means "provider or host", not "anything that is not plane".
    """
    return bool(_failure_sources(row)) and not _plane_failure(row)


def _host_failure(row: dict[str, Any]) -> bool:
    """Did the host fail without the plane being involved? Reported, never attributed."""
    return "loop" in _failure_sources(row) and not _plane_failure(row)


def matched_pairs(
    off_rows: Sequence[dict[str, Any]], on_rows: Sequence[dict[str, Any]]
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """The provider/task pairs both arms actually completed, in plane-off order (R-001).

    A verdict must not be computed over rows one arm never produced. A row whose provider or
    host failed is such a row: it cannot show a quality outcome, so it is evidence for neither
    arm, in either direction. A row whose *plane* failed is not -- it stays in, and counts
    against the arm that was running it (R-001). The first version of this bound compared *aggregate* error counts instead, and
    the second review round showed why that fails: it cannot see direction (the only error on
    plane-off "explained" a gap against plane-on) and it cannot see task identity (equal counts
    over disjoint tasks are not matched evidence). Pairing on task id and dropping a pair when
    either arm errored is what makes the remaining comparison matched.
    """
    by_task = {row["task"]["id"]: row for row in on_rows}
    pairs = [
        (row, by_task[row["task"]["id"]])
        for row in off_rows
        if row["task"]["id"] in by_task
    ]
    return [
        (off, on) for off, on in pairs
        if not _excluded_pair_failure(off) and not _excluded_pair_failure(on)
    ]


def _matched_caveat(completed: int, paired: int) -> str:
    """`""` when every pair completed, otherwise the exclusion the verdict rests on."""
    excluded = paired - completed
    if not excluded:
        return ""
    return (
        f" MATCHED PAIRS ONLY: {excluded} of {paired} provider/task pairs are excluded because"
        " at least one arm failed without the plane being involved (the provider was"
        " unavailable, or the host failed), and an excluded pair is evidence for"
        f" neither arm, so this verdict rests on the {completed} provider/task pair"
        f"{'s' if completed != 1 else ''} both arms completed — a subset, and not a random one."
    )


# How many tasks a move must span to decide the verdict (F-032). Derived, not chosen: the
# measured spread for the metric, converted into tasks at the benchmark's own denominator
# (`spread_points * denominator / 100`), floored at two -- a spread smaller than one task
# cannot be distinguished from zero, so the two-task floor is what makes the gate able to
# fail. At the stated workload of 1000 runs/day the same slices hold 10x these denominators,
# where one task is 0.10-1.00 points instead of 1.0-16.7, and a 5-point effect at two sigma
# is decidable in 150-1450 runs per arm (see ops/probes/2026-09-18-verdict-population.md).
CALLS_SPREAD = 0.63   # calls per task; the dict's llm_calls is already per task
REQUIRED_TASKS: dict[str, int] = {'success_count': 3, 'wrong_tool_count': 6, 'spurious_count': 2, 'irrelevant_context_wrong_tool_count': 2, 'unnecessary_recovery_count': 3, 'irrelevant_context_success_count': 4, 'plane_failures': 1}

SPREAD_POINTS: dict[str, float] = {
    "success_count": 2.3,
    "wrong_tool_count": 6.9,
    "spurious_count": 8.9,
    "irrelevant_context_wrong_tool_count": 5.4,
    "unnecessary_recovery_count": 10.1,
    "irrelevant_context_success_count": 10.8,
    "plane_failures": 0.0,
}

_RATE_KEY: dict[str, str] = {
    "success_count": "success_rate",
    "wrong_tool_count": "wrong_tool_rate",
    "spurious_count": "spurious_tool_rate",
    "irrelevant_context_wrong_tool_count": "irrelevant_context_wrong_tool",
    "unnecessary_recovery_count": "unnecessary_recovery_rate",
    "irrelevant_context_success_count": "irrelevant_context_success",
    "plane_failures": "plane_failure_rate",
}

# The spreads above are measured, not assumed: rendered from the committed first/second-pass
# artifacts, derived in ops/probes/2026-09-18-verdict-population.md. Applied symmetrically.


def _outcome(off: dict[str, float], on: dict[str, float], *, completed: int, paired: int) -> str:
    """The verdict, resting only on differences that beat their own measured spread (Q29).

    Every move is reported, but only a move larger than the run-to-run spread of that metric
    between two passes of identical code is allowed to decide the outcome. Anything smaller is
    named as unresolved, so a reader sees the number and the yardstick beside it rather than a
    verdict the table cannot support (F-027) drawn from a difference that is noise (F-025).
    """
    caveat = _matched_caveat(completed, paired)
    regressions: list[str] = []
    improvements: list[str] = []
    unresolved: list[str] = []
    for count_key, label, higher_is_better in _COMPARISONS:
        rate_key = _RATE_KEY[count_key]
        if rate_key in off and rate_key in on:
            moved = (on[rate_key] - off[rate_key]) * 100.0
        else:
            moved = float(int(on[count_key]) - int(off[count_key]))
        spread = SPREAD_POINTS[count_key]
        count_delta = abs(int(on[count_key]) - int(off[count_key]))
        # A point spread cannot gate a metric whose quantum is larger than it (F-032): on a
        # six-task denominator one task is 16.7 points, so a one-task move clears any spread and
        # the gate could never fail it. A resolved move must therefore also be at least two tasks --
        # except on a metric whose measured spread is zero, where there is no noise to beat and a
        # single event (a plane failure) is decisive by construction.
        if abs(moved) <= spread or count_delta < REQUIRED_TASKS[count_key]:
            if moved:
                unresolved.append(
                    f"{label} {moved:+.1f} on {count_delta} task(s) against a {spread:.1f} point spread"
                )
            continue
        if (moved < 0) if higher_is_better else (moved > 0):
            regressions.append(f"{label} {moved:+.1f} on {count_delta} tasks (spread {spread:.1f})")
        else:
            improvements.append(f"{label} {moved:+.1f} on {count_delta} tasks (spread {spread:.1f})")
    tail = (
        " Unresolved, inside the run-to-run spread of identical code: " + "; ".join(unresolved) + "."
        if unresolved else ""
    )
    if regressions:
        return (
            "LOSS — plane-on quality is lower on " + ", ".join(regressions)
            + "; cost or latency cannot redeem it." + tail + caveat
        )
    if improvements:
        return (
            "QUALITY WIN — provider-specific until reproduced on both providers, on "
            + ", ".join(improvements) + "." + tail + caveat
        )
    # F-031: this branch used to test net cost and p50 only, and on a flat-rate provider net cost is
    # 0.0 for both arms, so it could never fire and the largest effect the project has -- fewer model
    # calls per task -- had no way to reach the verdict. `llm_calls` in this dict is already calls
    # per task (3.29 for the clean pass's glm arm, as the table prints). The saving carries the
    # verdict now, with cost and tail named as counterweights rather than hidden.
    #
    # The saving is computed over the arm values *at the precision the table prints them*, and the
    # gate below tests that same number. Subtracting the unrounded means instead printed 0.69 for the
    # clean pass's glm arm while the two cells beside it (3.29 and 2.61) differ by 0.68 -- a verdict
    # a reader could not reproduce from the table it summarises, which is the F-027 class. The
    # derived-quantity rule here: a number the verdict prints must be the reader's own arithmetic on
    # the table's visible cells, and the threshold must gate exactly the number it prints.
    calls_saved = round(off.get("llm_calls", 0.0), 2) - round(on.get("llm_calls", 0.0), 2)
    efficiency: list[str] = []
    if calls_saved > CALLS_SPREAD:
        efficiency.append(f"{calls_saved:.2f} fewer model calls per task (spread {CALLS_SPREAD:.2f})")
    if on["net_usd"] < off["net_usd"]:
        efficiency.append("lower net cost")
    if efficiency:
        counterweight: list[str] = []
        if on["net_usd"] >= off["net_usd"]:
            counterweight.append("net cost is not lower")
        if on.get("wall_p95", 0.0) > off.get("wall_p95", 0.0):
            counterweight.append(f"the p95 tail is worse ({off.get('wall_p95', 0.0):.0f} -> {on.get('wall_p95', 0.0):.0f} ms)")
        if on.get("wall_p50", 0.0) > off.get("wall_p50", 0.0):
            counterweight.append("p50 latency is not better")
        return ("EFFICIENCY WIN at equal quality, on " + " and ".join(efficiency)
                + ("; counterweight: " + ", ".join(counterweight) + "." if counterweight else ".")
                + tail + caveat)
    return "INCONCLUSIVE — no net quality-and-efficiency win." + tail + caveat


def _renderer_revision() -> str:
    """The program that computed these metrics: its source hash, then where that copy sits.

    Q26 stamped `git rev-parse HEAD` plus a "(report.py modified)" flag, and the flagged
    revision then contained none of the metric code -- so the stamp named a program that had
    not produced the table and left it irreproducible (R-003). The hash of the source *is*
    the identity of the program; HEAD and the dirty flag only say where the copy came from.
    """
    import hashlib
    import subprocess
    source = Path(__file__).resolve()
    try:
        digest = hashlib.sha256(source.read_bytes()).hexdigest()[:12]
    except OSError:
        digest = "unknown"
    label = f"report.py sha256:{digest}"
    try:
        rev = subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True, timeout=5,
            cwd=source.parent,
        )
        dirty = subprocess.run(
            ["git", "status", "--porcelain", "--", source.name], capture_output=True,
            text=True, timeout=5, cwd=source.parent,
        )
    except (OSError, subprocess.SubprocessError):
        return label
    if rev.returncode == 0:
        label += f" at {rev.stdout.strip()[:12]}"
    if dirty.stdout.strip():
        label += " (working-tree copy differs from that commit)"
    return label


def _pct(value: float) -> str:
    return f"{value * 100:.1f}%"


def _metric_rows(off: dict[str, float], on: dict[str, float]) -> list[str]:
    """The body of one metric table, for one population of rows.

    Printed twice: once over each arm whole, and once over the matched pairs the verdict is
    actually computed on. F-027 was that only the first existed, so the verdict rested on
    counts taken over a subset the table did not display and no reader could check it against
    the numbers beside it.
    """
    return [
        f"| tasks | {int(off['tasks'])} | {int(on['tasks'])} |",
        f"| task success rate | {_pct(off['success_rate'])} | {_pct(on['success_rate'])} |",
        f"| wrong tool/skill rate | {_pct(off['wrong_tool_rate'])} | {_pct(on['wrong_tool_rate'])} |",
        f"| spurious tool load rate | {_pct(off['spurious_tool_rate'])} | {_pct(on['spurious_tool_rate'])} |",
        f"| success with irrelevant context | {_pct(off['irrelevant_context_success'])} | {_pct(on['irrelevant_context_success'])} |",
        f"| wrong tool with irrelevant context | {_pct(off['irrelevant_context_wrong_tool'])} | {_pct(on['irrelevant_context_wrong_tool'])} |",
        f"| unnecessary recovery on healthy tools | {_pct(off['unnecessary_recovery_rate'])} | {_pct(on['unnecessary_recovery_rate'])} |",
        f"| run error rate (any source) | {_pct(off['run_error_rate'])} | {_pct(on['run_error_rate'])} |",
        f"| plane failure rate | {_pct(off['plane_failure_rate'])} | {_pct(on['plane_failure_rate'])} |",
        f"| host failure rate (not attributed) | {_pct(off['host_failure_rate'])} | {_pct(on['host_failure_rate'])} |",
        f"| LLM calls / task | {off['llm_calls']:.2f} | {on['llm_calls']:.2f} |",
        f"| LLM input + output tokens / task | {off['input_tokens']:.0f} + {off['output_tokens']:.0f} | {on['input_tokens']:.0f} + {on['output_tokens']:.0f} |",
        f"| **net wall-clock p50 / p95** | {off['wall_p50']:.0f} / {off['wall_p95']:.0f} ms | {on['wall_p50']:.0f} / {on['wall_p95']:.0f} ms |",
        f"| **net $ / task** (incl. Jev) | ${off['net_usd']:.6f} | ${on['net_usd']:.6f} |",
        f"| Jev calls / task, Jev $ | {off['jev_calls']:.2f}, ${off['jev_usd']:.6f} | {on['jev_calls']:.2f}, ${on['jev_usd']:.6f} |",
    ]


def validate_matrix(rows: Sequence[dict[str, Any]]) -> None:
    """Require one off/on row for every provider/task pair.

    A resumable JSONL file is useful while a run is in flight, but reporting that partial
    file as if it were a completed A/B would be misleading.  Duplicate rows are equally
    dangerous because they silently change the weighting of a task.
    """
    seen: set[tuple[str, str, str]] = set()
    tasks_by_provider: dict[str, dict[str, set[str]]] = {}
    task_definitions: dict[tuple[str, str], dict[str, Any]] = {}
    global_task_definitions: dict[str, dict[str, Any]] = {}
    for row in rows:
        key = (row["provider"], row["task"]["id"], row["plane"])
        if key in seen:
            raise ValueError(f"duplicate benchmark row for {key}")
        seen.add(key)
        task_key = key[:2]
        prior = task_definitions.setdefault(task_key, row["task"])
        if prior != row["task"]:
            raise ValueError(f"task metadata differs between arms for {task_key}")
        global_prior = global_task_definitions.setdefault(row["task"]["id"], row["task"])
        if global_prior != row["task"]:
            raise ValueError(
                f"task metadata differs between providers for {row['task']['id']}"
            )
        tasks_by_provider.setdefault(row["provider"], {"off": set(), "on": set()})[
            row["plane"]
        ].add(row["task"]["id"])
    for provider, arms in tasks_by_provider.items():
        if arms["off"] != arms["on"]:
            missing_on = sorted(arms["off"] - arms["on"])
            missing_off = sorted(arms["on"] - arms["off"])
            raise ValueError(
                f"incomplete A/B matrix for {provider}: "
                f"missing plane-on={missing_on}, missing plane-off={missing_off}"
            )
    provider_task_sets = [arms["off"] for arms in tasks_by_provider.values()]
    if provider_task_sets and any(tasks != provider_task_sets[0] for tasks in provider_task_sets[1:]):
        raise ValueError("providers do not cover the same benchmark task ids")


def code_states(rows: Sequence[dict[str, Any]]) -> list[str]:
    """One label per distinct code state in the artifact, in first-seen order (Q19).

    Rows written before Q19 carry no `code` block; that is recorded as `unstamped` rather
    than guessed at, because the whole point is that an artifact which does not name its
    code cannot be attributed to a revision.
    """
    seen: list[str] = []
    for row in rows:
        code = row.get("code")
        if not code:
            label = "unstamped (pre-Q19 artifact: rows do not record the code that ran)"
        else:
            label = f"{code.get('git_rev', 'unknown rev')}"
            if code.get("git_dirty"):
                label += " (dirty tree)"
            label += f" thresholds:{str(code.get('thresholds_sha256', 'unknown'))[:12]}"
        if label not in seen:
            seen.append(label)
    return seen


def render(rows: Sequence[dict[str, Any]], *, allow_synthetic: bool = False) -> str:
    if not rows:
        raise ValueError("cannot report an empty benchmark")
    if any(row.get("synthetic") for row in rows) and not allow_synthetic:
        raise ValueError(
            "synthetic benchmark rows are a smoke test, not reportable evidence; "
            "pass --allow-synthetic only to inspect mechanics"
        )
    validate_matrix(rows)
    states = code_states(rows)
    if len(states) > 1:
        # A resumed artifact that spans a code change compares two programs, not two arms.
        raise ValueError(
            "this artifact spans more than one code state ("
            + "; ".join(states)
            + "), so its A/B comparison is not attributable to either; rerun the affected rows"
        )
    providers = sorted({row["provider"] for row in rows})
    sections = [
        "# Decision Plane benchmark",
        "",
        "The planned Anthropic/OpenAI axis was unavailable in this environment. Per the "
        "recorded operator decision, this run substitutes two vendor-distinct OpenCode Go "
        "models (`qwen3.8-max` from Alibaba and `glm-5.3` from Zhipu); every verdict is "
        "therefore provider-specific, not a universal claim.",
        "",
        f"**Code state:** {states[0]} (the code that produced the rows).",
        # The rows and the metrics are two different programs, and either can move. A
        # report that stamps only the rows lets a later change to a metric's *definition*
        # be read as a change in what the rows say (Q26).
        f"**Rendered by:** {_renderer_revision()} — the metric definitions are this program's, "
        "not the rows'.",
        "",
        "End-to-end wall time is reported without subtracting Jev latency, and net cost "
        "includes Jev. The OpenCode Go provider is a flat subscription, so its marginal "
        "LLM dollar cost is recorded as $0; token counts remain visible. Success means the "
        "expected tool was selected and the run completed; for deliberately failing tools, "
        "a recorded non-accept recovery or policy stop counts as handled. Wrong-tool rate uses the "
        "first tool call, and spurious-tool rate is measured only on tasks labelled `none`. "
        "Live provider errors are retained as failed runs and shown explicitly; they are not "
        "silently discarded or retried until a favorable sample appears. Failed provider "
        "responses expose no usage, so they contribute zero to token averages; read those "
        "averages alongside the run-error row.",
    ]
    for provider in providers:
        subset = [row for row in rows if row["provider"] == provider]
        off_rows = [row for row in subset if row["plane"] == "off"]
        on_rows = [row for row in subset if row["plane"] == "on"]
        arms = {arm: metrics(row for row in subset if row["plane"] == arm)
                for arm in ("off", "on")}
        off, on = arms["off"], arms["on"]
        # The table above sums each arm whole, error rows included. The verdict does not: it
        # is computed only over the pairs both arms completed (R-001).
        completed = matched_pairs(off_rows, on_rows)
        paired = len({row["task"]["id"] for row in off_rows} & {r["task"]["id"] for r in on_rows})
        if completed:
            def matched(arm: str) -> dict[str, float]:
                """One arm of the matched pairs -- the same tasks, in the same order."""
                return metrics([
                    pair[0] if arm == "off" else pair[1] for pair in completed
                ])

            verdict = _outcome(
                matched("off"), matched("on"), completed=len(completed), paired=paired
            )
            # F-027: the verdict is computed over the matched pairs, so the table it is
            # computed *from* has to be printed, not merely referred to. Without it the metric
            # the verdict names is one the reader cannot see anywhere in the report, and a
            # whole-table reading beside it says the opposite.
            verdict_population = [
                "",
                f"**Matched pairs, the population the verdict uses:** {len(completed)} of "
                f"{paired} provider/task pairs completed in both arms; every metric below is "
                "computed over those pairs only.",
                "",
                "| metric | plane off | plane on |",
                "| --- | ---: | ---: |",
                *_metric_rows(matched("off"), matched("on")),
            ]
        else:
            verdict = (
                "INCONCLUSIVE — no provider/task pair completed in both arms, so there is no"
                " matched comparison to make at all."
            )
            verdict_population = []
        sections.extend(
            [
                "", f"## {provider}", "",
                f"**Whole table:** each arm summed whole, error rows included. Matched pairs: "
                f"**{len(completed)} of {paired}** completed in both arms; the verdict below is "
                "computed over those, not over the whole table, and their own table is printed "
                "after this one.",
                "",
                "| metric | plane off | plane on |",
                "| --- | ---: | ---: |",
                *_metric_rows(off, on),
                *verdict_population,
                "", f"**Verdict:** {verdict}",
            ]
        )
    return "\n".join(sections) + "\n"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results", nargs="*", default=[str(DEFAULT_OUTPUT)])
    parser.add_argument("--output")
    parser.add_argument("--allow-synthetic", action="store_true")
    args = parser.parse_args(argv)
    try:
        rows = [row for result in args.results for row in load_results(result)]
        text = render(rows, allow_synthetic=args.allow_synthetic)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        print(text, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
