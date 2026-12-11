"""Increment 9's execution half: a batch of admitted workers, run through an adapter.

The registry's own tests prove the decisions; these prove that an assignment actually travels
through them — one execution per equivalent assignment, a settlement exactly once, a cancelled
worker not resurrected by the adapter returning late, a deadline that leaves no slot held, and usage
that a worker did not state staying unknown.
"""
import pytest

from integra_runtime import worker_run, workers


def assignment(task="read the sources", scope=("Notes/a.md",), output="worker-1"):
    return {"task": task, "scope": list(scope), "output": output}


def test_a_second_batch_while_one_runs_shares_its_worker_instead_of_starting_another():
    """The registry's dedupe, reached the way a host reaches it: two asks while one runs.

    Sequentially two identical assignments are two runs — the first has settled, and a settled
    worker is not a live one. The case dedupe exists for is the second ask arriving *while* the
    first still runs, which is what this drives: a batch asked from inside the running adapter.
    """
    registry = workers.Registry(limit=4)
    calls, inner = [], {}

    def adapter(item, stop):
        calls.append(item["task"])
        inner["batch"] = worker_run.run(registry, [assignment(task="read  the sources",
                                                             scope=["Notes/b.md", "Notes/a.md"])],
                                        owner="coordinator", adapter=adapter)
        return {"output": "read it", "usage": {"input_tokens": 5, "output_tokens": 7, "usd": 0.0}}

    out = worker_run.run(registry,
                         [assignment(task="read  the sources", scope=["Notes/b.md", "Notes/a.md"])],
                         owner="coordinator", adapter=adapter)

    assert calls == ["read  the sources"]                      # one adapter call, not two
    assert out["shared"] == []                                  # the outer batch started its own
    assert inner["batch"]["ran"] == []
    assert inner["batch"]["shared"][0]["worker"] == out["ran"][0]["worker"]
    assert inner["batch"]["shared"][0]["reason"] == "the same assignment is already live"
    assert len(registry.live()) == 0                            # settled, not left holding a slot
    assert registry.summary()["counts"]["done"] == 1
    assert out["usage"]["input_tokens"] == 5 and out["usage_complete"] is True


def test_a_worker_cannot_start_beside_the_adapter_that_is_still_running():
    """The reservation, not the worker's status, is what keeps a cancelled worker's work exclusive.

    Inside the adapter the worker is cancelled — a coordinator's decision — and the same assignment
    asks to start again. It must not: the adapter is still in the middle of its work, so two
    executions of the same assignment would overlap. Without the reservation the registry answers
    `spawned` here, which is the defect this pins.
    """
    registry = workers.Registry(limit=4)
    seen = {}
    item = assignment(output="worker-1")

    def adapter(same, stop):
        me = registry.live()[0]["id"]
        seen["cancel"] = registry.cancel(me, owner="coordinator", reason="the owner stopped it")
        seen["beside"] = registry.spawn(item, owner="coordinator")["status"]
        return {"output": "late answer"}

    out = worker_run.run(registry, [item], owner="coordinator", adapter=adapter)

    assert seen["cancel"]["status"] == "cancelled"
    # The claim is that no second execution started, whichever refusal the registry words it
    # with (`deduplicated` naming this worker, or `refused reason=stopping`): never `spawned`.
    assert seen["beside"] != "spawned"
    assert len(registry.record()["workers"]) == 1
    assert out["ran"][0]["state"] == "cancelled"
    assert out["ran"][0]["reason"] == "not_live"
    assert out["ran"][0]["reason_text"] == "the worker was settled outside this batch"
    assert registry.get("w1")["status"] == "cancelled"           # not resurrected as `done`


def test_an_adapter_that_raises_settles_its_worker_failed_and_the_batch_continues():
    registry = workers.Registry(limit=4)
    calls = []

    def adapter(item, stop):
        calls.append(item["output"])
        if item["output"] == "worker-1":
            raise RuntimeError("the endpoint answered 503")
        return {"output": "second answer", "usage": {"input_tokens": 1, "output_tokens": 1, "usd": 0}}

    out = worker_run.run(registry, [assignment(), assignment(task="other", scope=["Notes/c.md"],
                                                             output="worker-2")],
                         owner="coordinator", adapter=adapter)

    assert calls == ["worker-1", "worker-2"]                    # the failure did not end the batch
    failed, done = out["ran"]
    assert failed["state"] == "failed" and failed["reason"] == "adapter_failed"
    assert "503" in failed["reason_text"]
    assert done["state"] == "done"
    assert out["usage_complete"] is False                       # the failed worker stated nothing
    assert registry.summary()["counts"]["failed"] == 1


def test_a_failed_settlement_does_not_integrate_a_write_and_says_why():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "rev-1")

    def adapter(item, stop):
        return {"status": "failed", "reason": "no evidence found", "output": "nothing"}

    item = {"task": "read them", "scope": ["Notes/a.md"], "writes": ["Notes/a.md"],
            "base_revision": {"Notes/a.md": "rev-1"}, "output": "worker-1"}
    out = worker_run.run(registry, [item], owner="coordinator", adapter=adapter)

    row = out["ran"][0]
    assert row["state"] == "failed"
    assert row["integrated"] is False
    assert registry.get(row["worker"])["status"] == "failed"


def test_a_write_is_integrated_against_the_revision_the_worker_read():
    registry = workers.Registry(limit=4)
    registry.observe("Notes/a.md", "rev-1")

    def adapter(item, stop):
        registry.observe("Notes/a.md", "rev-2")                  # something else wrote it meanwhile
        return {"output": "my edit", "revision": "rev-3"}

    item = {"task": "edit it", "scope": ["Notes/a.md"], "writes": ["Notes/a.md"],
            "base_revision": {"Notes/a.md": "rev-1"}, "output": "worker-1"}
    out = worker_run.run(registry, [item], owner="coordinator", adapter=adapter)

    row = out["ran"][0]
    assert row["state"] == "failed" and row["reason"] == "stale_revision"
    assert "not integrated" in row["reason_text"]
    assert registry.get(row["worker"])["usage_unknown"] is True


def test_a_passed_deadline_ends_the_batch_and_leaves_no_slot_held():
    registry = workers.Registry(limit=4)
    clock = [0.0]
    now = lambda: clock[0]                            # noqa: E731 - a reading, not a name
    calls = []

    def adapter(item, stop):
        calls.append(item["output"])
        clock[0] = 500.0
        return {"output": "done"}

    out = worker_run.run(registry, [assignment(), assignment(task="second", scope=["Notes/b.md"],
                                                             output="worker-2")],
                         owner="coordinator", adapter=adapter, deadline=100.0, clock=now)

    assert calls == ["worker-1"]
    assert out["stopped"] == "deadline"
    assert out["skipped"] and out["skipped"][0]["reason"] == "deadline"
    assert registry.get(out["skipped"][0]["worker"])["status"] == "cancelled"
    assert registry.live() == []                                # the slot is free again


def test_an_adapter_sees_a_stop_when_its_worker_was_cancelled():
    registry = workers.Registry(limit=4)
    seen = {}

    def adapter(item, stop):
        seen["before"] = stop()
        registry.cancel(registry.live()[0]["id"], owner="coordinator")
        seen["after"] = stop()
        return {"output": "kept going anyway"}

    worker_run.run(registry, [assignment()], owner="coordinator", adapter=adapter)

    assert seen == {"before": False, "after": True}


def test_the_registrys_ceiling_is_reported_rather_than_raised():
    registry = workers.Registry(limit=1)
    holder = registry.spawn(assignment(task="held", scope=["Notes/z.md"], output="held"),
                            owner="someone-else")
    assert holder["status"] == "spawned"
    calls = []

    def adapter(item, stop):
        calls.append(item["output"])
        return {"output": "x"}

    out = worker_run.run(registry, [assignment()], owner="coordinator", adapter=adapter)

    assert calls == []                                          # nothing ran beside the holder
    assert out["refused"][0]["reason"] == "limit"
    assert "ceiling" in out["refused"][0]["reason_text"]


def test_a_batch_needs_an_owner_and_an_adapter():
    registry = workers.Registry()
    with pytest.raises(worker_run.RunError):
        worker_run.run(registry, [assignment()], owner="  ", adapter=lambda a, s: None)
    with pytest.raises(worker_run.RunError):
        worker_run.run(registry, [assignment()], owner="coordinator", adapter=None)
    with pytest.raises(worker_run.RunError):
        worker_run.run(registry, [assignment()], owner="coordinator",
                       adapter=lambda a, s: None, deadline="soon")


def test_a_batch_that_is_not_assignments_is_refused_before_anything_is_spawned():
    """The ask is checked whole, so a row nobody can read costs no work and no books.

    Read inside the loop, a non-object row raises out of `_about` only after the rows before it have
    run and settled: the caller gets an exception instead of a record, and the work that did happen
    is unaccounted — the one outcome increment 9's evidence clause forbids.
    """
    registry = workers.Registry()
    calls = []

    def adapter(item, stop):
        calls.append(item["output"])
        return {"output": "x"}

    for bad in ("read the sources", {"task": "a batch as one assignment"}, [], 5, None):
        with pytest.raises(worker_run.RunError):
            worker_run.run(registry, bad, owner="coordinator", adapter=adapter)

    assert calls == []
    assert registry.live() == []


def test_a_malformed_row_after_a_good_one_names_it_and_starts_nothing():
    registry = workers.Registry()
    calls = []

    def adapter(item, stop):
        calls.append(item["output"])
        return {"output": "x"}

    with pytest.raises(worker_run.RunError) as err:
        worker_run.run(registry, [assignment(), "later"], owner="coordinator", adapter=adapter)

    assert "assignment 1" in str(err.value)
    assert calls == []
    assert registry.live() == []


def test_a_failed_adapter_names_every_figure_the_total_is_missing():
    """`usage_complete` says the total is short; `missing_usage` says what is short."""

    def adapter(item, stop):
        raise RuntimeError("the endpoint refused the request")

    out = worker_run.run(workers.Registry(), [assignment()], owner="coordinator", adapter=adapter)

    assert out["ran"][0]["reason"] == "adapter_failed"
    assert out["usage_complete"] is False
    assert out["usage"] == {"input_tokens": 0, "output_tokens": 0, "usd": 0}
    assert out["missing_usage"] == ["input_tokens", "output_tokens", "usd"]


def test_a_partial_usage_names_only_the_figure_it_could_not_add():
    def adapter(item, stop):
        return {"output": "x", "usage": {"input_tokens": 5}}

    out = worker_run.run(workers.Registry(), [assignment()], owner="coordinator", adapter=adapter)

    assert out["usage"]["input_tokens"] == 5
    assert out["usage_complete"] is False
    assert out["missing_usage"] == ["output_tokens", "usd"]


def test_a_batch_that_reported_every_figure_names_nothing_missing():
    def adapter(item, stop):
        return {"output": "x", "usage": {"input_tokens": 5, "output_tokens": 7, "usd": 0.01}}

    out = worker_run.run(workers.Registry(), [assignment()], owner="coordinator", adapter=adapter)

    assert out["usage_complete"] is True
    assert out["missing_usage"] == []
    assert out["usage"] == {"input_tokens": 5, "output_tokens": 7, "usd": 0.01}
