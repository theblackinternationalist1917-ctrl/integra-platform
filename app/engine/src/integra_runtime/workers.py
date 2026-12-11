"""Bounded independent workers: one live worker per assignment, owned, cancellable, accounted.

Increment 9 of `docs/REMAINING_WORKFLOWS_2026-10-16.md` asks for *bounded independent workers with
ownership, dedupe, cancellation and usage propagation*, and
`docs/AGENTIC_WORKFLOWS_HANDOFF_2026-10-15.md` §14 states the rules this module encodes: give
assignments explicit ownership and output locations, deduplicate equivalent assignments, cap nested
delegation, propagate cancellation, aggregate usage across children, and let a coordinator account
for every required output *including failed and abandoned assignments*.

This is the registry half of that increment — the decisions, not the execution. It runs nothing:
a host asks it whether an assignment may start, under whose ownership, and what it has cost.

Each rule below is a way a fan-out goes wrong, and the reason it is enforced here rather than
observed afterwards:

- **An equivalent assignment is not a second worker.** Two workers given the same task, the same
  scope and the same output would write the same place twice. The identity is the assignment's
  *content* — task whitespace-normalised, scope sorted — so a scope listed in another order is the
  same assignment, while a different scope is not. The second caller is answered `deduplicated`
  with the live worker's id and owner so it can join that result instead of racing it.
- **A worker belongs to the caller that started it.** `settle` and `cancel` refuse a caller that
  does not own the worker (`not_owner`), so a sibling cannot retire another's work or charge its own
  usage to it.
- **Nested delegation is capped, and a child's depth is derived rather than claimed.** A worker may
  start children only below `max_depth`; the depth of a child is its parent's depth plus one,
  whatever the caller says, so an unbounded tree cannot be built by passing `depth=0` further down.
  The parent must also be live and owned by the same caller.
- **The ceiling refuses rather than queues.** At `limit` live workers a further spawn is answered
  `refused` with the count and the limit and *nothing is recorded*, so the work is still owed rather
  than looking started. A cancelled adapter that has not exited still occupies its capacity and
  write reservations; the driver releases them only when its thread actually returns.
- **A cancelled worker's children are cancelled too, through a settled stage.** Cancelling a parent
  marks every live descendant `cancelled` and names the ancestor that did it — including the children
  of a stage that already settled, because a settled node still holds its own children and walking
  only live children left a live grandchild behind. A parent whose children kept running is the
  failure this prevents.
- **What a reader gets back is detached from the accounting.** `get`, `live`, `record` and `settle`
  return copies, nested usage included, so a caller cannot charge usage to a worker by mutating a
  dictionary it was handed.
- **Usage is aggregated, and a figure that was not reported is unknown rather than zero.** A worker
  settles with `input_tokens`, `output_tokens` and `usd`; an attempt missing any of them (or settling
  without usage at all) is recorded `usage_unknown` with the missing keys named. A figure that is
  negative or not finite is treated the same way — a `-10` token count or a `nan` dollar figure is
  not a usable measurement. The figures it *did*
  report are still summed — the total is a lower bound, never an overstatement — and `usage_complete`
  is false while any settled worker is unknown, so a total that would otherwise read `$0` because a
  child said nothing cannot be read as a measured zero.
- **A settled worker is not settled again.** A second `settle` answers `not_live` rather than adding
  the usage twice, and a cancelled worker cannot be settled at all.
- **A restored record does not resurrect a writer.** `record()` serialises the registry; restoring
  it marks every worker that was still live `abandoned`, because the process that owned it is gone.
  Abandoned workers stay on the unaccounted list rather than disappearing, which is what "account
  for failed and abandoned assignments" means in practice.

- **Two workers that would write the same path are not two writers.** Dedupe compares assignments;
  it cannot see that two *different* assignments both modify `Notes/a.md`, and both would then settle
  against the same file and the later write would overwrite the earlier one without a word. So an
  assignment names the paths it will modify (`writes`), and a spawn whose write set overlaps a live
  worker's is refused `write_taken` naming the path, the holder and its owner — before any work is
  done, because the point is not to detect the clobber afterwards. `writes` is deliberately *not*
  `output`: an output is the label a result is filed under, and a fan-out may legitimately share one,
  while a write set is the file being changed. Refusing on `output` would stop fan-outs that cannot
  conflict.
- **A write is integrated against the revision the worker read, not against whatever is there now.**
  `observe(path, revision)` records the revision a host saw a path at — a read, or a write that
  landed outside this registry — and a spawn that declares a `base_revision` is refused `stale_base`
  when the registry already knows the path has moved past it, so a worker that would certainly
  clobber is not started at all. A worker already running settles `failed` with reason
  `stale_revision` if the path moved under it, and the revision it collided with is named: its work
  is accounted (usage included — the collision is not free) but the write is **not** integrated, and
  the path keeps the revision the other writer gave it. A worker that declares no base is not
  checked, because there is nothing to check it against; that is said here rather than implied.
- **A write set integrates whole or not at all.** A worker writing three paths and finding one of
  them moved has not landed a coherent change, so no path's recorded revision advances. A successful
  settle that reports no revision clears the known revision. A failed settle integrates nothing and
  preserves known revisions.

What this slice does **not** do: it does not execute or cancel an actual process; the write rules
are only partly reachable over the wire (`workers.observe`, and `revision` on a settle, are wired —
a host that drives them end to end is the next slice).
"""
import copy
from functools import wraps
import hashlib
import json
import math
import threading
import time

USAGE_KEYS = ("input_tokens", "output_tokens", "usd")

TERMINAL = ("done", "failed", "cancelled", "abandoned")


def _locked(method):
    @wraps(method)
    def call(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)
    return call


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)


def assignment_key(assignment):
    """The identity of an assignment: its task, its scope as a set, and its output."""
    if not isinstance(assignment, dict):
        raise TypeError("an assignment must be a mapping")
    task = assignment.get("task")
    if not isinstance(task, str) or not task.strip():
        raise ValueError("an assignment needs a task")
    scope = assignment.get("scope") or []
    if isinstance(scope, str):
        scope = [scope]
    if not isinstance(scope, (list, tuple)):
        raise TypeError("an assignment's scope must be a list of paths")
    output = assignment.get("output") or ""
    body = {
        "task": " ".join(task.split()),
        "scope": sorted({str(path) for path in scope}),
        "output": str(output),
    }
    return hashlib.sha256(_canonical(body).encode("utf-8")).hexdigest()[:16]


def write_paths(assignment):
    """The paths an assignment will modify — the write set two live workers may not share."""
    writes = assignment.get("writes") or []
    if isinstance(writes, str):
        writes = [writes]
    if not isinstance(writes, (list, tuple)):
        raise TypeError("an assignment's writes must be a list of paths")
    return sorted({str(path) for path in writes if str(path).strip()})


def _declared_base(assignment, path):
    """The revision the caller says the worker read `path` at, or None when it declared nothing."""
    base = assignment.get("base_revision")
    value = base.get(path) if isinstance(base, dict) else base
    return None if value is None else str(value)


class Registry:
    """Live workers, their owners, their nesting and what they have cost."""

    def __init__(self, *, limit=4, max_depth=1, clock=time.time):
        if not isinstance(limit, int) or limit < 1:
            raise ValueError("a registry needs a ceiling of at least one worker")
        if not isinstance(max_depth, int) or max_depth < 0:
            raise ValueError("max_depth must be zero or more")
        self.limit = limit
        self.max_depth = max_depth
        self._clock = clock
        self._workers = {}
        self._counter = 0
        self._revisions = {}
        self._lock = threading.RLock()
        # Runtime reservations survive a logical cancel until the adapter actually exits.
        # They are not restored: the threads belong to this process, not a saved record.
        self._executing = set()

    # ---- reading ---------------------------------------------------------------------------

    @_locked
    def get(self, worker_id):
        worker = self._workers.get(worker_id)
        return copy.deepcopy(worker) if worker else None

    @_locked
    def live(self):
        return [copy.deepcopy(w) for w in self._workers.values() if w["status"] == "live"]

    def _live_for_key(self, key):
        for worker in self._workers.values():
            if worker["key"] == key and self._occupied(worker):
                return worker
        return None

    def _live_for_write(self, path):
        """The live worker, if any, that will modify `path`."""
        for worker in self._workers.values():
            if self._occupied(worker) and path in worker.get("writes", ()):
                return worker
        return None

    def _occupied(self, worker):
        return worker["status"] == "live" or worker["id"] in self._executing

    def reserve(self, worker_id, *, owner):
        """Public adapter admission; all drivers share the same runtime reservation."""
        return self._start_execution(worker_id, owner)

    def release(self, worker_id):
        self._end_execution(worker_id)

    @_locked
    def _start_execution(self, worker_id, owner):
        worker = self._workers.get(worker_id)
        if (worker is None or worker["status"] != "live" or worker["owner"] != owner
                or worker_id in self._executing):
            return False
        self._executing.add(worker_id)
        return True

    @_locked
    def _end_execution(self, worker_id):
        self._executing.discard(worker_id)

    @_locked
    def observe(self, path, revision):
        """Record the revision `path` is at now: a read, or a write that landed outside this registry.

        Without this entry point a stale settle would be unreachable — the registry would only ever
        learn a path's revision from its own workers' settles, and only one worker may hold a path at
        a time, so nothing could move underneath one. A guard nothing can reach is not a guard.
        """
        if not isinstance(path, str) or not path.strip():
            raise ValueError("observe needs the path whose revision was seen")
        self._revisions[path] = None if revision is None else str(revision)
        return {"path": path, "revision": self._revisions[path]}

    def _descendants(self, worker_id):
        """Every descendant, walking *through* settled nodes; the caller selects the live ones.

        A settled child still holds its own children, so walking only live children left a live
        grandchild behind when a coordinator cancelled a tree part-way through - which is exactly
        the case cancellation exists for.
        """
        found, pending = [], [worker_id]
        while pending:
            parent = pending.pop()
            for worker in self._workers.values():
                if worker["parent"] == parent:
                    found.append(worker)
                    pending.append(worker["id"])
        return found

    # ---- decisions -------------------------------------------------------------------------

    @_locked
    def spawn(self, assignment, *, owner, depth=0, parent=None):
        """Ask to start one worker. Answers `spawned`, `deduplicated` or `refused`."""
        if not isinstance(owner, str) or not owner.strip():
            raise ValueError("a worker needs an owner")
        key = assignment_key(assignment)

        writes = write_paths(assignment)
        bases = {path: _declared_base(assignment, path) for path in writes}

        existing = self._live_for_key(key)
        if existing is not None:
            if existing["status"] != "live":
                return {"status": "refused", "reason": "stopping", "worker": existing["id"],
                        "owner": existing["owner"],
                        "reason_text": "the previous adapter has not exited yet"}
            return {
                "status": "deduplicated",
                "worker": existing["id"],
                "owner": existing["owner"],
                "key": key,
                "reason": "the same assignment is already live",
            }

        for path in writes:
            holder = self._live_for_write(path)
            if holder is not None:
                return {"status": "refused", "reason": "write_taken", "path": path,
                        "worker": holder["id"], "owner": holder["owner"], "key": key,
                        "reason_text": "another live worker is writing {0}; two writers would "
                                       "overwrite each other".format(path)}
            current = self._revisions.get(path)
            base = bases[path]
            if base is not None and current is not None and base != current:
                return {"status": "refused", "reason": "stale_base", "path": path,
                        "base": base, "current": current, "key": key,
                        "reason_text": "{0} is no longer at {1} (it is at {2}), so this worker "
                                       "would write a stale version".format(path, base, current)}

        if parent is not None:
            ancestor = self._workers.get(parent)
            if ancestor is None or ancestor["status"] != "live":
                return {"status": "refused", "reason": "parent_not_live", "parent": parent}
            if ancestor["owner"] != owner:
                return {"status": "refused", "reason": "not_owner", "parent": parent,
                        "owner": ancestor["owner"]}
            # The depth is the parent's, not the caller's claim.
            depth = ancestor["depth"] + 1
        if not isinstance(depth, int) or depth < 0:
            return {"status": "refused", "reason": "depth", "depth": depth,
                    "max_depth": self.max_depth}

        if depth > self.max_depth:
            return {"status": "refused", "reason": "depth", "depth": depth,
                    "max_depth": self.max_depth,
                    "reason_text": "a worker at depth {0} may not start another (max_depth {1})".format(
                        depth, self.max_depth)}

        running = [w for w in self._workers.values() if self._occupied(w)]
        if len(running) >= self.limit:
            return {"status": "refused", "reason": "limit", "live": len(running),
                    "limit": self.limit,
                    "reason_text": "the registry holds its {0}-worker ceiling".format(self.limit)}

        self._counter += 1
        worker_id = "w{0}".format(self._counter)
        self._workers[worker_id] = {
            "id": worker_id,
            "key": key,
            "owner": owner,
            "parent": parent,
            "depth": depth,
            "output": str(assignment.get("output") or ""),
            "writes": list(writes),
            "bases": dict(bases),
            "integrated": None,
            "task": " ".join(str(assignment.get("task") or "").split()),
            "status": "live",
            "started_at": self._clock(),
            "usage": None,
            "usage_unknown": False,
            "missing": list(USAGE_KEYS),
        }
        return {"status": "spawned", "worker": worker_id, "key": key, "depth": depth,
                "live": len(running) + 1, "limit": self.limit}

    @_locked
    def settle(self, worker_id, *, owner, status="done", usage=None, output=None, revision=None):
        """Record one worker's outcome, the usage it reported and the revision it produced.

        A write is integrated only against the revision its worker read. If the path moved while the
        worker held it, the settle answers `failed` with reason `stale_revision` whatever the caller
        asked for: the output did not land, so calling it `done` would record a change that is not
        there. The usage is still recorded — the collision cost something — and no path's recorded
        revision advances.
        """
        if status not in ("done", "failed"):
            raise ValueError("a worker settles as done or failed; cancel it to stop it")
        worker = self._workers.get(worker_id)
        if worker is None:
            return {"status": "unknown_worker", "worker": worker_id}
        if worker["status"] != "live":
            return {"status": "not_live", "worker": worker_id, "state": worker["status"]}
        if worker["owner"] != owner:
            return {"status": "not_owner", "worker": worker_id, "owner": worker["owner"]}

        stale = []
        for path in worker.get("writes") or ():
            base = (worker.get("bases") or {}).get(path)
            current = self._revisions.get(path)
            if base is not None and current is not None and base != current:
                stale.append({"path": path, "base": base, "current": current})

        recorded, unknown, missing = self._usage_of(usage)
        worker["status"] = status
        worker["settled_at"] = self._clock()
        worker["usage"] = copy.deepcopy(recorded)
        worker["usage_unknown"] = unknown
        worker["missing"] = missing
        if output is not None:
            worker["output"] = str(output)
        answer = {"status": "settled", "worker": worker_id, "state": status,
                  "usage": copy.deepcopy(recorded), "usage_unknown": unknown,
                  "missing": list(missing)}

        if stale:
            worker["status"] = "failed"
            worker["integrated"] = False
            worker["conflict"] = copy.deepcopy(stale)
            return dict(answer, state="failed", requested=status, reason="stale_revision",
                        stale=copy.deepcopy(stale), integrated=False,
                        reason_text="the path moved while the worker held it, so the write was "
                                    "not integrated")

        if status == "failed":
            worker["integrated"] = False
            return dict(answer, integrated=False)

        worker["integrated"] = True
        for path in worker.get("writes") or ():
            # No revision reported means what is recorded no longer describes the file, so the
            # known revision is cleared rather than left standing as a stale fact.
            self._revisions[path] = None if revision is None else str(revision)
        return dict(answer, integrated=True,
                    revisions={path: self._revisions.get(path)
                               for path in worker.get("writes") or ()})

    @_locked
    def cancel(self, worker_id, *, owner, reason=None):
        """Stop one worker and every live worker under it."""
        worker = self._workers.get(worker_id)
        if worker is None:
            return {"status": "unknown_worker", "worker": worker_id}
        if worker["status"] != "live":
            return {"status": "not_live", "worker": worker_id, "state": worker["status"]}
        if worker["owner"] != owner:
            return {"status": "not_owner", "worker": worker_id, "owner": worker["owner"]}

        stopped = [worker] + [each for each in self._descendants(worker_id)
                             if each["status"] == "live"]
        for each in stopped:
            each["status"] = "cancelled"
            each["cancelled_by"] = worker_id
            each["cancel_reason"] = reason or "the owner cancelled it"
            each["settled_at"] = self._clock()
            each["usage_unknown"] = True
            each["missing"] = list(USAGE_KEYS)
            each["integrated"] = False
        return {"status": "cancelled", "worker": worker_id,
                "workers": [each["id"] for each in stopped],
                "descendants": [each["id"] for each in stopped[1:]]}

    # ---- accounting ------------------------------------------------------------------------

    @_locked
    def _record_cancelled_usage(self, worker_id, owner, usage):
        """Keep the executing adapter's final receipt without reviving cancelled work."""
        worker = self._workers.get(worker_id)
        if (not worker or worker['owner'] != owner or worker['status'] != 'cancelled'
                or worker_id not in self._executing or worker.get('late_usage_recorded')):
            return {}
        recorded, unknown, missing = self._usage_of(usage)
        worker.update(usage=recorded, usage_unknown=unknown, missing=missing, late_usage_recorded=True)
        return {'usage': copy.deepcopy(recorded), 'usage_unknown': unknown, 'missing': missing}

    @staticmethod
    def _usage_of(usage):
        """(recorded figures, unknown?, missing keys) — an unreported figure is not zero."""
        if not isinstance(usage, dict):
            return ({}, True, list(USAGE_KEYS))
        recorded, missing = {}, []
        for key in USAGE_KEYS:
            value = usage.get(key)
            usable = (isinstance(value, (int, float)) and not isinstance(value, bool)
                      and math.isfinite(value) and value >= 0)
            if not usable:
                missing.append(key)
            else:
                recorded[key] = value
        return (recorded, bool(missing), missing)

    @_locked
    def summary(self):
        """Every worker's outcome, what they cost, and the work no result arrived for."""
        counts = {state: 0 for state in ("live",) + TERMINAL}
        for worker in self._workers.values():
            counts[worker["status"]] = counts.get(worker["status"], 0) + 1
        totals = {key: 0 for key in USAGE_KEYS}
        unknown = []
        for worker in self._workers.values():
            if worker["status"] == "live":
                # Still running: its cost is not unknown, it is pending, so it belongs to
                # `unaccounted` rather than to a total that claims to have settled.
                continue
            for key, value in (worker["usage"] or {}).items():
                totals[key] += value
            if worker["usage_unknown"]:
                unknown.append({"worker": worker["id"], "reason": "no usable usage was reported",
                                "missing": list(worker.get("missing") or USAGE_KEYS)})
        accounted = counts["done"] + counts["failed"] + counts["cancelled"]
        return {
            "counts": counts,
            "accounted": accounted,
            "unaccounted": [worker["id"] for worker in self._workers.values()
                            if worker["status"] in ("live", "abandoned")],
            "usage": dict(totals, usd=round(totals["usd"], 6)),
            "usage_unknown": unknown,
            "usage_complete": (not unknown and bool(self._workers)
                               and not counts["live"] and not self._executing),
            "executing": sorted(self._executing),
            # A settle that could not be integrated is not a failed worker to be retried blindly:
            # the coordinator is told which path moved so it can re-read and re-dispatch.
            "conflicts": [{"worker": worker["id"], "stale": copy.deepcopy(worker["conflict"])}
                          for worker in self._workers.values() if worker.get("conflict")],
            "revisions": dict(self._revisions),
            "limit": self.limit,
            "max_depth": self.max_depth,
        }

    # ---- durability ------------------------------------------------------------------------

    @_locked
    def record(self):
        return {"limit": self.limit, "max_depth": self.max_depth,
                "revisions": dict(self._revisions),
                "workers": [copy.deepcopy(worker) for worker in self._workers.values()]}

    @classmethod
    def restore(cls, record, *, clock=time.time):
        """Rebuild a registry; a worker that was live is `abandoned`, never resurrected."""
        registry = cls(limit=int(record.get("limit", 4)), max_depth=int(record.get("max_depth", 1)),
                       clock=clock)
        revisions = record.get("revisions")
        if isinstance(revisions, dict):
            registry._revisions = {str(path): (None if value is None else str(value))
                                   for path, value in revisions.items()}
        for saved in record.get("workers") or []:
            worker = copy.deepcopy(saved)
            if worker.get("status") == "live":
                worker["status"] = "abandoned"
                worker["abandoned_reason"] = "the record was restored, so its writer is gone"
                worker["usage_unknown"] = True
                worker["missing"] = list(USAGE_KEYS)
            registry._workers[worker["id"]] = worker
            suffix = str(worker["id"]).lstrip("w")
            if suffix.isdigit():
                registry._counter = max(registry._counter, int(suffix))
        return registry
