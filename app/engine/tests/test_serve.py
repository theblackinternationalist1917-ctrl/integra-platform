"""The stdio contract's conformance test: `serve.py` and `DecisionPlane.evaluate` agree.

The claim this pins is the one the contract milestone rests on — *a host that reaches the
plane as a subprocess gets the same decision it would have got by importing it*. That is
not a claim a reader can check by reading `serve.py`, because the way it fails is silent: a
server that dropped a field, serialised a float differently, or registered three of the
four batteries would answer every request with a well-formed line and a *different*
decision. So the oracle is the in-process plane over the same recorded fixtures, and the
comparison is over every row rather than a sampled one.

**One server per fixture file, and that is not tidiness.** `faults.json` rows are keyed to
the *same requests* as `vault.json` rows — the same fingerprint, a different response —
which is the whole point of them. So a single server cannot serve both: pointed at
`vault.json` it answers a fault row with the well-formed answer, the injected row is never
exercised, and the test passes while the thing it exists to check has been skipped. Each
file gets its own server, and the oracle reads the matching one.

Four properties, each with a way of going wrong that a caller would not notice:

* **Same decision.** Compared as the dataclass's own fields, per policy.
* **Same refusal.** A row the plane refuses in-process must be refused over the pipe with
  the same error type — a server that swallowed an exception and answered `ok: true` with
  empty decisions would look healthy and hand a host a blank verdict.
* **In order, one line each.** The `id` must come back on the answer to *that* request.
* **The whole protocol, not just the happy path.** A malformed line, an unknown version and
  an unregistered event each get an error line, and the server keeps serving.
"""

from __future__ import annotations

import dataclasses
from pathlib import Path

import pytest

from decision_plane import (
    BEFORE_WRITE,
    VAULT_TURN,
    ReplayTransport,
    plane_with,
    read_fixture,
)
from decision_plane.client import DecisionPlaneClient, ServeError
from decision_plane.wire import ProtocolError, parse_request

FIXTURES = Path(__file__).parent / "fixtures"
VAULT = FIXTURES / "vault.json"
FAULTS = FIXTURES / "faults.json"


def serve_args(path: Path) -> tuple[str, ...]:
    return ("--transport", "replay", "--fixture", str(path))


def corpus_rows(path: Path):
    """`(label, event, state, entry)` for every recorded row of one fixture file."""
    if not path.exists():
        return
    for fp, entry in read_fixture(path).items():
        asked = set(entry["request"]["questions"])
        event = BEFORE_WRITE if "intent_match" in asked else VAULT_TURN
        yield f"{path.name}:{fp[:8]}", event, entry["request"]["state"], entry


def all_rows():
    for path in (VAULT, FAULTS):
        for row in corpus_rows(path):
            yield (*row, path)


def in_process(path: Path, event: str, state: dict):
    """What the plane decides in this process, or the exception it raises instead."""
    try:
        return plane_with(ReplayTransport(path)).evaluate(event, state).decisions
    except Exception as exc:  # noqa: BLE001 — the exception *type* is what is compared
        return exc


@pytest.fixture(scope="module")
def clients():
    """A server per fixture file, so each row is answered by the file that holds it."""
    if not VAULT.exists():
        pytest.skip("no vault corpus; run bench/record_corpus.py --record")
    opened: dict[Path, DecisionPlaneClient] = {}
    try:
        for path in (VAULT, FAULTS):
            if path.exists():
                opened[path] = DecisionPlaneClient(*serve_args(path))
        yield opened
    finally:
        for c in opened.values():
            c.close()


def test_the_server_answers_the_recorded_corpus_with_the_same_decisions(clients):
    """The conformance claim, over every row of both files rather than a sample."""
    rows = list(all_rows())
    assert len(rows) > 100, f"only {len(rows)} rows to check the contract against"
    for label, event, state, _entry, path in rows:
        reference = in_process(path, event, state)
        try:
            answer = clients[path].ask(event, state)
        except ServeError as exc:
            assert not isinstance(reference, dict), (
                f"{label}: the server refused ({exc.type}) where the in-process plane "
                f"decided normally — the two sides are serving different planes"
            )
            assert exc.type == type(reference).__name__, (
                f"{label}: refused over the pipe as {exc.type} but in-process as "
                f"{type(reference).__name__}"
            )
            continue
        assert isinstance(reference, dict), (
            f"{label}: the server decided where the in-process plane raised "
            f"{type(reference).__name__} — a refusal is being answered with a verdict"
        )
        expected = {name: dataclasses.asdict(d) for name, d in reference.items()}
        assert answer["decisions"] == expected, (
            f"{label}: the decisions over the stdio contract differ from the in-process "
            f"plane's for event {event!r} — the server is not serving the same plane"
        )


def test_the_awkward_rows_are_refused_over_the_pipe_too(clients):
    """The fault corpus specifically: an unusable response must not become a blank verdict."""
    fault_rows = list(corpus_rows(FAULTS))
    assert fault_rows, "no fault rows to check the refusal path against"
    refused = 0
    for label, event, state, _entry in fault_rows:
        with pytest.raises(ServeError) as caught:
            clients[FAULTS].ask(event, state)
        assert caught.value.message, f"{label}: refused with no message"
        refused += 1
    assert refused == len(fault_rows)


def test_the_batch_accounting_is_on_every_answer(clients):
    """A decision without its cost is a decision a host cannot account for."""
    _label, event, state, entry = next(corpus_rows(VAULT))
    answer = clients[VAULT].ask(event, state)
    batch = answer["batch"]
    assert batch["input_tokens"] == entry["usage"]["input_tokens"]
    assert batch["fingerprint"] and batch["model"]
    assert batch["latency_ms"] >= 0
    # The estimate travels with the billed figure so a reader can compare the two. It is
    # not asserted to exceed it here — `test_budget_calibration.py` owns that claim over
    # the whole recorded population.
    assert batch["estimated_tokens"] > 0
    assert batch["judgments"] == len(entry["request"]["questions"])


def test_answers_come_back_in_order_and_correlated():
    """A fresh server, because the ids are the *client's* counter and must merely echo."""
    rows = list(corpus_rows(VAULT))[:12]
    with DecisionPlaneClient(*serve_args(VAULT)) as fresh:
        ids = [fresh.ask(event, state)["id"] for _l, event, state, _e in rows]
    assert ids == [f"c{i}" for i in range(1, len(rows) + 1)], (
        "the server did not answer one line per request in the order they were sent, so a "
        "pipelined host would attribute a verdict to the wrong request"
    )


@pytest.mark.parametrize(
    "line,expected",
    [
        ("not json at all", "not JSON"),
        ('{"v": 1, "event": "vault_turn"}', "`state` is required"),
        ('{"v": 1, "state": {}}', "`event` is required"),
        ('{"v": 99, "event": "vault_turn", "state": {}}', "protocol version 99"),
        ('["a list"]', "must be a JSON object"),
    ],
)
def test_a_bad_line_is_answered_with_a_bad_line_and_the_server_survives(clients, line, expected):
    """Never a crash: the plane refusing and the plane dying must be different events."""
    answer = clients[VAULT].send_raw(line)
    assert answer["ok"] is False
    assert expected in answer["error"]["message"], answer["error"]
    assert answer["decisions"] == {}
    # ...and the server is still there.
    _label, event, state, _entry = next(corpus_rows(VAULT))
    assert clients[VAULT].ask(event, state)["ok"] is True


def test_an_unregistered_event_is_refused_by_name():
    """`--events` is enforced, and the refusal names what the server does carry."""
    with DecisionPlaneClient(*serve_args(VAULT), "--events", "vault_turn") as narrow:
        _label, _event, state, _entry = next(corpus_rows(VAULT))
        with pytest.raises(ServeError) as caught:
            narrow.ask(BEFORE_WRITE, state)
        assert caught.value.type == "LookupError"
        assert "vault_turn" in caught.value.message


def test_the_server_exits_cleanly_on_end_of_input():
    with DecisionPlaneClient(*serve_args(VAULT)) as c:
        pass
    assert c.process.returncode == 0, (
        "the server did not exit 0 when its input ended — a host that sees a non-zero exit "
        "on shutdown cannot tell an orderly close from a crash"
    )


def test_parse_request_refuses_a_version_it_does_not_know():
    """The version rule, unit-tested: it is the one that fails by guessing."""
    with pytest.raises(ProtocolError, match="protocol version"):
        parse_request('{"v": 2, "event": "vault_turn", "state": {}}')
    req_id, event, state = parse_request('{"event": "vault_turn", "state": {"a": 1}}')
    assert (req_id, event, state) == (None, "vault_turn", {"a": 1})
