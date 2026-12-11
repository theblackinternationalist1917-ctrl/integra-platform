"""Independent probes for the October 22 worker implementation audit."""
import threading
import time
from types import SimpleNamespace

import pytest

from integra_runtime import worker_adapter as adapters
from integra_runtime import workers, workers_protocol

USAGE = {"input_tokens": 2, "output_tokens": 1, "usd": 0.01}
WORK = {"task": "first writer", "writes": ["a.md"], "output": "requested.md"}


def wait_for(predicate):
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.001)
    assert predicate(), "adapter did not finish its cleanup within 2 seconds"


@pytest.mark.parametrize("mode", ["missing", "null", "exception"])
def test_conformance_requires_an_actual_successful_output(mode):
    class Broken:
        def run(self, work, stop):
            if mode == "exception":
                error = RuntimeError("charged, but produced no result")
                error.usage = USAGE
                raise error
            return dict(usage=USAGE, **({"output": None} if mode == "null" else {}))

    report = adapters.conformance(Broken(), seconds=0.1)
    assert report["conformant"] is False
    assert next(c for c in report["cases"] if c["case"] == "output")["ok"] is False
    assert next(c for c in report["cases"] if c["case"] == "returns")["ok"] is False


def test_conformance_requires_the_adapter_to_observe_stop():
    class IgnoresStop:
        def run(self, work, stop):
            return {"output": "ignored the stop signal", "usage": USAGE}

    report = adapters.conformance(IgnoresStop(), seconds=0.1)
    assert report["conformant"] is False
    assert next(c for c in report["cases"] if c["case"] == "honours_stop")["ok"] is False


def test_conformance_refuses_a_cancelled_adapter_that_never_returns():
    release = threading.Event()

    class HangsAfterStop:
        def run(self, work, stop):
            if stop():
                release.wait(2)
            return {"output": "late", "usage": USAGE}

    try:
        report = adapters.conformance(HangsAfterStop(), seconds=0.02)
        assert report["conformant"] is False
        assert next(c for c in report["cases"] if c["case"] == "honours_stop")["ok"] is False
    finally:
        release.set()


@pytest.mark.parametrize("writes,reason", [(["a.md"], "write_taken"), (["b.md"], "limit")])
def test_timeout_keeps_the_actual_adapters_capacity_and_write_reservation(writes, reason):
    release = threading.Event()
    entered = threading.Event()
    exited = threading.Event()

    class Blocked:
        def run(self, work, stop):
            entered.set()
            try:
                release.wait(2)
                return {"output": "late", "usage": USAGE, "revision": "late-revision"}
            finally:
                exited.set()

    registry = workers.Registry(limit=1)
    registry.observe("a.md", "original")
    try:
        answer = adapters.run(registry, Blocked(), WORK, owner="c", seconds=0.05)
        assert entered.is_set() and not exited.is_set()
        assert answer["status"] == adapters.UNRESPONSIVE
        second = registry.spawn({"task": "second writer", "writes": writes}, owner="c")
        assert second["status"] == "refused"
        assert second["reason"] == reason
        assert registry.summary()["usage_complete"] is False
    finally:
        release.set()
        assert exited.wait(2)
    wait_for(lambda: not registry.summary().get("executing"))
    assert registry.get(answer["worker"])["status"] == "failed"
    assert registry.get(answer["worker"])["output"] != "late"
    assert registry.get(answer["worker"])["integrated"] is False
    assert registry.summary()["revisions"]["a.md"] == "original"
    assert registry.summary()["usage"] == USAGE
    assert registry.spawn({"task": "replacement", "writes": writes}, owner="c")["status"] == "spawned"


def test_timeout_signals_stop_and_accounts_for_the_return_without_integrating_it():
    observed = threading.Event()

    class Cooperative:
        def run(self, work, stop):
            while not stop():
                time.sleep(0.001)
            observed.set()
            return {"output": "stopped", "usage": USAGE}

    registry = workers.Registry()
    answer = adapters.run(registry, Cooperative(), WORK, owner="c", seconds=0.02)
    assert answer["status"] == adapters.UNRESPONSIVE
    assert observed.wait(2), "the deadline must also request cancellation"
    wait_for(lambda: registry.get(answer["worker"])["status"] == "failed")
    assert registry.summary()["usage"] == USAGE
    assert registry.get(answer["worker"])["integrated"] is False


def test_cancellation_before_dispatch_never_invokes_the_adapter():
    calls = []

    class Adapter:
        def run(self, work, stop):
            calls.append(work)
            return {"output": "should never execute", "usage": USAGE}

    registry = workers.Registry()
    answer = adapters.run(registry, Adapter(), WORK, owner="c",
                          on_spawn=lambda worker: registry.cancel(worker, owner="c"))
    assert calls == []
    assert answer["status"] == adapters.CANCELLED
    assert answer["executed"] is False


def test_cancellation_during_execution_keeps_the_write_reserved_until_exit():
    entered, release = threading.Event(), threading.Event()
    ids, results = [], []

    class Blocked:
        def run(self, work, stop):
            entered.set()
            release.wait(2)
            return {"output": "late", "usage": USAGE}

    registry = workers.Registry(limit=1)
    thread = threading.Thread(target=lambda: results.append(adapters.run(
        registry, Blocked(), WORK, owner="c", seconds=1, on_spawn=ids.append)))
    thread.start()
    try:
        assert entered.wait(1)
        registry.cancel(ids[0], owner="c")
        second = registry.spawn({"task": "second", "writes": ["a.md"]}, owner="c")
        assert second["status"] == "refused"
        assert second["reason"] == "write_taken"
    finally:
        release.set()
        thread.join(2)
    assert not thread.is_alive()
    assert results[0]["status"] == adapters.CANCELLED
    assert registry.get(ids[0])["output"] != "late"
    assert registry.spawn({"task": "second", "writes": ["a.md"]}, owner="c")["status"] == "spawned"


def test_a_spawn_callback_failure_does_not_leave_a_phantom_live_worker():
    def fail(_worker):
        raise RuntimeError("host callback failed")

    registry = workers.Registry()
    answer = adapters.run(registry, object(), WORK, owner="c", on_spawn=fail)
    assert answer["executed"] is False
    assert answer["reason"] == "spawn_callback_error"
    assert registry.live() == []
    assert registry.get(answer["worker"])["status"] == "failed"


def test_failed_work_does_not_advance_or_erase_the_known_revision():
    registry = workers.Registry()
    registry.observe("a.md", "original")
    worker = registry.spawn(WORK, owner="c")["worker"]
    answer = registry.settle(worker, owner="c", status="failed", usage=USAGE,
                             revision="not-integrated")
    assert answer["integrated"] is False
    assert registry.summary()["revisions"] == {"a.md": "original"}
    assert registry.summary()["usage"] == USAGE


def test_concurrent_first_requests_share_one_registry(tmp_path, monkeypatch):
    first_load, release, second_finished = (threading.Event() for _ in range(3))
    calls, results, errors = [], [], []

    def load(_root):
        calls.append(True)
        if len(calls) == 1:
            first_load.set()
            assert release.wait(2)
        return workers.Registry(limit=1)

    monkeypatch.setattr(workers_protocol, "_load", load)
    monkeypatch.setenv("INTEGRA_WORKERS_DIR", str(tmp_path))
    server = SimpleNamespace()

    def begin(task, done=None):
        try:
            results.append(workers_protocol.run(server, "workers.begin", {
                "owner": "c", "assignment": {"task": task}}))
        except Exception as exc:
            errors.append(exc)
        finally:
            if done:
                done.set()

    one = threading.Thread(target=begin, args=("one",))
    two = threading.Thread(target=begin, args=("two", second_finished))
    one.start()
    assert first_load.wait(1)
    two.start()
    try:
        # On the broken implementation request two can finish while the first load is paused.
        second_finished.wait(0.1)
    finally:
        release.set()
        one.join(2)
        two.join(2)
    assert not one.is_alive() and not two.is_alive()
    assert errors == []
    assert len(calls) == 1
    assert sorted(r["status"] for r in results) == ["refused", "spawned"]
    assert len(server.worker_registry.live()) == 1
