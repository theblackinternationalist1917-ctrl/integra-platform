

from integra_runtime import worker_run, workers


def assignment(task="read the sources", scope=("Notes/a.md",), output="worker-1"):
    return {"task": task, "scope": list(scope), "output": output}


def about(index, task, output):
    """The assignment identity a batch row is expected to carry."""
    return {"index": index, "task": task, "output": output}


def test_a_refused_assignment_is_named_so_the_caller_knows_which_one_it_was():
    """A refusal keyed on worker id alone is unactionable: the caller cannot tell which ask it lost.

    A live worker from another owner holds `Notes/a.md`, so the batch's first assignment — a different
    task writing the same path — is refused `write_taken`. The row must name *that* assignment by its
    position in the caller's list, and the second assignment still runs, so the index is the caller's
    own position rather than a rank among the rows that survived.
    """
    registry = workers.Registry(limit=4)
    holder = {"task": "hold the file", "scope": ["Notes/a.md"], "output": "holder",
              "writes": ["Notes/a.md"]}
    assert registry.spawn(holder, owner="someone else")["status"] == "spawned"

    overlap = {"task": "rewrite the file", "scope": ["Notes/a.md"], "output": "one",
               "writes": ["Notes/a.md"]}
    other = {"task": "draft the summary", "scope": ["Notes/b.md"], "output": "two"}
    calls = []

    out = worker_run.run(registry, [overlap, other], owner="coordinator",
                         adapter=lambda item, stop: calls.append(item["output"]) or {"output": "ok"})

    assert calls == ["two"]                                     # the refused one never ran
    assert [row["assignment"] for row in out["refused"]] == [
        about(0, "rewrite the file", "one")]
    assert out["refused"][0]["reason"] == "write_taken"
    assert out["refused"][0]["path"] == "Notes/a.md"
    assert [row["assignment"] for row in out["ran"]] == [about(1, "draft the summary", "two")]


def test_a_shared_row_names_the_assignment_the_live_worker_answered():
    """The dedupe answer is the live worker's; the caller still has to know which ask it answers."""
    registry = workers.Registry(limit=4)
    inner = {}
    item = assignment(task="read  the sources", scope=["Notes/b.md", "Notes/a.md"])

    def adapter(same, stop):
        inner["batch"] = worker_run.run(registry, [item], owner="coordinator", adapter=adapter)
        return {"output": "read it"}

    worker_run.run(registry, [item], owner="coordinator", adapter=adapter)

    assert [row["assignment"] for row in inner["batch"]["shared"]] == [
        about(0, "read  the sources", "worker-1")]


def test_a_skipped_row_names_the_assignment_the_deadline_skipped():
    """A deadline that passed leaves workers created and cancelled: each row names its own ask."""
    registry = workers.Registry(limit=4)

    out = worker_run.run(registry,
                         [assignment(output="one"), assignment(task="draft", output="two")],
                         owner="coordinator", adapter=lambda item, stop: {"output": "ran"},
                         deadline=0)

    assert out["stopped"] == "deadline"
    assert [row["assignment"] for row in out["skipped"]] == [
        about(0, "read the sources", "one"), about(1, "draft", "two")]
    assert out["ran"] == []


def test_a_worker_whose_adapter_failed_names_its_assignment():
    """The failure row is the one a caller retries from, so it must say which ask failed."""
    registry = workers.Registry(limit=4)

    def adapter(item, stop):
        raise RuntimeError("the endpoint refused this assignment")

    out = worker_run.run(registry, [assignment(task="draft", output="two")],
                         owner="coordinator", adapter=adapter)

    assert out["ran"][0]["reason"] == "adapter_failed"
    assert out["ran"][0]["assignment"] == about(0, "draft", "two")


def test_the_identity_is_a_copy_not_the_caller_s_own_assignment():
    """A record handed back must not be rewritten when the caller mutates its list afterwards."""
    registry = workers.Registry(limit=4)
    item = assignment(task="draft", output="two")

    out = worker_run.run(registry, [item], owner="coordinator",
                         adapter=lambda a, s: {"output": "ok"})
    item["task"] = "something else entirely"

    assert out["ran"][0]["assignment"]["task"] == "draft"
