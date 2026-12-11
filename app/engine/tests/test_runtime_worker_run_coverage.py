"""A batch accounts for every required output, not only for every worker it started.

The requirement this holds (handoff §14) is that "a coordinator must account for all required
outputs, including failed and abandoned assignments". The batch's five lists answer that by
*worker*: a caller could see that something was refused or skipped and still be unable to say which
of its outputs never arrived. `outputs` is the same batch read by output, one row per assignment in
the caller's own order, so the population cannot go missing between two readings.
"""
from integra_runtime import worker_run, workers


def assignment(task, scope=("Notes/a.md",), output="one"):
    return {"task": task, "scope": list(scope), "output": output}


def test_a_completed_batch_reports_every_required_output_by_name():
    """The ordinary case: three asks, three outputs, and the record says so in the caller's order."""
    registry = workers.Registry(limit=4)
    items = [assignment("read a", ("Notes/a.md",), "out-a"),
             assignment("read b", ("Notes/b.md",), "out-b"),
             assignment("read c", ("Notes/c.md",), "out-c")]

    out = worker_run.run(registry, items, owner="coordinator",
                         adapter=lambda item, stop: {"output": "done " + item["output"]})

    assert [row["index"] for row in out["outputs"]] == [0, 1, 2]
    assert [row["output"] for row in out["outputs"]] == ["out-a", "out-b", "out-c"]
    assert {row["state"] for row in out["outputs"]} == {"produced"}
    assert out["produced"] == ["out-a", "out-b", "out-c"]
    assert out["unproduced"] == []
    assert out["outputs_complete"] is True


def test_a_refused_assignment_leaves_its_own_output_unproduced_and_named():
    """A write collision refuses one ask: that output is unproduced, and the sibling still lands."""
    registry = workers.Registry(limit=4)
    holder = {"task": "hold the file", "scope": ["Notes/a.md"], "output": "holder",
              "writes": ["Notes/a.md"]}
    assert registry.spawn(holder, owner="someone else")["status"] == "spawned"

    overlap = {"task": "rewrite the file", "scope": ["Notes/a.md"], "output": "contested",
               "writes": ["Notes/a.md"]}
    other = assignment("draft the summary", ("Notes/b.md",), "summary")
    calls = []

    out = worker_run.run(registry, [overlap, other], owner="coordinator",
                         adapter=lambda item, stop: calls.append(item["output"]) or {"output": "ok"})

    assert calls == ["summary"]                       # the contested one never ran
    assert [row["output"] for row in out["unproduced"]] == ["contested"]
    assert out["unproduced"][0]["index"] == 0
    assert out["unproduced"][0]["state"] == "refused"
    assert out["unproduced"][0]["reason"] == "write_taken"
    assert out["produced"] == ["summary"]
    assert out["outputs_complete"] is False


def test_a_shared_assignment_is_not_a_delivery_by_this_batch():
    """Dedupe answers with another live worker's output: this batch cannot vouch for it.

    Reporting it `produced` would record as landed an output the batch never saw, which is the
    requirement's "unaccounted child work" one level down.
    """
    registry = workers.Registry(limit=4)
    inner = {}
    item = assignment("read the sources", ("Notes/b.md",), "shared-output")

    def adapter(same, stop):
        inner["batch"] = worker_run.run(registry, [item], owner="coordinator", adapter=adapter)
        return {"output": "read it"}

    worker_run.run(registry, [item], owner="coordinator", adapter=adapter)

    shared = inner["batch"]
    assert [row["state"] for row in shared["outputs"]] == ["shared"]
    assert shared["produced"] == []
    assert [row["output"] for row in shared["unproduced"]] == ["shared-output"]
    assert shared["outputs_complete"] is False


def test_failed_and_deadline_skipped_outputs_are_both_accounted_for():
    """Two different ways to lose an output, each named with its own reason, beside one delivery."""
    registry = workers.Registry(limit=4)
    items = [assignment("read a", ("Notes/a.md",), "out-a"),
             assignment("read b", ("Notes/b.md",), "out-b")]

    def adapter(item, stop):
        if item["output"] == "out-b":
            raise RuntimeError("the provider refused the request")
        return {"output": "ok"}

    out = worker_run.run(registry, items, owner="coordinator", adapter=adapter)

    assert [row["output"] for row in out["outputs"]] == ["out-a", "out-b"]
    assert out["produced"] == ["out-a"]
    assert [row["state"] for row in out["unproduced"]] == ["failed"]
    assert out["unproduced"][0]["reason"] == "adapter_failed"

    # A passed deadline abandons the ask rather than losing it silently: created, cancelled, and
    # still one row in `outputs`.
    late = worker_run.run(registry, [assignment("read c", ("Notes/c.md",), "out-c")],
                          owner="coordinator", adapter=lambda item, stop: {"output": "ok"},
                          deadline=0)
    assert [row["state"] for row in late["outputs"]] == ["skipped"]
    assert late["unproduced"][0]["reason"] == "deadline"
    assert late["outputs_complete"] is False


def test_an_assignment_that_names_no_output_is_unstated_rather_than_delivered():
    """Nothing to check for is not a delivery: the reading must not default to `produced`."""
    registry = workers.Registry(limit=4)

    out = worker_run.run(registry, [{"task": "think", "scope": ["Notes/a.md"]}],
                         owner="coordinator", adapter=lambda item, stop: {"output": "thought"})

    assert [row["state"] for row in out["outputs"]] == ["unstated"]
    assert out["produced"] == []
    assert out["outputs_complete"] is False


def test_a_settlement_with_no_output_text_is_not_a_delivery():
    """An adapter that observes the deadline returns empty instead of raising; that is not output.

    Reading it as produced is the silence-as-delivery this record exists to refuse, and both
    shipped backends can return empty output after `stop()` answers True.
    """
    registry = workers.Registry(limit=4)
    now = [0]

    def adapter(item, stop):
        now[0] = 2
        assert stop()
        return {"output": ""}

    out = worker_run.run(registry, [assignment("draft", ("Notes/a.md",), "summary")],
                         owner="coordinator", adapter=adapter, deadline=1, clock=lambda: now[0])

    assert [row["state"] for row in out["outputs"]] == ["empty"]
    assert out["unproduced"][0]["reason"] == "no_output"
    assert out["produced"] == []
    assert out["outputs_complete"] is False


def test_a_blank_output_name_is_unstated_like_a_missing_one():
    """`""` and whitespace are not names: counting them delivered invents an output nobody asked for."""
    registry = workers.Registry(limit=4)

    for name in ("", "   "):
        out = worker_run.run(registry, [assignment("draft", ("Notes/a.md",), name)],
                             owner="coordinator", adapter=lambda item, stop: {"output": "answer"})
        assert [row["state"] for row in out["outputs"]] == ["unstated"], repr(name)
        assert out["produced"] == [], repr(name)
        assert out["outputs_complete"] is False, repr(name)
