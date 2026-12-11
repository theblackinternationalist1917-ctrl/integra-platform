"""Execute a registry assignment through a backend and check the backend's contract.

An adapter implements ``run(assignment, stop)`` and returns output text, optionally with
``usage`` and a produced ``revision``. It must observe ``stop()`` and return promptly.
The registry owns admission, cancellation, result integration and usage accounting.

A deadline bounds the coordinator's wait; Python cannot kill an adapter's thread. On a
timeout the driver requests stop, keeps its capacity/write reservations, and discards
its eventual output. Only the adapter's actual exit releases those reservations. Usage
reported on that late return is still charged. A permanently wedged adapter therefore
holds its slot until the process exits; it cannot silently allow overlapping writers.

This is an execution seam and a local conformance probe, not a concrete provider backend
or a GUI integration. An adapter must stage writes for host integration: the registry's
revision check cannot undo arbitrary file writes performed inside adapter code.
"""
import copy
import math
import threading
from .execution_wait import Call

from .workers import USAGE_KEYS, Registry

DEFAULT_SECONDS = 120.0
NOT_STARTED, RAN, CANCELLED, UNRESPONSIVE = "not_started", "ran", "cancelled", "unresponsive"


class _Malformed(Exception):
    """The adapter returned something the contract does not describe."""


def _read_result(value):
    if isinstance(value, str):
        return value, None, None
    if not isinstance(value, dict):
        raise _Malformed("an adapter must return text or a mapping, not {0}".format(
            type(value).__name__))
    output = value.get("output")
    if not isinstance(output, str):
        raise _Malformed("an adapter's output must be text, not {0}".format(type(output).__name__))
    usage = value.get("usage")
    if usage is not None and not isinstance(usage, dict):
        raise _Malformed("an adapter's usage must be a mapping, not {0}".format(type(usage).__name__))
    revision = value.get("revision")
    if revision is not None and (isinstance(revision, bool) or not isinstance(revision, (str, int))):
        raise _Malformed("an adapter's revision must be text or a number, not {0}".format(
            type(revision).__name__))
    return output, usage, None if revision is None else str(revision)


def _validate_seconds(seconds):
    if seconds is not None and (isinstance(seconds, bool)
                               or not isinstance(seconds, (int, float))
                               or not math.isfinite(seconds) or seconds < 0):
        raise ValueError("seconds must be a finite non-negative deadline, or None")


def _cancelled(registry, worker_id, *, executed, stop_observed=False):
    state = registry.get(worker_id)
    return {"status": CANCELLED, "worker": worker_id, "executed": executed, "settle": None,
            "discarded": executed, "stop_observed": stop_observed,
            "state": None if state is None else state["status"],
            "reason_text": "the worker stopped; its output was not integrated"}


def _record_result(registry, worker_id, owner, kind, value, expired):
    state = registry.get(worker_id)
    if state is None or state["status"] != "live":
        usage = getattr(value, 'usage', None) if kind == 'error' else value.get('usage') if isinstance(value, dict) else None
        registry._record_cancelled_usage(worker_id, owner, usage)
        return _cancelled(registry, worker_id, executed=True)

    output, usage, produced, error = None, None, None, None
    reason = "done"
    if kind == "error":
        reason = "adapter_error"
        error = "{0}: {1}".format(type(value).__name__, value)
        usage = getattr(value, "usage", None)
    else:
        try:
            output, usage, produced = _read_result(value)
        except _Malformed as bad:
            reason, error = "malformed", str(bad)
            # A malformed result does not make the attempt free.
            usage = value.get("usage") if isinstance(value, dict) else None

    failed = expired or reason != "done"
    settle = registry.settle(worker_id, owner=owner, status="failed" if failed else "done",
                             usage=usage, output=None if failed else output,
                             revision=None if failed else produced)
    if settle.get("status") == "not_live":
        return _cancelled(registry, worker_id, executed=True)
    answer = {"status": RAN, "worker": worker_id, "executed": True, "settle": settle,
              "reason": "timeout" if expired else settle.get("reason", reason)}
    if error:
        answer["error"] = error
    if not failed and settle.get("state") == "done":
        answer["output"] = output
    if expired:
        answer["discarded"] = True
    return answer


def _execute(registry, adapter, assignment, worker_id, owner, seconds, cancel=None):
    """Run a reserved worker; the reservation lasts until the adapter thread exits."""
    expired, observed = threading.Event(), threading.Event()
    completion_lock = threading.Lock()
    box = {}

    def stop():
        worker = registry.get(worker_id)
        requested = expired.is_set() or worker is None or worker["status"] != "live"
        if requested:
            observed.set()
        return requested

    def target():
        try:
            try:
                value = adapter.run(copy.deepcopy(assignment), stop)
                kind = "ok"
            except BaseException as exc:  # the adapter's failure is recorded, not raised
                kind, value = "error", exc
            with completion_lock:
                box["answer"] = _record_result(registry, worker_id, owner, kind, value,
                                                expired.is_set())
                box["answer"]["stop_observed"] = observed.is_set()
        finally:
            registry._end_execution(worker_id)

    call = Call(target, name='worker-adapter')
    try:
        call.start()
    except Exception:
        registry.settle(worker_id, owner=owner, status="failed")
        registry._end_execution(worker_id)
        raise
    status = call.wait(seconds, cancel=cancel)
    if status == 'cancelled':
        registry.cancel(worker_id, owner=owner, reason='Parent task cancelled')
        answer = _cancelled(registry, worker_id, executed=True)
        answer['still_running'] = True
        return answer
    with completion_lock:
        if "answer" in box:
            return box["answer"]
        expired.set()
        return {"status": UNRESPONSIVE, "worker": worker_id, "executed": True, "settle": None,
                "reason": "timeout", "seconds": seconds, "still_running": True,
                "stop_observed": observed.is_set(),
                "reason_text": ("the adapter had not returned within {0} s; stop requested, "
                                "capacity and writes remain reserved until it exits").format(seconds)}


def run(registry, adapter, assignment, *, owner, depth=0, parent=None, revision=None,
        on_spawn=None, seconds=DEFAULT_SECONDS, cancel=None):
    """Admit and execute one assignment. A refusal or pre-dispatch cancel executes nothing.

    A timeout returns ``unresponsive`` with ``still_running`` and no settlement. The
    record remains live until the adapter exits and is then failed with its reported
    usage. ``on_spawn(id)`` exposes the admitted worker for cancellation/observation.
    ``revision`` is retained for call compatibility; only an adapter's produced revision
    can be integrated.
    """
    _validate_seconds(seconds)
    answer = registry.spawn(assignment, owner=owner, depth=depth, parent=parent)
    if answer.get("status") != "spawned":
        return {"status": NOT_STARTED, "answer": answer, "executed": False,
                "settle": None, "worker": answer.get("worker")}
    worker_id = answer["worker"]
    if on_spawn is not None:
        try:
            on_spawn(worker_id)
        except Exception as exc:
            settle = registry.settle(worker_id, owner=owner, status="failed")
            return {"status": NOT_STARTED, "worker": worker_id, "executed": False,
                    "settle": settle, "reason": "spawn_callback_error",
                    "error": "{0}: {1}".format(type(exc).__name__, exc)}
    if not registry._start_execution(worker_id, owner):
        return _cancelled(registry, worker_id, executed=False)
    return _execute(registry, adapter, assignment, worker_id, owner, seconds, cancel)


def conformance(adapter, *, seconds=DEFAULT_SECONDS, assignment=None):
    """Require a successful output, complete usage and a bounded response to observed stop.

    The stop probe deliberately calls the adapter with stop already requested; production
    ``run`` skips cancelled assignments. Passing requires actually checking that signal
    and returning within the deadline. A driver's discard alone proves no cooperation.
    """
    _validate_seconds(seconds)
    if seconds is None:
        raise ValueError("conformance requires a finite deadline")
    report = {"adapter": type(adapter).__name__, "seconds": seconds, "cases": [],
              "conformant": True, "usage": None}
    wanted = dict(assignment if assignment is not None else {
        "task": "conformance: report the fixture", "scope": [], "output": "conformance.md"})

    def case(name, ok, detail=None):
        entry = {"case": name, "ok": bool(ok)}
        if detail is not None:
            entry["detail"] = detail
        report["cases"].append(entry)
        report["conformant"] = report["conformant"] and bool(ok)

    if not callable(getattr(adapter, "run", None)):
        case("run_callable", False, "the adapter has no callable run(assignment, stop)")
        return report
    case("run_callable", True)
    registry = Registry()
    plain = run(registry, adapter, wanted, owner="conformance", seconds=seconds)
    settled = plain.get("settle") or {}
    success = (plain["status"] == RAN and plain.get("reason") == "done"
               and settled.get("state") == "done")
    case("returns", success, plain.get("reason_text") or plain.get("error"))
    output = plain.get("output")
    has_text = success and isinstance(output, str) and bool(output.strip())
    case("output", has_text, None if has_text else "the adapter produced no successful output text")
    usage = dict(settled.get("usage") or {})
    missing = [key for key in USAGE_KEYS if key not in usage]
    report["usage"] = usage
    case("usage", not missing, {"missing": missing} if missing else None)

    stopping = Registry()
    worker_id = stopping.spawn(wanted, owner="conformance")["worker"]
    stopping._start_execution(worker_id, "conformance")
    stopping.cancel(worker_id, owner="conformance", reason="conformance stop probe")
    stopped = _execute(stopping, adapter, wanted, worker_id, "conformance", seconds)
    honours_stop = stopped["status"] == CANCELLED and stopped.get("stop_observed")
    case("honours_stop", honours_stop, None if honours_stop else
         "the adapter must observe stop() and return within the deadline")
    return report
