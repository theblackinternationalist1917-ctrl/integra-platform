"""Transports: live Jev, recording, replay, and a clearly-labelled fake.

Development runs live — Jev is cheap enough that caching should never be the reason an
experiment does not happen. Tests and CI replay fixtures, so they need no key, no
network, and produce identical decisions every run.

The fake exists so the plane, the loop, and the policies can be built and tested before a
key is present. It is deliberately conspicuous: every result it produces carries
`synthetic=True`, and the benchmark refuses to report numbers from it.
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
from pathlib import Path
from typing import Any

from .batch import USD_PER_INPUT_TOKEN, fingerprint

# --- fixture row kinds -----------------------------------------------------------------
# A recorded row is one of three things, and the *absence* of `kind` means `KIND_OK`, so
# every fixture written before this existed keeps exactly the meaning it had. That is not
# tidiness: a fingerprint is a hash of `(state, questions, model)`, so a format change that
# altered how existing rows are read would silently invalidate 178 recorded pairs and the
# only way to notice would be a live re-record.
KIND_OK = "ok"
KIND_ERROR = "error"
KIND_REFUSED = "refused"


def entry_kind(entry: dict) -> str:
    """What a fixture row is. Anything without a `kind` is an answered request."""
    return entry.get("kind", KIND_OK)


class RecordedError(RuntimeError):
    """A recorded response that was never an answer — a throttle, a 5xx, a timeout.

    Replaying it raises this instead of returning an answer set, so an error path can be
    exercised deterministically, with no key, no network, and with the *real* body text
    the provider produced. The alternative — a synthetic exception invented in a test —
    tests the test's idea of a throttle body, which is exactly the thing the reset-time
    parser and the backoff rules have to read.
    """

    def __init__(
        self, message: str, *, status: int | None = None, body: str = "", kind: str | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.body = body
        self.kind = kind


class RecordedRefusal(ValueError):
    """A recorded request the plane never sent, and the figures that refused it.

    The only member of the family today is an over-budget state: `DecisionState.validate`
    raises *before* the transport is reached, so there is a request and no response, and
    the honest fixture records the request beside the guard's own measured numbers rather
    than an invented answer.
    """

    def __init__(self, message: str, *, reason: str | None = None, figures: dict | None = None) -> None:
        super().__init__(message)
        self.reason = reason
        self.figures = figures or {}



def to_sdk_questions(questions: dict[str, dict]) -> dict[str, Any]:
    """Wire-shaped question dicts -> SDK question objects.

    `system_one` takes `Noul | Choice | Score` objects rather than raw dicts, so this is
    the single point where the plane touches vendor types. Specs stay plain data above it.
    """
    from typesafe_sdk import Choice, Noul, Score

    ctors = {"noul": Noul, "choice": Choice, "score": Score}
    out: dict[str, Any] = {}
    for qid, q in questions.items():
        try:
            ctor = ctors[q["type"]]
        except KeyError:
            raise ValueError(f"question {qid!r} has unknown type {q.get('type')!r}") from None
        kwargs: dict[str, Any] = {"instructions": q["instructions"]}
        if q.get("criteria") is not None:
            kwargs["criteria"] = q["criteria"]
        out[qid] = ctor(**kwargs)
    return out


class LiveTransport:
    """Real calls, via the TypeSafe SDK (retries and backoff come from the SDK)."""

    #: The model of record. `reliability` states what is *known* about this backend's answers
    #: in this repo — they are what `policy.THRESHOLDS` was fitted on and what the triage gate
    #: measured — which is a statement about evidence, not about the model's quality. The
    #: substituted backend in `backends/` declares `unmeasured`, and the difference is the
    #: only thing either label claims.
    backend = "jev"
    reliability = "measured"
    reliability_note = "the backend the thresholds were fitted on and the triage gate measured"
    usd_per_input_token = USD_PER_INPUT_TOKEN

    def __init__(self, api_key: str | None = None, timeout: float = 30.0, *,
                 base_url: str | None = None, http_client=None, credential_check=None) -> None:
        from typesafe_sdk import TypeSafeClient  # imported lazily: tests never need it

        from .env import load_dotenv

        load_dotenv()
        key = api_key or os.environ.get("TYPESAFE_API_KEY")
        if not key:
            raise RuntimeError(
                "TYPESAFE_API_KEY is not set. Export it, or use ReplayTransport "
                "(fixtures) / FakeTransport (synthetic, non-reportable)."
            )
        self._credential_check = credential_check
        if credential_check: credential_check()
        options = {}
        if base_url is not None: options['base_url'] = base_url
        if http_client is None:
            import httpx2
            from .http_security import tls_context
            http_client = httpx2.Client(timeout=timeout, verify=tls_context())
        options['http_client'] = http_client
        self._client = TypeSafeClient(api_key=key, timeout=timeout, **options)

    def send(self, state: dict, questions: dict, model: str) -> Any:
        if self._credential_check: self._credential_check()
        return self._client.system_one(
            state=state, questions=to_sdk_questions(questions), model=model
        )


class ReplayTransport:
    """Serves recorded responses. Raises on a miss rather than silently calling out."""

    backend = "replay"
    reliability = "recorded"
    reliability_note = (
        "replays recorded answers; which backend produced them is whichever wrote the "
        "fixture. Priced at Jev's published rate, which is right for every fixture in this "
        "repo — all were recorded on jev-1.13.0 — and would not be for one recorded on a "
        "substituted backend."
    )

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._data = read_fixture(self.path)

    def send(self, state: dict, questions: dict, model: str) -> Any:
        fp = fingerprint(state, questions, model)
        if fp not in self._data:
            raise KeyError(
                f"no fixture for request {fp} in {self.path}. The state or questions "
                f"changed since it was recorded — re-record with RecordingTransport."
            )
        entry = self._data[fp]
        # A row that is not an answer replays as the thing it records, not as a dict the
        # caller would have to inspect: a throttled call must reach the same error path
        # live and replayed, or the replay is a different program (F-015's lesson, one
        # layer down).
        kind = entry_kind(entry)
        if kind == KIND_ERROR:
            error = entry.get("error", {})
            raise RecordedError(
                error.get("message") or f"recorded {error.get('type', 'error')} for {fp}",
                status=error.get("status"),
                body=error.get("body", ""),
                kind=error.get("type"),
            )
        if kind == KIND_REFUSED:
            refusal = entry.get("refusal", {})
            raise RecordedRefusal(
                refusal.get("message") or f"recorded refusal for {fp}",
                reason=refusal.get("reason"),
                figures=refusal,
            )
        return entry


class RecordingTransport:
    """Wraps a live transport and appends every response to a fixture journal.

    New fixture files are JSONL journals: one compact row per call.  That keeps recording
    O(n) at benchmark scale and, unlike the old JSON object, preserves repeated calls to
    the same fingerprint.  Replay still accepts the legacy object fixtures committed by
    M0; opening one for recording migrates it once before the first append.

    The labels below are the *inner* transport's: a recorder is not a backend, and a
    recording of a substituted backend must not read as a recording of the model of record.
    """

    @property
    def backend(self) -> str:
        return getattr(self.inner, "backend", "unrecorded")

    @property
    def reliability(self) -> str:
        return getattr(self.inner, "reliability", "unrecorded")

    @property
    def usd_per_input_token(self):
        return getattr(self.inner, "usd_per_input_token", USD_PER_INPUT_TOKEN)

    def __init__(self, inner: Any, path: str | Path, *, record_errors: bool = False) -> None:
        self.inner = inner
        self.path = Path(path)
        self._data = read_fixture(self.path)
        self._journal_ready = not self.path.exists() or _is_journal(self.path)
        # Off by default, and deliberately: a transient failure is not a fixture unless
        # somebody decided it was. A recorder that journals every blip makes a corpus that
        # replays a provider's bad afternoon as if it were the model's answer.
        self.record_errors = record_errors

    def _prepare_journal(self) -> None:
        """Migrate a legacy JSON object once; ordinary calls only append."""
        if self._journal_ready:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        rows = (
            json.dumps({"fingerprint": fp, "entry": entry}, sort_keys=True)
            for fp, entry in self._data.items()
        )
        self.path.write_text("".join(row + "\n" for row in rows), encoding="utf-8")
        self._journal_ready = True

    def _append(self, fp: str, entry: dict) -> None:
        """Write one journal row. The single place a fixture file is ever written.

        The migration runs *before* the new entry is registered or written, so a legacy map
        converted on this call carries the rows it already had and this response is written
        exactly once — by the append below, never by the migration.
        """
        self._prepare_journal()
        self._data[fp] = entry
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"fingerprint": fp, "entry": entry}, sort_keys=True) + "\n")

    def _request(self, state: dict, questions: dict) -> dict:
        """The request, stored beside every row.

        A fixture has to be able to settle questions about what was *sent*, not only what
        came back — without it there is no way to check the token estimator against real
        usage, which is how a budget guard that read low survived its own unit tests.
        """
        return {"state": state, "questions": questions}

    def send(self, state: dict, questions: dict, model: str) -> Any:
        from .batch import normalize, usage_tokens

        try:
            raw = self.inner.send(state, questions, model)
        except Exception as exc:
            if self.record_errors:
                # A real throttle, captured verbatim. Nothing here interprets the body —
                # whatever the provider said is what a replay will raise, so a parser that
                # reads the reset time out of it is exercised against the real thing.
                self.record_error(
                    state,
                    questions,
                    model,
                    error_type=type(exc).__name__,
                    status=getattr(exc, "status_code", None) or getattr(exc, "status", None),
                    message=str(exc),
                    body=getattr(exc, "body", "") or getattr(exc, "response", "") or str(exc),
                )
            raise
        fp = fingerprint(state, questions, model)
        entry = {
            "model": (raw.get("model") if isinstance(raw, dict) else getattr(raw, "model", model)),
            "answers": normalize(raw),
            "usage": {"input_tokens": usage_tokens(raw)},
            "request": self._request(state, questions),
            # Which backend produced this answer, so a fixture stays self-describing after
            # the fact and a replayed row cannot be attributed to the wrong model. Additive:
            # rows recorded before this field existed simply do not carry it.
            "backend": self.backend,
        }
        self._append(fp, entry)
        return raw

    def record_error(
        self,
        state: dict,
        questions: dict,
        model: str,
        *,
        error_type: str,
        status: int | None = None,
        message: str = "",
        body: str = "",
    ) -> str:
        """Journal a request whose response was an error rather than an answer.

        For a throttle this is called automatically when `record_errors=True`. For the
        injected cases — a malformed body, an answer set that does not fit the battery —
        it is called deliberately by the corpus builder, because no live call produces
        them and a corpus that cannot reach an error path cannot claim the path works.
        """
        return self.record_entry(
            state,
            questions,
            model,
            {
                "kind": KIND_ERROR,
                "model": None,
                "answers": {},
                "usage": {"input_tokens": 0},
                # Provenance, like `record_refusal`. A refusal captured from the provider is
                # the one row here that is real rather than injected, and nothing else in
                # the row says so.
                "fault": "live",
                "note": f"the provider refused this call: {error_type}",
                "fault_detail": {
                    "type": error_type,
                    "status": status,
                    "message": message,
                    "body": body,
                },
            },
        )

    def record_refusal(
        self, state: dict, questions: dict, model: str, *, reason: str, figures: dict
    ) -> str:
        """Journal a request the plane refused to send, with the guard's own numbers.

        No response is invented: the point of the row is that the request exists and that
        the figures beside it are the ones the guard actually computed.
        """
        return self.record_entry(
            state,
            questions,
            model,
            {
                "kind": KIND_REFUSED,
                "model": None,
                "answers": {},
                "usage": {"input_tokens": 0},
                # Provenance travels with the row. A refusal with no record of what refused
                # it is indistinguishable from a bug in the replay layer.
                "fault": "refused",
                "note": f"never sent: {reason}",
                "refusal": {"reason": reason, **figures},
            },
        )

    def record_entry(self, state: dict, questions: dict, model: str, entry: dict) -> str:
        """Append one row for a request, whatever kind of row it is. Returns its fingerprint."""
        fp = fingerprint(state, questions, model)
        entry = {**entry, "request": self._request(state, questions)}
        self._append(fp, entry)
        return fp


def _is_journal(path: Path) -> bool:
    """Whether ``path`` is the append-only JSONL fixture format."""
    if not path.exists() or not path.stat().st_size:
        return True
    with path.open(encoding="utf-8") as fh:
        first = fh.readline().strip()
    try:
        value = json.loads(first)
    except json.JSONDecodeError:
        return False
    return isinstance(value, dict) and set(value) >= {"fingerprint", "entry"}


def read_fixture(path: str | Path) -> dict[str, Any]:
    """Read either the legacy JSON map or the append-only JSONL journal.

    Repeated journal fingerprints deliberately resolve to the latest row, matching the
    lookup semantics of the old map while leaving every recorded response on disk.
    """
    path = Path(path)
    if not path.exists() or not path.stat().st_size:
        return {}
    if not _is_journal(path):
        value = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise ValueError(f"fixture {path} must contain a JSON object or JSONL journal")
        return value
    data: dict[str, Any] = {}
    for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        row = json.loads(line)
        if not isinstance(row, dict) or set(row) < {"fingerprint", "entry"}:
            raise ValueError(f"invalid fixture journal row {lineno} in {path}")
        data[str(row["fingerprint"])] = row["entry"]
    return data


class FakeTransport:
    """Deterministic synthetic answers. Never a source of reportable numbers.

    Values are derived by hashing the question id and instructions, so a given battery
    always produces the same answers and tests are stable — but they carry no information
    about what Jev would actually say.
    """

    synthetic = True
    backend = "synthetic"
    reliability = "synthetic"
    reliability_note = (
        "hash-derived answers: deterministic, and carrying no information about what any "
        "model would say. The benchmark refuses to report numbers from it."
    )

    def __init__(self, seed: str = "") -> None:
        self.seed = seed
        self.calls: list[dict] = []

    def _unit(self, *parts: str) -> float:
        h = hashlib.sha256(("|".join((self.seed, *parts))).encode()).digest()
        return struct.unpack(">I", h[:4])[0] / 0xFFFFFFFF

    def send(self, state: dict, questions: dict, model: str) -> dict:
        self.calls.append({"state": state, "questions": questions})
        answers: dict[str, Any] = {}
        for qid, q in questions.items():
            kind = q["type"]
            if kind == "noul":
                answers[qid] = {"type": "noul", "noul": round(self._unit(qid, "noul"), 4)}
            elif kind == "choice":
                opts = list(q["criteria"])
                weights = [self._unit(qid, o) + 1e-6 for o in opts]
                total = sum(weights)
                probs = {o: round(w / total, 4) for o, w in zip(opts, weights)}
                top = max(probs, key=probs.get)
                answers[qid] = {
                    "type": "choice",
                    "choice": top,
                    "probabilities": probs,
                    "confidence": round(probs[top], 4),
                }
            else:
                levels = list(q["criteria"])
                weights = [self._unit(qid, str(i)) + 1e-6 for i in range(len(levels))]
                total = sum(weights)
                probs = {str(i): round(w / total, 4) for i, w in enumerate(weights)}
                expectation = sum(int(i) * p for i, p in probs.items())
                answers[qid] = {
                    "type": "score",
                    "score": round(expectation, 4),
                    "probabilities": probs,
                    "legend": {str(i): lv for i, lv in enumerate(levels)},
                    "confidence": round(max(probs.values()), 4),
                }
        return {
            "model": f"{model} (SYNTHETIC — FakeTransport)",
            "answers": answers,
            "usage": {"input_tokens": len(json.dumps({"s": state, "q": questions})) // 4},
        }


def from_env(fixture: str | Path | None = None, *, prefer_live: bool = True) -> Any:
    """Pick a backend: explicit override first, then live when a key is present, else replay,
    then fake.

    `DECISION_PLANE_BACKEND` is the operator's switch, and the reason it exists is that the
    free tier is bring-your-own-key: a host that cannot get a Jev key must be able to name
    the endpoint it does have. `openai` selects the substituted backend in `backends/`, which
    declares itself `unmeasured` so nothing it produces is mistaken for the model of record's.
    Set it to `jev` to force the model of record, `replay` to serve a fixture, or `fake` for
    the labelled-synthetic double.

    `prefer_live=True` matches the development default — go live unless there is no key.
    """
    from .env import load_dotenv

    load_dotenv()
    chosen = os.environ.get("DECISION_PLANE_BACKEND", "").strip().lower()
    if chosen in ("openai", "openai-compatible"):
        from .backends import OpenAICompatTransport

        live = OpenAICompatTransport()
        return RecordingTransport(live, fixture) if fixture else live
    if chosen in ("fake", "synthetic"):
        return FakeTransport()
    if chosen == "replay":
        if not fixture or not Path(fixture).exists():
            raise RuntimeError(
                "DECISION_PLANE_BACKEND=replay needs an existing fixture path, so a replay "
                "can never fall through to a live call"
            )
        return ReplayTransport(fixture)
    if prefer_live and os.environ.get("TYPESAFE_API_KEY"):
        live = LiveTransport()
        return RecordingTransport(live, fixture) if fixture else live
    if fixture and Path(fixture).exists():
        return ReplayTransport(fixture)
    return FakeTransport()
