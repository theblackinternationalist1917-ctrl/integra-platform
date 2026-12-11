"""Traces: one append-only row per call, and it has to round-trip.

The property under test is not "a file gets written". It is that a trace can stand behind
a claim later: the same fixture replayed twice leaves **two** rows (so a repeat-to-repeat
spread exists as an artifact rather than a memory), the `$` recorded is the batch's own
accounting, and the state hash is stable across processes.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from decision_plane import (
    TOOL_RESULT,
    DecisionPlane,
    FakeTransport,
    Policy,
    ReplayTransport,
    Trace,
    TraceWriter,
    project_turn_start,
    read_fixture,
    state_hash,
    to_jsonl,
    tool_result_policy,
    turn_start_policy,
)
from decision_plane.batch import USD_PER_INPUT_TOKEN
from decision_plane.trace import canonical, jsonable, read_jsonl

FIXTURES = Path(__file__).parent / "fixtures"
TRIAGE = FIXTURES / "triage.json"


def first_recorded_request(path: Path):
    """A (fingerprint, state, questions, model) lifted from a recorded fixture."""
    data = read_fixture(path)
    fp, entry = next(iter(data.items()))
    return fp, entry["request"]["state"], entry["request"]["questions"], entry["model"]


def replay_plane(path: Path, sink: TraceWriter) -> DecisionPlane:
    return DecisionPlane(ReplayTransport(path), on_trace=sink).register(tool_result_policy())


# --- the seam is filled ---------------------------------------------------------------


def test_a_replayed_fixture_records_a_trace_that_round_trips(tmp_path):
    fixture_fp, state, _questions, _model = first_recorded_request(TRIAGE)
    sink = TraceWriter(tmp_path / "run.jsonl")
    ev = replay_plane(TRIAGE, sink).evaluate(TOOL_RESULT, state)

    row = read_jsonl(sink.path)
    assert len(row) == 1
    row = row[0]

    # What was asked, answered, decided, billed.
    assert ev.batch.fingerprint == fixture_fp, "the trace must be of the request the fixture served"
    assert row["fingerprint"] == fixture_fp
    assert row["event"] == TOOL_RESULT
    assert row["questions"] == ev.questions
    assert row["answers"] == ev.batch.answers.to_dict()
    assert row["decisions"]["tool_result"] == jsonable(ev.decisions["tool_result"])
    assert row["battery"] == ev.batch.battery
    assert row["latency_ms"] == ev.batch.latency_ms
    assert row["input_tokens"] == ev.batch.input_tokens

    # The decisions are dataclasses; the trace has to be JSON all the way down.
    assert isinstance(row["decisions"]["tool_result"], dict)
    assert json.loads(sink.path.read_text()) == row

    # And the row reads back as a Trace with its own calibration note.
    assert Trace.from_row(row).to_row() == row
    assert "actual" in Trace.from_row(row).calibration()


def test_the_recorded_state_hash_names_the_replayed_state(tmp_path):
    _fp, state, _questions, _model = first_recorded_request(TRIAGE)
    sink = TraceWriter(tmp_path / "run.jsonl")
    replay_plane(TRIAGE, sink).evaluate(TOOL_RESULT, state)
    row = read_jsonl(sink.path)[0]
    assert row["state_hash"] == state_hash(state)
    assert len(row["state_hash"]) == 64, "sha256, not hash()"


# --- one row per call: repeats accumulate ---------------------------------------------


def test_two_calls_leave_two_trace_rows_not_one(tmp_path):
    """F-001's missing distribution stays fixed independently of fixture lookup.

    Fixture journals now retain repeats too, while replay deliberately resolves a repeated
    fingerprint to its latest response. A trace must still keep one row per evaluation
    because it adds the decision, event, measured latency, and cost used by reports.
    """
    _fp, state, _questions, _model = first_recorded_request(TRIAGE)
    sink = TraceWriter(tmp_path / "run.jsonl")
    plane = replay_plane(TRIAGE, sink)

    plane.evaluate(TOOL_RESULT, state)
    plane.evaluate(TOOL_RESULT, state)

    rows = read_jsonl(sink.path)
    assert [r["seq"] for r in rows] == [1, 2]
    assert len({r["state_hash"] for r in rows}) == 1, "the same state, recorded twice"
    assert [r["latency_ms"] for r in rows] != [], "each call keeps its own latency reading"


def test_reopening_a_trace_appends_and_continues_the_sequence(tmp_path):
    path = tmp_path / "run.jsonl"
    plane = DecisionPlane(FakeTransport(), on_trace=TraceWriter(path)).register(turn_start_policy())
    plane.evaluate(
        "turn_start",
        project_turn_start(
            user_message="Draft the release notes.",
            roster={"a": "Does the A thing", "b": "Does the B thing"},
        ),
    )

    before = path.read_text()
    reopened = TraceWriter(path)
    plane2 = DecisionPlane(FakeTransport(), on_trace=reopened).register(turn_start_policy())
    plane2.evaluate(
        "turn_start",
        project_turn_start(
            user_message="Draft the release notes.",
            roster={"a": "Does the A thing", "b": "Does the B thing"},
        ),
    )

    rows = read_jsonl(path)
    assert [r["seq"] for r in rows] == [1, 2]
    assert path.read_text().startswith(before), "append-only: the first row is untouched"
    assert reopened.count == 2


# --- accounting -----------------------------------------------------------------------


def test_the_recorded_dollars_are_the_batchs_own_accounting(tmp_path):
    """Two places multiplying tokens by a price is two places to disagree."""
    _fp, state, _questions, _model = first_recorded_request(TRIAGE)
    sink = TraceWriter(tmp_path / "run.jsonl")
    ev = replay_plane(TRIAGE, sink).evaluate(TOOL_RESULT, state)
    row = read_jsonl(sink.path)[0]

    assert row["usd"] == ev.batch.usd == pytest.approx(row["input_tokens"] * USD_PER_INPUT_TOKEN)
    assert row["estimated_tokens"] == ev.batch.estimated_tokens


def test_the_trace_carries_the_calibration_pair(tmp_path):
    """`estimated` next to `billed` is what lets CHARS_PER_TOKEN be refit on real traffic."""
    _fp, state, _questions, _model = first_recorded_request(TRIAGE)
    sink = TraceWriter(tmp_path / "run.jsonl")
    replay_plane(TRIAGE, sink).evaluate(TOOL_RESULT, state)
    row = read_jsonl(sink.path)[0]
    assert row["input_tokens"] > 0
    assert row["estimated_tokens"] >= row["input_tokens"], "the budget guard reads high, by design"


# --- the hash and the serialization ---------------------------------------------------


def test_state_hash_is_sha256_of_canonical_json_and_ignores_key_order():
    a = {"turn": {"user_message": "hi", "recent": []}, "roster": {"x": "y"}}
    b = {"roster": {"x": "y"}, "turn": {"recent": [], "user_message": "hi"}}

    assert state_hash(a) == state_hash(b)
    assert state_hash(a) == hashlib.sha256(canonical(a).encode()).hexdigest()
    assert state_hash(a) != state_hash({"turn": {"user_message": "hi", "recent": ["no"]}})


def test_to_jsonl_writes_one_line_per_row():
    rows = [{"seq": 1, "event": "e"}, {"seq": 2, "event": "e"}]
    text = to_jsonl(rows)
    assert text.count("\n") == 2
    assert [json.loads(line) for line in text.splitlines()] == rows
    assert to_jsonl([]) == ""


def test_a_missing_trace_file_reads_as_empty(tmp_path):
    assert read_jsonl(tmp_path / "never-written.jsonl") == []


# --- a paid call survives a policy bug ------------------------------------------------


class BoomError(RuntimeError):
    """A policy bug, raised after the transport has already answered."""


def boom_policy() -> Policy:
    """The shipped tool-result battery, with a `decide` that raises.

    Same questions as `tool_result_policy()` on purpose: the request that gets paid for
    has to be the real one, not an empty battery that no transport would serve.
    """
    good = tool_result_policy()

    def decide(_answers, _state):
        raise BoomError("policy exploded after the call")

    return Policy(name="boom", event=good.event, questions=good.questions, decide=decide)


def test_a_policy_that_raises_after_an_answered_call_still_leaves_a_row(tmp_path):
    """F-007: the paid call must not vanish with the traceback.

    `ask()` has already sent the request and been billed by the time `decide` runs, so a
    policy that raises used to leave `transport_calls=1, trace rows=0` — cost and latency
    evidence for work that was paid for, nowhere in the record.
    """
    _fp, state, _questions, _model = first_recorded_request(TRIAGE)
    transport = FakeTransport()
    sink = TraceWriter(tmp_path / "run.jsonl")
    plane = DecisionPlane(transport, on_trace=sink).register(boom_policy())

    with pytest.raises(BoomError):
        plane.evaluate(TOOL_RESULT, state)

    assert len(transport.calls) == 1, "the transport answered — the call was paid for"
    rows = read_jsonl(sink.path)
    assert len(rows) == 1, "a call the transport answered must leave a row (F-007)"
    row = rows[0]

    assert row["seq"] == 1
    assert row["event"] == TOOL_RESULT
    assert row["decisions"] == {}, "nothing decided, and the row says so rather than lying"
    assert row["error"] and "BoomError" in row["error"], "the row names what went wrong"
    assert row["state_hash"] == state_hash(state)
    assert row["questions"], "the request that was sent is still recorded"
    assert row["fingerprint"] and row["answers"]
    assert row["input_tokens"] > 0 and row["usd"] > 0, "the batch's own accounting survives"
    assert row["latency_ms"] > 0

    # It is an ordinary row: it reads back as a `Trace` like any other.
    assert Trace.from_row(row).to_row() == row


def test_the_error_row_is_one_row_among_the_good_ones_and_nothing_is_rewritten(tmp_path):
    """Append-only holds through a failure: the rows around it are untouched."""
    _fp, state, _questions, _model = first_recorded_request(TRIAGE)
    transport = FakeTransport()
    sink = TraceWriter(tmp_path / "run.jsonl")

    good = DecisionPlane(transport, on_trace=sink).register(tool_result_policy())
    bad = DecisionPlane(transport, on_trace=sink).register(boom_policy())

    good.evaluate(TOOL_RESULT, state)
    with pytest.raises(BoomError):
        bad.evaluate(TOOL_RESULT, state)
    good.evaluate(TOOL_RESULT, state)

    rows = read_jsonl(sink.path)
    assert [r["seq"] for r in rows] == [1, 2, 3]
    assert rows[0]["decisions"] and rows[2]["decisions"], "the good rows still decided"
    assert rows[1]["decisions"] == {} and rows[1]["error"]
    assert not rows[0]["error"] and not rows[2]["error"], "only the failing row is error-named"
