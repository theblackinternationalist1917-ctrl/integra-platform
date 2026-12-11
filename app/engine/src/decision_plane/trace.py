"""Traces: the append-only record of what the plane decided, and what it cost.

`DecisionPlane(on_trace=...)` already passed one `Evaluation` per event; this module is
the thing behind that hook. `TraceWriter` serializes each evaluation to one line of JSONL
and appends it, so a run is durable evidence rather than a log line that scrolled away.

Three properties are deliberate:

1. **One row per call, never one row per state.** Both the fixture journal and trace are
   append-only, so three repeats are three rows. The fixture is request/response evidence;
   the trace additionally preserves the decision, event, measured latency and cost needed
   to reproduce a repeat-to-repeat distribution (audit finding F-001).
2. **The state hash is `hashlib.sha256` of canonical JSON, not `hash()`.** `hash()` is
   salted per process (`PYTHONHASHSEED`), so the same fixture would hash differently in
   two runs. A state hash that is not stable across runs is not a name for anything.
3. **Cost is taken from the batch's own accounting**, never recomputed here. Two places
   multiplying tokens by a price is two places to disagree; the trace records what
   `batch.py` charged, and `test_trace.py` asserts the two agree.
4. **A paid call is never lost to a policy bug.** The request is answered before any
   policy's `decide` runs, so a `decide` that raises records an error-named row with the
   batch's tokens, latency and `$` before the exception is re-raised — otherwise the
   evidence for work already billed would vanish with the traceback (F-007).

The rows are also what `state.py`'s `calibration_note()` is for: `estimated_tokens` and
the billed `input_tokens` sit side by side, so `CHARS_PER_TOKEN` can be refit on real
traffic instead of guessed at forever.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, is_dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping


def canonical(obj: Any) -> str:
    """One canonical JSON spelling, for hashing and for disk.

    Sorted keys and no incidental whitespace, so two spellings of the same value hash the
    same and a row's bytes are reproducible.
    """
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def jsonable(obj: Any) -> Any:
    """Coerce decisions (dataclasses) and state into JSON-ready values.

    Decisions are host-supplied, so this is deliberately permissive: a dataclass becomes
    its fields, a mapping/list is walked, anything else is stringified rather than
    crashing a run that has already been paid for.
    """
    if is_dataclass(obj) and not isinstance(obj, type):
        return {str(k): jsonable(v) for k, v in asdict(obj).items()}
    if isinstance(obj, Mapping):
        return {str(k): jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [jsonable(v) for v in obj]
    if isinstance(obj, (str, int, float, bool)) or obj is None:
        return obj
    return str(obj)


def state_hash(state: Mapping[str, Any]) -> str:
    """`sha256` of the canonical state — the stable name of what was judged.

    Not `hash(state)`: that is salted per process, so it would differ between two replays
    of one fixture and could not be used to join a trace to a request.
    """
    return hashlib.sha256(canonical(state).encode()).hexdigest()


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass(frozen=True)
class Trace:
    """One recorded `Evaluation`: what was asked, answered, decided, and billed.

    `error` is `None` for every normal row. It carries a name (`BoomError: …`) on the row
    written for an event whose policy raised *after* the request was answered, so the cost
    and latency of a paid call are never lost to a bug in the code that was supposed to
    read the answers (audit finding F-007). Such a row has `decisions == {}` and is
    otherwise an ordinary row: same state hash, same questions, same `$` accounting.
    """

    seq: int
    recorded_at: str
    event: str
    state_hash: str
    state: dict
    questions: dict
    answers: dict
    decisions: dict
    battery: str
    model: str
    fingerprint: str
    input_tokens: int
    estimated_tokens: int
    latency_ms: float
    usd: float
    error: str | None = None
    #: Which backend answered and what is known about its answers here, carried from the
    #: `BatchResult` rather than re-derived. A trace is the artifact a number is quoted from,
    #: so a substituted backend has to be visible on the row itself — a row that cannot say
    #: `unmeasured` is a row whose numbers get attributed to the model of record.
    #:
    #: Defaults are for rows written before these fields existed, which read as `unrecorded`
    #: — the true answer, since nobody recorded it.
    backend: str = "unrecorded"
    reliability: str = "unrecorded"
    priced: bool = True

    @classmethod
    def from_evaluation(cls, evaluation: Any, *, seq: int, recorded_at: str) -> "Trace":
        """Build the row from one `Evaluation` (the `on_trace` payload)."""
        batch = evaluation.batch
        state = jsonable(evaluation.state)
        return cls(
            seq=seq,
            recorded_at=recorded_at,
            event=evaluation.event,
            state_hash=state_hash(state),
            state=state,
            questions=jsonable(getattr(evaluation, "questions", {})),
            answers=jsonable(batch.answers.to_dict()),
            decisions=jsonable(evaluation.decisions),
            battery=batch.battery,
            model=batch.model,
            fingerprint=batch.fingerprint,
            input_tokens=batch.input_tokens,
            estimated_tokens=batch.estimated_tokens,
            latency_ms=batch.latency_ms,
            usd=batch.usd,
            error=jsonable(getattr(evaluation, "error", None)),
            backend=batch.backend,
            reliability=batch.reliability,
            priced=batch.priced,
        )

    def to_row(self) -> dict:
        return jsonable(self)

    @classmethod
    def from_row(cls, row: Mapping[str, Any]) -> "Trace":
        return cls(**row)

    def calibration(self) -> str:
        from .state import calibration_note

        return calibration_note(self.estimated_tokens, self.input_tokens)


class TraceWriter:
    """Append-only JSONL sink for `DecisionPlane(on_trace=...)`.

    Use it directly as the callback::

        plane = DecisionPlane(transport, on_trace=TraceWriter("traces/run.jsonl"))

    Repeats land as separate rows and `seq` continues across restarts, so a re-opened file
    is never overwritten and rows can be ordered afterwards.
    """

    def __init__(self, path: str | Path, *, clock=None) -> None:
        self.path = Path(path)
        self._clock = clock or _utc_now
        existing = read_jsonl(self.path)
        self._seq = len(existing)

    def record(self, evaluation: Any) -> Trace:
        """Append one row for one `Evaluation`. Returns the row that was written."""
        self._seq += 1
        row = Trace.from_evaluation(evaluation, seq=self._seq, recorded_at=self._clock())
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(canonical(row.to_row()) + "\n")
        return row

    # The plane calls `on_trace(evaluation)`; a writer is a callable sink.
    __call__ = record

    @property
    def count(self) -> int:
        return self._seq

    def traces(self) -> list[Trace]:
        return [Trace.from_row(r) for r in read_jsonl(self.path)]


def to_jsonl(rows: Iterable[Any]) -> str:
    """Rows (already written, to be written, or plain dicts) -> JSONL text."""
    return "".join(canonical(jsonable(r)) + "\n" for r in rows)


def read_jsonl(path: str | Path) -> list[dict]:
    """Every row in a JSONL file, in file order. A missing file is an empty trace."""
    p = Path(path)
    if not p.exists():
        return []
    return [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines() if line.strip()]
