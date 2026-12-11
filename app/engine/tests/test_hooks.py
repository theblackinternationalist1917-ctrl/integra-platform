"""The code-extracts / Jev-judges boundary, enforced at the door (audit F-002).

`project_tool_result` is where raw tool output stops. The check has to be a *field set*
check against `digest()`, because the tempting one-liner — `if "text" not in result` —
has two holes: a plain string satisfies it by substring, and a bare `{"text": ...}` dict
satisfies it while carrying none of the facts (exit code, exception type, HTTP status,
retry count, argument-change flag) that make the text readable as a failure at all.

Each test below fails against the version the audit reproduced, which is the point: the
boundary is claimed in `README.md` under *Things that look wrong but are deliberate*.
"""

from __future__ import annotations

import json

import pytest

from decision_plane import (
    TOOL_RESULT,
    FakeTransport,
    default_plane,
    post_tool,
    project_tool_result,
)
from decision_plane.specs.post_tool import DIGEST_FIELDS, DIGEST_TYPES, digest

RAW = 'Traceback (most recent call last):\n  File "a.py", line 1\nRuntimeError: boom'


def _record(**overrides):
    """A complete `digest()` record — what a caller who normalized first would hold."""
    record = digest(RAW, "", exit_code=1)
    record.update(overrides)
    return record


def _project(result):
    return project_tool_result(intent="check the build", tool="shell", args={"cmd": "make"}, result=result)


# --- what must be rejected ------------------------------------------------------------


def test_a_raw_string_is_rejected_not_read_as_a_text_field():
    """`"text" in "<str>"` is a substring test, so membership never guarded anything."""
    with pytest.raises(TypeError, match="digest"):
        _project(RAW)


@pytest.mark.parametrize("value", [None, 42, ["text"], b"text: RuntimeError", object()])
def test_any_non_mapping_is_rejected(value):
    with pytest.raises(TypeError, match=r"not (NoneType|int|list|bytes|object)"):
        _project(value)


def test_a_bare_text_dict_is_rejected():
    """The shape that reproduced in the audit: prose, and none of the extracted facts."""
    with pytest.raises(ValueError, match="complete") as e:
        _project({"text": "Traceback: RuntimeError"})
    message = str(e.value)
    assert "exit_code" in message and "has_traceback" in message


def test_a_record_missing_one_field_is_rejected():
    """Not "some facts" — the field set, so a partially-normalized record cannot pass."""
    incomplete = _record()
    del incomplete["retry_count"]
    with pytest.raises(ValueError, match="retry_count"):
        _project(incomplete)


def test_nothing_here_accepts_a_digest_of_nothing():
    """A caller cannot pass an empty mapping to satisfy the check by accident."""
    with pytest.raises(ValueError, match="complete"):
        _project({})


def test_the_convenience_wrapper_enforces_it_too():
    """`bench/triage_eval.py` reaches the boundary through `post_tool()`."""
    with pytest.raises(TypeError, match="digest"):
        post_tool(FakeTransport(), intent="check the build", tool="shell", args={}, result=RAW)


# --- what must be accepted, and what the boundary is derived from ---------------------


def test_a_complete_digest_record_is_accepted():
    record = _record()
    state = _project(record)
    payload = state.as_payload()

    assert payload["result"] == record
    assert payload["call"] == {"intent": "check the build", "tool": "shell", "args": {"cmd": "make"}}


def test_the_required_field_set_is_digest_itself():
    """Derived, not hand-listed — a new `digest()` field is required here on that commit."""
    assert DIGEST_FIELDS == frozenset(digest())
    assert set(_record()) == set(DIGEST_FIELDS)
    # `text` is never on its own enough, which is the whole finding.
    assert DIGEST_FIELDS - {"text"}


def test_a_set_like_record_with_extra_fields_still_passes():
    """Supersets are the caller's business; only missing facts are the boundary's."""
    state = _project(_record(source="makefile"))
    assert state.as_payload()["result"]["source"] == "makefile"


# --- and the fact that reaches the request is the extracted one -----------------------


def test_what_the_request_carries_is_the_extracted_record_not_the_raw_output():
    """The claim, end to end: the outgoing state holds named facts, and the raw traceback
    is only ever a value inside `result.text`."""
    t = FakeTransport()
    plane = default_plane(t)

    plane.evaluate(TOOL_RESULT, _project(_record()))

    sent = json.loads(json.dumps(t.calls[0]["state"]))
    assert sent["result"]["exception_type"] == "RuntimeError"
    assert sent["result"]["exit_code"] == 1
    assert sent["result"]["has_traceback"] is True
    assert DIGEST_FIELDS <= set(sent["result"])
    assert len(t.calls) == 1


# --- the other half of the boundary: types, not just presence (F-020) ----------------


def _wrong_value(field):
    want = DIGEST_TYPES[field]
    fields = want if isinstance(want, tuple) else (want,)
    if str in fields:
        return 42
    if int in fields:
        return "many"
    if bool in fields:
        return "yes"
    if list in fields:
        return "not-a-list"
    raise AssertionError(f"no wrong value defined for {field}")


@pytest.mark.parametrize("field", sorted(DIGEST_TYPES))
def test_every_field_is_type_checked_not_just_present(field):
    """The right keys with wrong types must not reach transport.

    Presence was enforced from the start and type never was, so a hand-built record with
    `retry_count="many"` arrived where policy code expects an int (F-020).
    """
    bad = _record()
    bad[field] = _wrong_value(field)
    with pytest.raises(ValueError, match=field):
        _project(bad)


def test_a_bool_is_not_an_int_where_an_int_is_required():
    """`isinstance(True, int)` is True, and `False == 0` reaches the clean-exit branch."""
    with pytest.raises(ValueError, match="retry_count"):
        _project(_record(retry_count=False))
    with pytest.raises(ValueError, match="exit_code"):
        _project(_record(exit_code=True))


def test_the_type_schema_covers_exactly_the_field_set():
    """So a field added to `digest()` cannot arrive without a declared type."""
    assert set(DIGEST_TYPES) == set(DIGEST_FIELDS)


def test_stderr_alone_is_not_a_clean_run():
    """The host's criterion is a fact on the record now, not something each consumer derives.

    `RawResult.ok` requires no stderr; the clean-exit rule could not see that until this
    field existed (F-019).
    """
    failed = digest("", "fatal: operation failed", exit_code=0)
    assert failed["exit_code"] == 0 and failed["stderr_present"] is True
    assert digest("everything fine", "", exit_code=0)["stderr_present"] is False
