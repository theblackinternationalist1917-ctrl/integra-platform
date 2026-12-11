"""The substituted judgement backend: a key nobody can get is not a prerequisite.

Three properties are pinned here, and the second is the one that would do real damage if it
ever stopped holding:

1. **The schema is derived from the battery**, so a new question cannot be asked without
   also being required in the reply, and every option of a Choice is required in the
   distribution.
2. **No distribution is ever defaulted.** A one-hot inserted where the model gave nothing
   would report certainty it never stated, and `confidence` is what
   `policy.THRESHOLDS["accept_min_confidence"]` reads — so a default would make the plane
   accept everything, quietly, while every test in this repo stayed green.
3. **It cannot weaken the boundary.** `validate_answers` runs on this backend's output
   exactly as it runs on a live response, so a choice outside its criteria is refused as a
   `BadResponse` with the call's own cost — the same failure the model of record gets.

The whole backend is exercised offline: `http_post` is the one injected seam and it never
touches a network or a key.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from decision_plane import (
    VAULT_TURN,
    AnswerShapeError,
    BadResponse,
    DecisionPlane,
    FakeTransport,
    LiveTransport,
    OpenAICompatTransport,
    RecordingTransport,
    ReplayTransport,
    TraceWriter,
    answers_schema,
    plane_with,
    project_vault_turn,
    read_fixture,
    transport_labels,
)
from decision_plane.backends import openai_compat as oc
from decision_plane.batch import MODEL
from decision_plane.specs import vault_turn as vt
from decision_plane.trace import read_jsonl
from decision_plane.wire import batch_to_dict

ROSTER = {
    "read_note": "show a note",
    "search_vault": "find notes",
    "write_note": "stage an edit",
}
FIXTURES = Path(__file__).parent / "fixtures"
VAULT = FIXTURES / "vault.json"


def battery_wire():
    """The vault battery as it goes on the wire — what the schema is derived from."""
    from decision_plane.batch import to_wire

    return to_wire(vt.build(ROSTER, n_hits=2))


def state():
    return project_vault_turn(
        user_message="What does the retry note say?",
        roster=ROSTER,
        active_note={"path": "notes/retry.md", "title": "Retry policy"},
        hits=[{"path": "a.md", "text": "alpha"}, {"path": "b.md", "text": "beta"}],
    )


def canned_answers(questions: dict, **overrides) -> dict:
    """A well-formed answer set for a battery, in the shape a chat model would emit."""
    out: dict = {}
    for qid, q in questions.items():
        kind = q["type"]
        if kind == "noul":
            out[qid] = {"type": "noul", "noul": 0.8}
        elif kind == "choice":
            options = list(q["criteria"])
            out[qid] = {
                "type": "choice",
                "choice": options[0],
                "probabilities": {o: round(1 / len(options), 4) for o in options},
            }
        else:
            levels = [str(i) for i in range(len(q["criteria"]))]
            out[qid] = {
                "type": "score",
                "score": 1,
                "probabilities": {lv: round(1 / len(levels), 4) for lv in levels},
            }
    out.update(overrides)
    return out


def completion(answers: dict, *, prompt_tokens: int = 123, model: str = "gpt-4o-mini"):
    """`(status, body)` as the injected `http_post` would return it."""
    body = {
        "model": model,
        "choices": [{"message": {"content": json.dumps(answers)}}],
        "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": 40},
    }
    return 200, json.dumps(body).encode()


def transport(answers: dict, **kw) -> OpenAICompatTransport:
    return OpenAICompatTransport(api_key="test-key", http_post=lambda *a, **k: completion(answers, **kw))


# --- the schema is derived from the battery -------------------------------------------


def test_the_schema_requires_every_question_the_battery_asks():
    questions = battery_wire()
    schema = answers_schema(questions)
    assert schema["required"] == sorted(questions), (
        "the schema does not require every question the battery asks, so a model could omit "
        "one and the response would be shaped like a complete answer"
    )
    assert schema["additionalProperties"] is False
    for qid, q in questions.items():
        node = schema["properties"][qid]
        assert node["additionalProperties"] is False, qid
        assert node["properties"]["type"]["const"] == q["type"], qid
        if q["type"] == "choice":
            assert set(node["properties"]["choice"]["enum"]) == set(q["criteria"]), qid
            assert node["required"] == ["type", "choice", "probabilities"], qid
            assert set(node["properties"]["probabilities"]["required"]) == set(q["criteria"])
        if q["type"] == "score":
            assert node["properties"]["score"]["maximum"] == len(q["criteria"]) - 1
            assert node["properties"]["score"]["minimum"] == 0


def test_the_schema_refuses_a_question_it_cannot_shape():
    """A shape it cannot express is refused rather than emitted half-formed."""
    with pytest.raises(AnswerShapeError, match="unknown type"):
        answers_schema({"q": {"type": "likert", "instructions": "x"}})
    with pytest.raises(AnswerShapeError, match="no criteria"):
        answers_schema({"q": {"type": "choice", "instructions": "x", "criteria": {}}})


def test_the_questions_are_rendered_with_their_own_wording_and_criteria():
    """A judgment asked in different words is a different judgment — so none are re-phrased."""
    questions = battery_wire()
    rendered = oc.render_questions(questions)
    for qid, q in questions.items():
        assert qid in rendered
        assert q["instructions"] in rendered
    intent = questions["intent"]["criteria"]
    for option in intent:
        assert option in rendered


# --- the distribution is never defaulted ----------------------------------------------


def test_a_self_reported_distribution_is_renormalised_and_the_confidence_read_off_it():
    questions = {"q": {"type": "choice", "instructions": "x", "criteria": {"a": "A", "b": "B"}}}
    parsed = oc.parse_answers(
        {"q": {"type": "choice", "choice": "b", "probabilities": {"a": 1, "b": 3}}}, questions
    )
    assert parsed["q"]["probabilities"] == {"a": 0.25, "b": 0.75}
    assert parsed["q"]["confidence"] == 0.75, (
        "confidence must be the model's own normalised probability for the option it picked, "
        "not a number invented here"
    )


def test_an_answer_with_no_distribution_is_refused_rather_than_defaulted():
    """The failure that would turn the plane into a rubber stamp, asserted directly.

    A defaulted distribution — a one-hot at 1.0 — clears `accept_min_confidence = 0.60` on
    every single call, so the plane would accept everything and no test that only looked at
    decisions would notice.
    """
    questions = {"q": {"type": "choice", "instructions": "x", "criteria": {"a": "A", "b": "B"}}}
    with pytest.raises(AnswerShapeError, match="no probabilities"):
        oc.parse_answers({"q": {"type": "choice", "choice": "a"}}, questions)
    with pytest.raises(AnswerShapeError, match="no probabilities"):
        oc.parse_answers({"q": {"type": "choice", "choice": "a", "probabilities": {}}}, questions)


def test_a_zero_sum_distribution_is_refused():
    questions = {"q": {"type": "choice", "instructions": "x", "criteria": {"a": "A", "b": "B"}}}
    with pytest.raises(AnswerShapeError, match="sum to zero"):
        oc.parse_answers(
            {"q": {"type": "choice", "choice": "a", "probabilities": {"a": 0, "b": 0}}}, questions
        )


def test_a_non_numeric_probability_is_refused_and_named():
    questions = {"q": {"type": "choice", "instructions": "x", "criteria": {"a": "A", "b": "B"}}}
    with pytest.raises(AnswerShapeError, match="non-numeric"):
        oc.parse_answers(
            {"q": {"type": "choice", "choice": "a", "probabilities": {"a": "high", "b": 1}}}, questions
        )


def test_a_noul_needs_no_distribution_but_must_carry_its_own_number():
    """A noul's value *is* its probability — the requirement belongs to Choice and Score.

    The first version of `parse_answers` demanded `probabilities` from every kind, which
    refused every noul and would have made the backend useless against the battery it has to
    serve. This is the other half of that fix.
    """
    questions = {"q": {"type": "noul", "instructions": "x"}}
    assert oc.parse_answers({"q": {"type": "noul", "noul": 0.7}}, questions)["q"] == {
        "type": "noul",
        "noul": 0.7,
    }
    for missing in ({"type": "noul"}, {"type": "noul", "noul": "probably"}, {"type": "noul", "noul": True}):
        with pytest.raises(AnswerShapeError, match="carried no number"):
            oc.parse_answers({"q": missing}, questions)


def test_a_score_answer_is_read_the_same_way_a_choice_is():
    questions = {"q": {"type": "score", "instructions": "x", "criteria": ["low", "mid", "high"]}}
    parsed = oc.parse_answers(
        {"q": {"type": "score", "score": "2", "probabilities": {"0": 1, "1": 1, "2": 2}}}, questions
    )
    assert parsed["q"]["score"] == 2.0
    assert parsed["q"]["probabilities"] == {"0": 0.25, "1": 0.25, "2": 0.5}
    assert parsed["q"]["confidence"] == 0.5
    assert parsed["q"]["legend"] == {"0": "low", "1": "mid", "2": "high"}


def test_a_completion_that_is_not_json_is_refused():
    with pytest.raises(AnswerShapeError, match="not JSON"):
        oc.parse_completion({"choices": [{"message": {"content": "sure thing!"}}]}, {"q": {"type": "noul"}})
    with pytest.raises(AnswerShapeError, match="no content"):
        oc.parse_completion({"choices": [{"message": {"refusal": "cannot help"}}]}, {"q": {"type": "noul"}})


# --- the boundary does not weaken ------------------------------------------------------


def test_the_backend_returns_answer_shaped_data_the_plane_still_validates():
    t = transport(canned_answers(battery_wire()))
    state_obj = state()
    plane = plane_with(t, events=[VAULT_TURN])
    evaluation = plane.evaluate(VAULT_TURN, state_obj.as_payload())
    assert evaluation.batch.backend == "openai-compatible"
    assert evaluation.batch.reliability == "unmeasured"
    assert evaluation.batch.model == "gpt-4o-mini"
    decision = evaluation.only
    assert decision.intent in battery_wire()["intent"]["criteria"]
    # Its verdict is a real decision object, produced by the same policy as any other backend.
    assert hasattr(decision, "summary")


def test_a_choice_outside_its_criteria_is_refused_by_the_same_guard():
    """The whole point of returning answer-shaped data: one boundary, not two.

    The backend passes the offending choice through with an *empty* distribution rather than
    repairing it or refusing it itself, so the refusal a caller sees is `validate_answers`'s
    own — naming the option and the criteria it was given.
    """
    asked = battery_wire()
    broken = canned_answers(asked, intent={"type": "choice", "choice": "nonsense",
                                           "probabilities": {"nonsense": 1.0}})
    plane = plane_with(transport(broken), events=[VAULT_TURN])
    with pytest.raises(BadResponse) as caught:
        plane.evaluate(VAULT_TURN, state().as_payload())
    assert "nonsense" in str(caught.value)
    assert "not one of" in str(caught.value), str(caught.value)
    assert caught.value.result.input_tokens == 123, "the paid call left no accounting"


def test_an_unshapable_response_still_accounts_for_the_call():
    """A refusal from the backend must not cost a paid call its tokens (F-015's lesson).

    The distribution here is zero-sum, which `validate_answers` cannot catch for a Choice —
    it checks the chosen option against the criteria, never the distribution — so the
    backend is the only thing that can refuse it. It refuses by *returning* an unusable
    response with the usage attached, not by raising where the cost would be lost.
    """
    asked = battery_wire()
    zeroed = canned_answers(
        asked,
        intent={"type": "choice", "choice": "read",
                "probabilities": {k: 0 for k in asked["intent"]["criteria"]}},
    )
    plane = plane_with(transport(zeroed, prompt_tokens=321), events=[VAULT_TURN])
    with pytest.raises(BadResponse) as caught:
        plane.evaluate(VAULT_TURN, state().as_payload())
    assert caught.value.result.input_tokens == 321, (
        "the backend raised where the plane could not attach the call's cost"
    )
    assert "sum to zero" in str(caught.value), (
        f"the backend knew why the response was unusable and the reason was dropped: {caught.value}"
    )


def test_a_question_left_unanswered_is_refused():
    asked = battery_wire()
    answers = canned_answers(asked)
    answers.pop("tool")
    plane = plane_with(transport(answers), events=[VAULT_TURN])
    with pytest.raises(BadResponse) as caught:
        plane.evaluate(VAULT_TURN, state().as_payload())
    assert "tool" in str(caught.value), (
        "an omission must be refused by name, by the plane's own boundary, not by the backend"
    )


def test_an_http_refusal_is_raised_as_a_backend_error():
    t = OpenAICompatTransport(api_key="k", http_post=lambda *a, **k: (429, b"slow down"))
    from decision_plane import BackendError

    with pytest.raises(BackendError) as caught:
        t.send({"x": 1}, {"q": {"type": "noul", "instructions": "x"}}, MODEL)
    assert caught.value.status == 429 and "slow down" in caught.value.body


def test_the_backend_is_keyless_in_tests_and_says_so_in_production():
    bare = OpenAICompatTransport(http_post=lambda *a, **k: completion({}))
    bare.api_key = ""
    with pytest.raises(RuntimeError, match="live-only"):
        bare.headers()


# --- the label reaches every artifact a number is quoted from --------------------------


def test_the_substituted_backend_is_unmeasured_unpriced_and_says_so():
    asked = battery_wire()
    plane = plane_with(transport(canned_answers(asked), prompt_tokens=500), events=[VAULT_TURN])
    batch = plane.evaluate(VAULT_TURN, state().as_payload()).batch
    assert batch.backend == "openai-compatible"
    assert batch.reliability == "unmeasured"
    assert batch.priced is False, (
        "Jev's published rate must not be applied to somebody else's endpoint — that would "
        "print a dollar figure that is not a fact about their invoice"
    )
    assert batch.usd == 0.0
    assert "unpriced" in batch.cost() and "$" not in batch.cost()
    assert "unpriced" in batch.summary(), batch.summary()


def test_the_label_reaches_the_trace_row_and_the_wire_line(tmp_path):
    asked = battery_wire()
    sink = TraceWriter(tmp_path / "run.jsonl")
    plane = plane_with(transport(canned_answers(asked)), events=[VAULT_TURN], on_trace=sink)
    evaluation = plane.evaluate(VAULT_TURN, state().as_payload())

    row = read_jsonl(sink.path)[0]
    assert row["backend"] == "openai-compatible"
    assert row["reliability"] == "unmeasured"
    assert row["priced"] is False, (
        "a trace row that cannot say it was unpriced is a row whose cost gets read as zero"
    )

    wire_batch = batch_to_dict(evaluation.batch)
    assert wire_batch["backend"] == "openai-compatible"
    assert wire_batch["reliability"] == "unmeasured"
    assert wire_batch["priced"] is False


def test_every_shipped_transport_declares_what_answered_and_what_is_known(tmp_path):
    """No transport may be silent about itself, or a number gets attributed by default."""
    declared = {
        "jev": LiveTransport,
        "replay": ReplayTransport,
        "synthetic": FakeTransport,
        "openai-compatible": OpenAICompatTransport,
    }
    for backend, cls in declared.items():
        assert getattr(cls, "backend", None) == backend, cls
        assert getattr(cls, "reliability", None), cls
    # A recorder is not a backend: it reports the inner one's labels, not its own.
    recorded = RecordingTransport(FakeTransport(), tmp_path / "f.json")
    assert recorded.backend == "synthetic" and recorded.reliability == "synthetic"
    assert transport_labels(recorded)["backend"] == "synthetic"


def test_a_transport_that_declares_nothing_reads_as_unrecorded():
    """The honest label for an undeclared third-party backend — never the model of record."""
    class Silent:
        def send(self, state, questions, model):  # pragma: no cover — never called
            raise AssertionError

    labels = transport_labels(Silent())
    assert labels["backend"] == "unrecorded" and labels["reliability"] == "unrecorded"


def test_a_recorded_row_carries_the_backend_that_produced_it(tmp_path):
    """So a fixture stays self-describing after the fact."""
    path = tmp_path / "f.json"
    recorder = RecordingTransport(FakeTransport(seed="x"), path)
    recorder.send({"a": 1}, {"q": {"type": "noul", "instructions": "x"}}, MODEL)
    assert read_fixture(path) and all(e["backend"] == "synthetic" for e in read_fixture(path).values())


def test_the_replayed_corpus_still_reports_itself_as_a_replay():
    """The 141 recorded rows are Jev's answers served back, and the label says exactly that."""
    if not VAULT.exists():
        pytest.skip("no vault corpus")
    plane = plane_with(ReplayTransport(VAULT), events=[VAULT_TURN])
    entry = next(e for e in read_fixture(VAULT).values() if "intent" in e["request"]["questions"])
    batch = plane.evaluate(VAULT_TURN, entry["request"]["state"]).batch
    assert batch.backend == "replay"
    assert batch.reliability == "recorded"


# --- choosing a backend ----------------------------------------------------------------


@pytest.mark.parametrize(
    "chosen,expected",
    [
        ("openai", "openai-compatible"),
        ("openai-compatible", "openai-compatible"),
        ("fake", "synthetic"),
        ("synthetic", "synthetic"),
    ],
)
def test_from_env_honours_the_backend_override(monkeypatch, chosen, expected):
    from decision_plane.transport import from_env

    monkeypatch.setenv("DECISION_PLANE_BACKEND", chosen)
    monkeypatch.delenv("TYPESAFE_API_KEY", raising=False)
    assert transport_labels(from_env())["backend"] == expected


def test_replay_cannot_be_selected_without_a_fixture_to_replay(monkeypatch):
    """A replay that silently fell through to live would be a paid call nobody asked for."""
    from decision_plane.transport import from_env

    monkeypatch.setenv("DECISION_PLANE_BACKEND", "replay")
    monkeypatch.delenv("TYPESAFE_API_KEY", raising=False)
    with pytest.raises(RuntimeError, match="existing fixture"):
        from_env()


def test_the_backend_defaults_are_read_from_the_environment(monkeypatch):
    monkeypatch.setenv("OPENAI_BASE_URL", "https://example.invalid/v1/")
    monkeypatch.setenv("OPENAI_MODEL", "some-model")
    t = OpenAICompatTransport(api_key="k", http_post=lambda *a, **k: completion({}))
    assert t.base_url == "https://example.invalid/v1"
    assert t.model == "some-model"
    assert t.temperature == 0.0, (
        "sampling must be off by default: a judgment asked twice should not answer "
        "differently, or the plane's decisions are not reproducible"
    )
