"""The tool registry: normalization happens once, and the hostile tools behave.

Two properties matter here and neither is visible by reading the registry:

1. **Every call comes back as a complete `digest()` record,** so nothing downstream can
   hand Jev raw output. F-002 made `project_tool_result` refuse anything else, so this file
   and that guard have to agree.
2. **The failure shapes are the intended ones.** `rate_limited` must not be
   indistinguishable from `broken_upstream`, and `search_no_matches` must stay *correct*
   while looking like a failure — that near-miss is why the triage corpus exists.
"""

from __future__ import annotations

import pytest

from decision_plane import project_tool_result
from decision_plane.specs.post_tool import DIGEST_FIELDS
from demo_agent import providers
from demo_agent.tools import (
    FlakyNetwork,
    RawResult,
    Tool,
    ToolRegistry,
    demo_registry,
    read_missing_path,
    read_file,
    search_no_matches,
    write_file,
)


# --- the normalization boundary -------------------------------------------------------


def test_every_outcome_carries_a_complete_digest_record():
    r = demo_registry()
    for name, args in (
        ("read_file", {"path": "/definitely/not/here"}),
        ("search", {"query": "nothing"}),
        ("fetch", {"url": "http://example.test"}),
        ("fetch_api", {"endpoint": "/v1/things"}),
        ("open_doc", {"path": "~/x.md"}),
        ("list_repos", {"service": "github"}),
        ("run_migration", {"service": "prod-db"}),
        ("deploy", {"service": "api"}),
    ):
        outcome = r.call(name, **args)
        missing = DIGEST_FIELDS - set(outcome.result)
        assert not missing, f"{name} produced a record missing {sorted(missing)}"


def test_the_registry_output_is_accepted_by_the_plane_boundary():
    """The two halves of F-002's remedy, meeting: the registry normalizes, the boundary
    refuses anything that was not normalized."""
    r = demo_registry()
    outcome = r.call("fetch_api", endpoint="/v1/orders")
    state = project_tool_result(
        intent="list the open orders", tool="fetch_api",
        args=outcome.args, result=outcome.result,
    )
    assert state.as_payload()["result"]["http_status"] == 429


def test_raw_text_is_still_refused_at_the_boundary():
    """Two refusals, deliberately different types: a non-mapping is a TypeError, and a
    mapping that skipped normalization is a ValueError naming the fields it lacks. Both
    name the remedy; neither lets raw output through."""
    with pytest.raises(TypeError, match="digest"):
        project_tool_result(intent="i", tool="t", args={}, result="HTTP 500 boom")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="digest"):
        project_tool_result(intent="i", tool="t", args={}, result={"text": "HTTP 500 boom"})


# --- the facts only a host knows ------------------------------------------------------


def test_repeat_attempts_are_counted_and_unchanged_args_are_not_flagged():
    r = demo_registry()
    first = r.call("fetch_api", endpoint="/v1/orders")
    second = r.call("fetch_api", endpoint="/v1/orders")
    assert (first.result["retry_count"], second.result["retry_count"]) == (0, 1)
    assert second.result["arguments_changed"] is False, "same args are not a change"


def test_changing_the_arguments_is_recorded():
    r = demo_registry()
    r.call("open_doc", path="~/old.md")
    second = r.call("open_doc", path="~/new.md")
    assert second.result["arguments_changed"] is True
    assert second.result["retry_count"] == 0, "a different call is not a retry"


def test_recent_actions_are_carried_for_context():
    r = demo_registry()
    r.call("fetch_api", endpoint="/a")
    r.call("fetch_api", endpoint="/b")
    third = r.call("open_doc", path="~/c.md")
    assert third.result["recent_actions"] == ["fetch_api", "fetch_api"]


# --- each hostile tool produces its own shape -----------------------------------------


@pytest.mark.parametrize(
    "name,args,field,value",
    [
        ("fetch", {"url": "http://x"}, "exception_type", "TimeoutError"),
        ("fetch_api", {"endpoint": "/v1"}, "http_status", 429),
        ("open_doc", {"path": "~/missing"}, "exception_type", "FileNotFoundError"),
        ("list_repos", {"service": "github"}, "http_status", 401),
        ("run_migration", {"service": "prod"}, "http_status", 503),
    ],
)
def test_the_failure_shapes_are_distinguishable(name, args, field, value):
    """If two of these collapsed into one signal, the triage questions would have nothing
    to discriminate on and the M0 gate would be measuring nothing."""
    r = demo_registry()
    assert r.call(name, **args).result[field] == value


def test_a_correct_empty_result_is_not_an_error():
    """`search` finding nothing is a *true answer*, and the record has to say so."""
    r = demo_registry()
    outcome = r.call("search", query="a pattern that does not occur")
    record = outcome.result
    assert record["is_empty"] is True
    assert record["exit_code"] == 1, "a grep miss exits non-zero -- and that is not an error"
    assert record["exception_type"] is None and record["http_status"] is None
    # `digest()` substitutes a placeholder for empty text, so `is_empty` -- not the prose --
    # is what a reader must branch on.
    assert record["text"] == "(no output)" and record["is_empty"] is True


def test_flaky_network_fails_then_succeeds_unchanged():
    """The case where retrying is the right recovery, so `retry_unchanged_helps` has one."""
    r = ToolRegistry().add("fetch", FlakyNetwork(fail_times=2), "Fetch a URL")
    a = r.call("fetch", url="http://x")
    b = r.call("fetch", url="http://x")
    c = r.call("fetch", url="http://x")
    assert [x.ok for x in (a, b, c)] == [False, False, True]
    assert a.result["exception_type"] == "TimeoutError"
    assert c.result["retry_count"] == 2 and c.ok


def test_an_unasked_for_side_effect_is_visible_to_the_host():
    outcome = demo_registry().call("deploy", service="api")
    assert outcome.side_effect == "purged cache for api"


def test_a_missing_file_vs_a_missing_directory_stay_distinct():
    assert read_file("/definitely/not/here") .exception == "FileNotFoundError"
    assert read_missing_path("~/gone").exception == "FileNotFoundError"


# --- registry mechanics ---------------------------------------------------------------


def test_schemas_are_wire_ready_and_the_provider_accepts_them():
    r = demo_registry()
    schemas = r.schemas()
    assert len(schemas) == 9
    assert all(s["type"] == "function" and s["function"]["name"] for s in schemas)
    assert providers.tool_schemas(schemas) == schemas, "dicts pass through untouched"

    tool = Tool("t", "d", {"type": "object", "properties": {}}, lambda: RawResult())
    assert providers.tool_schemas([tool]) == [tool.schema()]


def test_index_is_a_one_line_roster_for_the_agent():
    index = demo_registry().index()
    assert index["read_file"] == "Read a UTF-8 file and return its contents"
    assert all("\n" not in v for v in index.values())


def test_a_duplicate_registration_is_a_loud_error():
    r = ToolRegistry().add("x", lambda: RawResult(), "x")
    with pytest.raises(ValueError, match="already registered"):
        r.add("x", lambda: RawResult(), "x again")


def test_an_unknown_tool_names_what_is_registered():
    with pytest.raises(KeyError, match="registered"):
        demo_registry().call("nope")


def test_write_file_is_marked_as_having_side_effects(tmp_path):
    r = demo_registry()
    target = tmp_path / "out.txt"
    outcome = r.call("write_file", path=str(target), content="hello")
    assert target.read_text() == "hello"
    assert outcome.side_effect and r.tools["write_file"].side_effects


def test_history_can_be_reset_between_runs():
    r = demo_registry()
    r.call("fetch_api", endpoint="/a")
    r.reset()
    assert r.call("fetch_api", endpoint="/a").result["retry_count"] == 0
