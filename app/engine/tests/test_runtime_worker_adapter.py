"""The adapter contract: what a backend must implement, and the driver that holds it to it."""
import time

from integra_runtime import worker_adapter as adapters
from integra_runtime import workers


def assignment(task="read the sources", scope=("Notes/a.md",), output="worker-1", **extra):
    body = {"task": task, "scope": list(scope), "output": output}
    body.update(extra)
    return body


class Echo:
    """A conforming adapter: returns an output and reports its usage."""

    def __init__(self):
        self.calls = []

    def run(self, work, stop):
        self.calls.append(work["task"])
        if stop():
            return {"output": "stopped", "usage": {"input_tokens": 0, "output_tokens": 0,
                                                    "usd": 0.0}}
        return {"output": "read " + work["task"], "usage": {"input_tokens": 10,
                                                            "output_tokens": 4, "usd": 0.0002}}


class Silent:
    """Returns an output but reports nothing — the figures must read unknown, never zero."""

    def run(self, work, stop):
        return {"output": "done"}


class ProviderError(RuntimeError):
    """A failure that also carries what the attempt cost — the contract's `exc.usage`."""

    def __init__(self, message, usage=None):
        super().__init__(message)
        self.usage = usage


class Raises:
    def __init__(self, usage=None):
        self.usage = usage

    def run(self, work, stop):
        raise ProviderError("the provider refused the request", usage=self.usage)


class IgnoresStop:
    """The defect the cancel case exists for: it never looks at `stop`."""

    def __init__(self, pause=0.15):
        self.pause = pause

    def run(self, work, stop):
        time.sleep(self.pause)
        return {"output": "late", "usage": {"input_tokens": 1, "output_tokens": 1, "usd": 0.0}}


class Malformed:
    def run(self, work, stop):
        return {"output": 17}


def test_a_spawned_worker_runs_through_the_adapter_and_settles_with_its_usage():
    registry = workers.Registry()
    adapter = Echo()

    answer = adapters.run(registry, adapter, assignment(), owner="coordinator")

    assert answer["status"] == adapters.RAN
    assert answer["executed"] is True
    assert adapter.calls == ["read the sources"]
    assert answer["settle"]["state"] == "done"
    assert answer["settle"]["usage"] == {"input_tokens": 10, "output_tokens": 4, "usd": 0.0002}
    assert answer["settle"]["usage_unknown"] is False
    assert registry.get(answer["worker"])["status"] == "done"
    assert registry.get(answer["worker"])["output"] == "read read the sources"
    assert registry.summary()["usage"]["input_tokens"] == 10


def test_a_refused_spawn_never_calls_the_adapter():
    registry = workers.Registry(limit=1)
    adapter = Echo()
    # Hold the ceiling by hand: the driver settles what it runs, so a live worker has to be
    # one it did not start, or the second assignment would legitimately fit.
    held = registry.spawn(assignment(task="held", output="h"), owner="c")
    assert held["status"] == "spawned"

    second = adapters.run(registry, adapter, assignment(task="two", output="b"), owner="c")

    assert second["status"] == adapters.NOT_STARTED
    assert second["answer"]["reason"] == "limit"
    assert second["executed"] is False
    assert adapter.calls == [], "a refused assignment must not be executed anyway"


def test_a_deduplicated_spawn_joins_the_live_worker_without_running_again():
    registry = workers.Registry()
    adapter = Echo()
    # A worker is live because its own run is what would settle it, so hold one open by hand.
    held = registry.spawn(assignment(), owner="c")
    assert held["status"] == "spawned"

    answer = adapters.run(registry, adapter, assignment(), owner="c")

    assert answer["status"] == adapters.NOT_STARTED
    assert answer["answer"]["status"] == "deduplicated"
    assert answer["worker"] == held["worker"]
    assert adapter.calls == []
    assert registry.get(held["worker"])["status"] == "live", "the driver settled nothing"


def test_an_adapter_that_raises_settles_failed_and_keeps_the_usage_it_carried():
    registry = workers.Registry()
    failure = Raises()
    failure.usage = {"input_tokens": 7, "output_tokens": 0, "usd": 0.0001}

    answer = adapters.run(registry, failure, assignment(), owner="c")

    assert answer["status"] == adapters.RAN
    assert answer["settle"]["state"] == "failed"
    assert answer["reason"] == "adapter_error"
    assert "ProviderError" in answer["error"] and "provider refused" in answer["error"]
    assert answer["settle"]["usage"] == {"input_tokens": 7, "output_tokens": 0, "usd": 0.0001}
    assert registry.get(answer["worker"])["status"] == "failed"
    assert registry.summary()["accounted"] == 1, "a failed worker is accounted, not left live"


def test_a_worker_cancelled_at_spawn_executes_nothing():
    registry = workers.Registry()
    adapter = IgnoresStop(pause=0.15)

    def cancel_at_spawn(worker_id):
        registry.cancel(worker_id, owner="c", reason="the coordinator changed its mind")

    answer = adapters.run(registry, adapter, assignment(), owner="c", on_spawn=cancel_at_spawn)

    assert answer["status"] == adapters.CANCELLED
    assert answer["executed"] is False
    assert answer["discarded"] is False
    assert answer["settle"] is None
    assert answer["state"] == "cancelled"
    record = registry.get(answer["worker"])
    assert record["status"] == "cancelled", "a late result must not turn a cancel into a done"
    assert record["output"] != "late"
    assert registry.summary()["usage"]["input_tokens"] == 0


def test_an_adapter_that_reports_no_usage_leaves_the_worker_unknown_rather_than_free():
    registry = workers.Registry()

    answer = adapters.run(registry, Silent(), assignment(), owner="c")

    assert answer["settle"]["state"] == "done"
    assert answer["settle"]["usage"] == {}
    assert answer["settle"]["usage_unknown"] is True
    assert answer["settle"]["missing"] == ["input_tokens", "output_tokens", "usd"]
    summary = registry.summary()
    assert summary["usage_complete"] is False
    assert summary["usage_unknown"][0]["worker"] == answer["worker"]


def test_a_malformed_return_settles_failed_rather_than_done_with_no_output():
    registry = workers.Registry()

    answer = adapters.run(registry, Malformed(), assignment(), owner="c")

    assert answer["settle"]["state"] == "failed"
    assert answer["reason"] == "malformed"
    assert "output must be text" in answer["error"]
    assert registry.get(answer["worker"])["status"] == "failed"


def test_an_adapter_that_does_not_return_reports_timeout_without_claiming_it_exited():
    registry = workers.Registry()

    answer = adapters.run(registry, IgnoresStop(pause=1.0), assignment(), owner="c", seconds=0.05)

    assert answer["status"] == adapters.UNRESPONSIVE
    assert answer["reason"] == "timeout"
    assert answer["seconds"] == 0.05
    assert "0.05 s" in answer["reason_text"]
    assert answer["settle"] is None
    assert answer["still_running"] is True
    assert registry.get(answer["worker"])["status"] == "live"
    assert registry.summary()["executing"] == [answer["worker"]]


def test_conformance_accepts_a_conforming_adapter_and_reports_its_usage():
    report = adapters.conformance(Echo(), seconds=5.0)

    assert report["conformant"] is True, report["cases"]
    assert [case["case"] for case in report["cases"]] == [
        "run_callable", "returns", "output", "usage", "honours_stop"]
    assert report["usage"] == {"input_tokens": 10, "output_tokens": 4, "usd": 0.0002}


def test_conformance_names_the_usage_figure_an_adapter_does_not_report():
    report = adapters.conformance(Silent(), seconds=5.0)

    assert report["conformant"] is False
    usage = [case for case in report["cases"] if case["case"] == "usage"][0]
    assert usage["ok"] is False
    assert usage["detail"]["missing"] == ["input_tokens", "output_tokens", "usd"]
    assert report["cases"][1]["case"] == "returns" and report["cases"][1]["ok"] is True


def test_conformance_refuses_an_object_that_is_not_an_adapter_at_all():
    report = adapters.conformance(object())

    assert report["conformant"] is False
    assert report["cases"] == [{"case": "run_callable", "ok": False,
                                "detail": "the adapter has no callable run(assignment, stop)"}]


def test_conformance_refuses_an_adapter_that_returns_without_observing_stop():
    report = adapters.conformance(IgnoresStop(pause=0.15), seconds=5.0)

    assert report["conformant"] is False, report["cases"]
    stopped = [case for case in report["cases"] if case["case"] == "honours_stop"][0]
    assert stopped["ok"] is False
