"""Increment 9's worker registry: dedupe, ownership, nesting, cancellation and accounted usage."""
import pytest

from integra_runtime import workers


def assignment(task="read the sources", scope=("Notes/a.md",), output="worker-1"):
    return {"task": task, "scope": list(scope), "output": output}


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        self.now += 1.0
        return self.now


def test_an_equivalent_assignment_joins_the_live_worker_instead_of_starting_a_second():
    registry = workers.Registry(limit=3)
    first = registry.spawn({"task": "read  the sources", "scope": ["Notes/b.md", "Notes/a.md"],
                            "output": "worker-1"}, owner="coordinator")
    assert first["status"] == "spawned"

    second = registry.spawn({"task": "read the sources", "scope": ["Notes/a.md", "Notes/b.md"],
                             "output": "worker-1"}, owner="coordinator")
    assert second["status"] == "deduplicated"
    assert second["worker"] == first["worker"]
    assert second["owner"] == "coordinator"
    assert len(registry.live()) == 1

    other = registry.spawn(assignment(scope=("Notes/a.md", "Notes/c.md")), owner="coordinator")
    assert other["status"] == "spawned"
    assert other["worker"] != first["worker"]
    assert len(registry.live()) == 2


def test_the_ceiling_refuses_and_records_nothing_until_a_slot_frees():
    registry = workers.Registry(limit=2)
    a = registry.spawn(assignment(output="a"), owner="coordinator")
    b = registry.spawn(assignment(output="b"), owner="coordinator")
    refused = registry.spawn(assignment(output="c"), owner="coordinator")
    assert refused["status"] == "refused"
    assert refused["reason"] == "limit"
    assert (refused["live"], refused["limit"]) == (2, 2)
    assert "worker" not in refused
    assert len(registry.record()["workers"]) == 2

    assert registry.settle(a["worker"], owner="coordinator", usage={
        "input_tokens": 10, "output_tokens": 5, "usd": 0.01})["status"] == "settled"
    again = registry.spawn(assignment(output="c"), owner="coordinator")
    assert again["status"] == "spawned"
    assert len(registry.live()) == 2
    assert b["worker"] in [worker["id"] for worker in registry.live()]


def test_a_childs_depth_is_its_parents_and_nesting_stops_at_the_cap():
    registry = workers.Registry(limit=9, max_depth=1)
    root = registry.spawn(assignment(output="root"), owner="coordinator")
    child = registry.spawn(assignment(output="child"), owner="coordinator", parent=root["worker"])
    assert child["status"] == "spawned"
    assert child["depth"] == 1

    # A caller cannot claim a shallower depth for a grandchild.
    grandchild = registry.spawn(assignment(output="grandchild"), owner="coordinator",
                                parent=child["worker"], depth=0)
    assert grandchild["status"] == "refused"
    assert grandchild["reason"] == "depth"
    assert grandchild["depth"] == 2 and grandchild["max_depth"] == 1
    assert len(registry.record()["workers"]) == 2


def test_a_worker_is_settled_only_by_its_owner_and_only_once():
    registry = workers.Registry()
    started = registry.spawn(assignment(), owner="alpha")
    refused = registry.settle(started["worker"], owner="beta", usage={
        "input_tokens": 1, "output_tokens": 1, "usd": 0.001})
    assert refused["status"] == "not_owner"
    assert registry.get(started["worker"])["status"] == "live"

    settled = registry.settle(started["worker"], owner="alpha", usage={
        "input_tokens": 100, "output_tokens": 20, "usd": 0.5})
    assert settled["status"] == "settled"
    twice = registry.settle(started["worker"], owner="alpha", usage={
        "input_tokens": 100, "output_tokens": 20, "usd": 0.5})
    assert twice["status"] == "not_live"
    assert registry.summary()["usage"]["input_tokens"] == 100
    assert registry.summary()["usage"]["usd"] == 0.5


def test_usage_that_was_not_reported_is_unknown_rather_than_zero():
    registry = workers.Registry()
    silent = registry.spawn(assignment(output="silent"), owner="coordinator")
    partial = registry.spawn(assignment(output="partial"), owner="coordinator")
    registry.settle(silent["worker"], owner="coordinator", status="done", usage=None)
    result = registry.settle(partial["worker"], owner="coordinator", usage={"input_tokens": 40})
    assert result["usage_unknown"] is True
    assert result["missing"] == ["output_tokens", "usd"]

    summary = registry.summary()
    assert summary["usage"]["input_tokens"] == 40
    assert summary["usage_complete"] is False
    assert sorted(entry["worker"] for entry in summary["usage_unknown"]) == \
        sorted([silent["worker"], partial["worker"]])
    assert summary["usage_unknown"][-1]["missing"] == ["output_tokens", "usd"]


def test_cancelling_a_parent_cancels_its_children_and_names_the_ancestor():
    registry = workers.Registry(limit=9, max_depth=2)
    root = registry.spawn(assignment(output="root"), owner="coordinator")
    child = registry.spawn(assignment(output="child"), owner="coordinator", parent=root["worker"])
    grandchild = registry.spawn(assignment(output="grandchild"), owner="coordinator",
                                parent=child["worker"])
    sibling = registry.spawn(assignment(output="sibling"), owner="coordinator")

    cancelled = registry.cancel(root["worker"], owner="coordinator", reason="the input changed")
    assert cancelled["status"] == "cancelled"
    assert sorted(cancelled["workers"]) == sorted([root["worker"], child["worker"],
                                                   grandchild["worker"]])
    assert registry.get(grandchild["worker"])["cancelled_by"] == root["worker"]
    assert registry.get(grandchild["worker"])["cancel_reason"] == "the input changed"
    assert registry.get(sibling["worker"])["status"] == "live"

    # A cancelled worker cannot be settled afterwards, so no usage is invented for it.
    assert registry.settle(child["worker"], owner="coordinator", usage={
        "input_tokens": 5, "output_tokens": 5, "usd": 0.01})["status"] == "not_live"
    summary = registry.summary()
    assert summary["counts"]["cancelled"] == 3
    assert summary["counts"]["live"] == 1
    assert summary["unaccounted"] == [sibling["worker"]]
    assert sorted(entry["worker"] for entry in summary["usage_unknown"]) == \
        sorted([root["worker"], child["worker"], grandchild["worker"]])


def test_a_sibling_cannot_cancel_another_owners_worker():
    registry = workers.Registry()
    mine = registry.spawn(assignment(output="mine"), owner="alpha")
    theirs = registry.spawn(assignment(output="theirs"), owner="beta")
    refused = registry.cancel(theirs["worker"], owner="alpha")
    assert refused["status"] == "not_owner"
    assert registry.get(theirs["worker"])["status"] == "live"
    assert registry.cancel(mine["worker"], owner="alpha")["status"] == "cancelled"


def test_a_parent_owned_by_someone_else_cannot_be_delegated_under():
    registry = workers.Registry(limit=9, max_depth=1)
    theirs = registry.spawn(assignment(output="theirs"), owner="beta")
    refused = registry.spawn(assignment(output="child"), owner="alpha", parent=theirs["worker"])
    assert refused["status"] == "refused"
    assert refused["reason"] == "not_owner"
    assert len(registry.record()["workers"]) == 1


def test_a_restored_record_abandons_the_workers_that_were_live():
    registry = workers.Registry(limit=2, clock=Clock())
    finished = registry.spawn(assignment(output="finished"), owner="coordinator")
    registry.settle(finished["worker"], owner="coordinator", usage={
        "input_tokens": 7, "output_tokens": 3, "usd": 0.02})
    interrupted = registry.spawn(assignment(output="interrupted"), owner="coordinator")

    restored = workers.Registry.restore(registry.record())
    assert restored.get(finished["worker"])["status"] == "done"
    survivor = restored.get(interrupted["worker"])
    assert survivor["status"] == "abandoned"
    assert survivor["abandoned_reason"] == "the record was restored, so its writer is gone"
    assert survivor["usage_unknown"] is True

    summary = restored.summary()
    assert summary["counts"]["abandoned"] == 1
    assert summary["unaccounted"] == [interrupted["worker"]]
    assert summary["usage"]["usd"] == 0.02
    assert summary["usage_complete"] is False

    # A restored registry keeps counting from the ids it was given.
    fresh = restored.spawn(assignment(output="after-restart"), owner="coordinator")
    assert fresh["status"] == "spawned"
    assert fresh["worker"] not in (finished["worker"], interrupted["worker"])


def test_an_assignment_needs_a_task_and_a_scope_is_a_set_of_paths():
    with pytest.raises(ValueError):
        workers.assignment_key({"task": "   ", "scope": ["a"]})
    assert workers.assignment_key({"task": "same", "scope": "a.md", "output": "x"}) == \
        workers.assignment_key({"task": "same", "scope": ["a.md", "a.md"], "output": "x"})
    assert workers.assignment_key({"task": "same", "scope": ["a.md"], "output": "x"}) != \
        workers.assignment_key({"task": "same", "scope": ["a.md"], "output": "y"})
    with pytest.raises(TypeError):
        workers.assignment_key({"task": "same", "scope": 5})


def test_cancelling_through_a_settled_stage_still_stops_its_live_children():
    registry = workers.Registry(limit=9, max_depth=3)
    root = registry.spawn(assignment(output="root"), owner="coordinator")
    stage = registry.spawn(assignment(output="stage"), owner="coordinator", parent=root["worker"])
    leaf = registry.spawn(assignment(output="leaf"), owner="coordinator", parent=stage["worker"])
    registry.settle(stage["worker"], owner="coordinator", usage={
        "input_tokens": 9, "output_tokens": 1, "usd": 0.03})

    cancelled = registry.cancel(root["worker"], owner="coordinator")
    assert cancelled["status"] == "cancelled"
    assert sorted(cancelled["workers"]) == sorted([root["worker"], leaf["worker"]])
    assert registry.get(leaf["worker"])["status"] == "cancelled"
    assert registry.get(leaf["worker"])["cancelled_by"] == root["worker"]
    # The stage that had already settled keeps its own outcome and its own usage.
    assert registry.get(stage["worker"])["status"] == "done"
    summary = registry.summary()
    assert summary["counts"]["done"] == 1
    assert summary["counts"]["cancelled"] == 2
    assert summary["usage"]["usd"] == 0.03


def test_data_returned_by_a_reader_cannot_change_the_accounting():
    registry = workers.Registry()
    started = registry.spawn(assignment(), owner="alpha")
    other = registry.spawn(assignment(output="other"), owner="alpha")
    settled = registry.settle(started["worker"], owner="alpha", usage={
        "input_tokens": 1, "output_tokens": 1, "usd": 1})
    settled["usage"]["usd"] = 42
    registry.get(started["worker"])["usage"]["usd"] = 42
    registry.get(started["worker"])["status"] = "done"
    registry.live()[0]["owner"] = "somebody-else"
    registry.record()["workers"][0]["usage"]["usd"] = 42

    assert registry.summary()["usage"]["usd"] == 1
    assert registry.get(started["worker"])["status"] == "done"
    assert registry.get(other["worker"])["owner"] == "alpha"


def test_a_negative_or_non_finite_figure_is_unknown_rather_than_usage():
    registry = workers.Registry()
    started = registry.spawn(assignment(), owner="coordinator")
    result = registry.settle(started["worker"], owner="coordinator", usage={
        "input_tokens": -10, "output_tokens": 4, "usd": float("nan")})
    assert result["usage_unknown"] is True
    assert sorted(result["missing"]) == ["input_tokens", "usd"]
    assert result["usage"] == {"output_tokens": 4}
    summary = registry.summary()
    assert summary["usage"]["input_tokens"] == 0
    assert summary["usage"]["output_tokens"] == 4
    assert summary["usage"]["usd"] == 0
    assert summary["usage_complete"] is False


def test_an_empty_registry_reports_no_usage_as_complete_rather_than_unknown():
    summary = workers.Registry(limit=3, max_depth=2).summary()
    assert summary["counts"] == {"live": 0, "done": 0, "failed": 0, "cancelled": 0,
                                 "abandoned": 0}
    assert summary["unaccounted"] == []
    assert summary["usage_unknown"] == []
    assert summary["usage"] == {"input_tokens": 0, "output_tokens": 0, "usd": 0}
    assert summary["usage_complete"] is False


def test_a_failed_worker_is_accounted_and_still_contributes_what_it_reported():
    registry = workers.Registry()
    started = registry.spawn(assignment(), owner="coordinator")
    result = registry.settle(started["worker"], owner="coordinator", status="failed",
                             usage={"input_tokens": 30, "output_tokens": 0, "usd": 0.004})
    assert result["state"] == "failed"
    summary = registry.summary()
    assert summary["counts"]["failed"] == 1
    assert summary["accounted"] == 1
    assert summary["unaccounted"] == []
    assert summary["usage"] == {"input_tokens": 30, "output_tokens": 0, "usd": 0.004}
    assert summary["usage_complete"] is True


# --- overlapping writes and fresh revisions (increment 9's "conflicting commits" clause) ---------


def writer(paths, task="write the section", base=None, output="worker-1"):
    body = {"task": task, "scope": list(paths), "output": output, "writes": list(paths)}
    if base is not None:
        body["base_revision"] = base
    return body


def test_two_workers_that_would_write_the_same_path_are_not_both_started():
    registry = workers.Registry(limit=4)
    first = registry.spawn(writer(["Notes/a.md"], task="rewrite the intro"), owner="coordinator")
    assert first["status"] == "spawned"

    # A *different* assignment on the same path: dedupe cannot see this, and both would write
    # Notes/a.md, so the later settle would overwrite the earlier one silently.
    second = registry.spawn(writer(["Notes/a.md"], task="add a citation"), owner="coordinator")
    assert second["status"] == "refused"
    assert second["reason"] == "write_taken"
    assert second["path"] == "Notes/a.md"
    assert second["worker"] == first["worker"]
    assert second["owner"] == "coordinator"
    assert len(registry.live()) == 1
    assert registry.get("w2") is None

    # The same two assignments against different paths are not a conflict.
    other = registry.spawn(writer(["Notes/b.md"], task="add a citation"), owner="coordinator")
    assert other["status"] == "spawned"
    assert len(registry.live()) == 2


def test_a_refused_write_claim_costs_no_ceiling_slot_and_records_nothing():
    registry = workers.Registry(limit=2)
    registry.spawn(writer(["Notes/a.md"], task="first"), owner="coordinator")

    refused = registry.spawn(writer(["Notes/a.md"], task="second"), owner="coordinator")
    assert refused["reason"] == "write_taken"

    # The refusal recorded nothing, so the ceiling still has room for work that does not conflict.
    # A refusal that had consumed a slot would read here as `limit`.
    room = registry.spawn(writer(["Notes/b.md"], task="third"), owner="coordinator")
    assert room["status"] == "spawned"
    assert room["live"] == 2
    assert registry.summary()["counts"]["live"] == 2


def test_a_base_revision_the_path_has_moved_past_is_refused_before_the_work():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "mtime:2")

    stale = registry.spawn(writer(["Notes/a.md"], base="mtime:1"), owner="coordinator")
    assert stale["status"] == "refused"
    assert stale["reason"] == "stale_base"
    assert stale["base"] == "mtime:1"
    assert stale["current"] == "mtime:2"
    assert registry.live() == []

    # The control: the worker that read the current revision is started. Without it this test would
    # pass on a registry that refused every declared base.
    fresh = registry.spawn(writer(["Notes/a.md"], base="mtime:2"), owner="coordinator")
    assert fresh["status"] == "spawned"


def test_a_worker_whose_path_moved_under_it_settles_not_integrated():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "mtime:1")
    spawned = registry.spawn(writer(["Notes/a.md"], base="mtime:1"), owner="coordinator")
    worker = spawned["worker"]

    # Something else wrote the path while the worker held it - a person editing the note, or
    # another host. The registry is told the revision that is now there.
    registry.observe("Notes/a.md", "mtime:9")

    settled = registry.settle(worker, owner="coordinator", status="done",
                              usage={"input_tokens": 10, "output_tokens": 5, "usd": 0.001},
                              revision="mtime:10")
    assert settled["status"] == "settled"
    assert settled["state"] == "failed"
    assert settled["requested"] == "done"
    assert settled["reason"] == "stale_revision"
    assert settled["integrated"] is False
    assert settled["stale"] == [{"path": "Notes/a.md", "base": "mtime:1", "current": "mtime:9"}]

    # The collision is accounted, not free, and the path keeps the revision the other writer gave it.
    assert settled["usage"] == {"input_tokens": 10, "output_tokens": 5, "usd": 0.001}
    summary = registry.summary()
    assert summary["revisions"]["Notes/a.md"] == "mtime:9"
    assert summary["usage"]["input_tokens"] == 10
    assert summary["conflicts"] == [{"worker": worker, "stale": settled["stale"]}]
    assert registry.get(worker)["integrated"] is False


def test_a_clean_settle_advances_the_revision_and_frees_the_path():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "mtime:1")
    first = registry.spawn(writer(["Notes/a.md"], base="mtime:1"), owner="coordinator")

    settled = registry.settle(first["worker"], owner="coordinator", revision="mtime:2")
    assert settled["integrated"] is True
    assert settled["state"] == "done"
    assert settled["revisions"] == {"Notes/a.md": "mtime:2"}
    assert registry.summary()["conflicts"] == []

    # The claim is released and the revision advanced, so the path can be written again from what
    # was just recorded — while a worker still holding the old base is refused.
    fresh = registry.spawn(writer(["Notes/a.md"], task="next pass", base="mtime:2"),
                           owner="coordinator")
    assert fresh["status"] == "spawned"
    held = registry.spawn(writer(["Notes/a.md"], task="late pass", base="mtime:1"),
                          owner="coordinator")
    assert held["status"] == "refused"
    assert held["reason"] == "write_taken"      # `fresh` holds the path now
    registry.cancel(fresh["worker"], owner="coordinator")
    late = registry.spawn(writer(["Notes/a.md"], task="late pass", base="mtime:1"),
                          owner="coordinator")
    assert late["status"] == "refused"
    assert late["reason"] == "stale_base"
    assert late["current"] == "mtime:2"


def test_a_settle_with_no_revision_clears_what_was_known_rather_than_keeping_it():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "mtime:1")
    spawned = registry.spawn(writer(["Notes/a.md"], base="mtime:1"), owner="coordinator")

    # The worker does not say what revision it produced, so the recorded one no longer describes
    # the file. Keeping `mtime:1` standing would refuse the next worker against a dead fact.
    settled = registry.settle(spawned["worker"], owner="coordinator")
    assert settled["integrated"] is True
    assert settled["revisions"] == {"Notes/a.md": None}
    assert registry.summary()["revisions"]["Notes/a.md"] is None

    after = registry.spawn(writer(["Notes/a.md"], task="second pass", base="mtime:1"),
                           owner="coordinator")
    assert after["status"] == "spawned"


def test_a_partly_stale_write_set_integrates_none_of_its_paths():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "mtime:1")
    registry.observe("Notes/b.md", "mtime:1")
    spawned = registry.spawn(writer(["Notes/a.md", "Notes/b.md"],
                                    base={"Notes/a.md": "mtime:1", "Notes/b.md": "mtime:1"}),
                             owner="coordinator")

    registry.observe("Notes/b.md", "mtime:5")
    settled = registry.settle(spawned["worker"], owner="coordinator", revision="mtime:2")

    assert settled["state"] == "failed"
    assert settled["stale"] == [{"path": "Notes/b.md", "base": "mtime:1", "current": "mtime:5"}]
    # Nothing advanced: one moved path means the change as a whole did not land, so the path that
    # would have been fine keeps the revision it had rather than claiming a write nobody read.
    revisions = registry.summary()["revisions"]
    assert revisions["Notes/a.md"] == "mtime:1"
    assert revisions["Notes/b.md"] == "mtime:5"


def test_observed_revisions_survive_a_restore():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "mtime:7")
    restored = workers.Registry.restore(registry.record())

    assert restored.summary()["revisions"]["Notes/a.md"] == "mtime:7"
    # A restart that forgot the revision would hand a stale base a clean settle, which is the
    # defect this reading exists to catch.
    refused = restored.spawn(writer(["Notes/a.md"], base="mtime:1"), owner="coordinator")
    assert refused["status"] == "refused"
    assert refused["reason"] == "stale_base"
    assert refused["current"] == "mtime:7"


def test_a_write_set_is_a_list_of_paths_and_blank_entries_are_not_paths():
    assert workers.write_paths({"writes": ["Notes/a.md", "", "  ", "Notes/a.md"]}) == ["Notes/a.md"]
    assert workers.write_paths({"writes": "Notes/a.md"}) == ["Notes/a.md"]
    assert workers.write_paths({}) == []
    with pytest.raises(TypeError):
        workers.write_paths({"writes": 7})
