"""Recording fixtures append once per call and remain replay-compatible."""

from __future__ import annotations

import json

from decision_plane.batch import fingerprint
from decision_plane.transport import RecordingTransport, ReplayTransport


class Inner:
    def __init__(self) -> None:
        self.calls = 0

    def send(self, state, questions, model):
        self.calls += 1
        return {
            "model": model,
            "answers": {"ok": {"type": "noul", "noul": 0.9}},
            "usage": {"input_tokens": self.calls},
        }


def test_n_calls_are_n_appends_and_replay_uses_the_latest(tmp_path, monkeypatch):
    path = tmp_path / "fixture.jsonl"
    transport = RecordingTransport(Inner(), path)
    opens: list[str] = []
    original = type(path).open

    def watched(self, mode="r", *args, **kwargs):
        if self == path and "a" in mode:
            opens.append(mode)
        return original(self, mode, *args, **kwargs)

    monkeypatch.setattr(type(path), "open", watched)
    state = {"value": 1}
    questions = {"ok": {"type": "noul", "instructions": "Is it okay?"}}
    for _ in range(4):
        transport.send(state, questions, "jev-test")

    assert opens == ["a"] * 4
    assert len(path.read_text().splitlines()) == 4
    replayed = ReplayTransport(path).send(state, questions, "jev-test")
    assert replayed["usage"]["input_tokens"] == 4


def test_legacy_map_is_migrated_once_then_appended(tmp_path):
    path = tmp_path / "legacy.json"
    old_state = {"old": True}
    old_questions = {"q": {"type": "noul", "instructions": "old"}}
    old_fp = fingerprint(old_state, old_questions, "jev-test")
    old_entry = {
        "model": "jev-test", "answers": {"q": {"type": "noul", "noul": 0.1}},
        "usage": {"input_tokens": 1},
        "request": {"state": old_state, "questions": old_questions},
    }
    path.write_text(json.dumps({old_fp: old_entry}))

    new_state = {"new": True}
    new_questions = {"ok": {"type": "noul", "instructions": "new"}}
    RecordingTransport(Inner(), path).send(new_state, new_questions, "jev-test")

    assert len(path.read_text().splitlines()) == 2
    replay = ReplayTransport(path)
    assert replay.send(old_state, old_questions, "jev-test") == old_entry
    assert replay.send(new_state, new_questions, "jev-test")["usage"]["input_tokens"] == 1
