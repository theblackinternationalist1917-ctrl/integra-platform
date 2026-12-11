"""A response that was paid for and cannot be used (F-015).

`normalize()` returned whatever sat under `answers`, so an empty set, an id nobody asked
about, and a choice outside the criteria all arrived as a confident-looking batch — and a
malformed response raised `AttributeError` *after* `send()`, with no `BatchResult`, so its
billed tokens and latency reached neither the batch nor the trace. These tests pin the
refusal and the accounting.
"""

from __future__ import annotations

import pytest

from decision_plane import hooks
from decision_plane.batch import USD_PER_INPUT_TOKEN, BadResponse, ask
from decision_plane.plane import DecisionPlane
from decision_plane.questions import Battery, QuestionSpec
from decision_plane.specs.post_tool import digest
from decision_plane.state import DecisionState


class Scripted:
    """A transport that returns one canned response and counts the calls."""

    def __init__(self, response):
        self.response = response
        self.calls = 0

    def send(self, state, questions, model):
        self.calls += 1
        return self.response


def _battery():
    return Battery(
        "post_tool",
        [
            QuestionSpec(id="wanted", kind="noul", instructions="Did it work?",
                         criteria={"true": "y", "false": "n"}),
            QuestionSpec(id="picked", kind="choice", instructions="Which way?",
                         criteria={"a": "this way", "b": "that way"}),
        ],
    )


def _state():
    return DecisionState({"intent": "i", "tool": "t", "args": {}, "result": {}})


def _ask(response):
    transport = Scripted(response)
    result = ask(transport, _state(), _battery())
    assert transport.calls == 1
    return result


FITTING = {
    "answers": {
        "wanted": {"type": "noul", "noul": 0.2},
        "picked": {"type": "choice", "choice": "a", "probabilities": {"a": 0.8, "b": 0.2},
                   "confidence": 0.8},
    },
    "usage": {"input_tokens": 123},
}


def test_a_fitting_response_is_accepted():
    """The validator is not a wall: a response that answers the battery passes through."""
    result = _ask(FITTING)
    assert result.answers.number("wanted") == 0.2
    assert result.answers.choice("picked") == "a"
    assert result.input_tokens == 123


@pytest.mark.parametrize(
    "label,response",
    [
        ("empty answer set", {"answers": {}, "usage": {"input_tokens": 77}}),
        ("an id nobody asked about",
         {"answers": {**FITTING["answers"], "unasked": {"type": "noul", "noul": 0.9}},
          "usage": {"input_tokens": 130}}),
        ("a question left unanswered",
         {"answers": {"wanted": FITTING["answers"]["wanted"]}, "usage": {"input_tokens": 90}}),
        ("the wrong kind",
         {"answers": {**FITTING["answers"], "wanted": {"type": "choice", "choice": "a",
                                                       "probabilities": {"a": 1.0},
                                                       "confidence": 1.0}},
          "usage": {"input_tokens": 90}}),
        ("a choice outside the criteria",
         {"answers": {**FITTING["answers"], "picked": {"type": "choice", "choice": "maybe",
                                                       "probabilities": {"maybe": 1.0},
                                                       "confidence": 1.0}},
          "usage": {"input_tokens": 90}}),
        ("a malformed answers container", {"answers": [1, 2, 3], "usage": {"input_tokens": 88}}),
    ],
)
def test_a_response_that_does_not_fit_is_refused(label, response):
    with pytest.raises(BadResponse) as excinfo:
        _ask(response)
    assert "cannot be used" in str(excinfo.value), label


def test_the_cost_of_an_unusable_response_survives_the_error():
    """The whole point: the error carries what the call cost.

    Before this, a malformed response raised `AttributeError` from inside `normalize()` with
    the billed tokens already known and then discarded.
    """
    with pytest.raises(BadResponse) as excinfo:
        _ask({"answers": [1, 2, 3], "usage": {"input_tokens": 88}})
    result = excinfo.value.result
    assert result.input_tokens == 88
    assert result.usd == pytest.approx(88 * USD_PER_INPUT_TOKEN)
    assert result.latency_ms >= 0
    assert result.battery == "post_tool"


def test_the_plane_records_an_unusable_paid_response_in_the_trace():
    """A paid call must not vanish from the trace because its response was malformed (F-015).

    Same rule as F-007 one layer up: the evidence outlives the exception.
    """
    rows = []
    plane = DecisionPlane(
        Scripted({"answers": [1, 2, 3], "usage": {"input_tokens": 88}}),
        on_trace=rows.append,
    )
    plane.register(hooks.tool_result_policy())
    state = hooks.project_tool_result(
        intent="check the build",
        tool="shell",
        args={"cmd": "make"},
        result=digest("", "fatal: operation failed", exit_code=1),
    )
    with pytest.raises(BadResponse):
        plane.evaluate(hooks.TOOL_RESULT, state)

    assert len(rows) == 1, "the paid call left no trace row"
    row = rows[0]
    assert row.error, "the row does not say what went wrong"
    assert row.decisions == {}
    assert row.batch.input_tokens == 88
    assert row.batch.usd == pytest.approx(88 * USD_PER_INPUT_TOKEN)
