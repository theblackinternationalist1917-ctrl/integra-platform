"""Build the awkward rows the live model will never produce, and label each with how.

    PYTHONPATH=src:bench .venv/bin/python bench/record_faults.py --build
    PYTHONPATH=src:bench .venv/bin/python bench/record_faults.py --throttle --burst 60

Four cases the corpus has to reach and no ordinary recording can, and they split into
**two different kinds of row** — which is the distinction the first version of this script
got wrong:

**An unusable response is still a response.** An empty or malformed answer set arrives at
the transport and is refused one layer up, by `validate_answers`, as a `BadResponse` that
still carries the call's cost. So those rows are written as *ordinary* rows (no `kind`)
carrying a doctored answer set. Marking them `kind: "error"` made replay raise at the
transport, which meant `validate_answers` was never reached — the test passed the error
path and never touched the guard it was supposed to be exercising.

**A transport refusal is not a response at all.** A throttle or a 5xx never returns an
answer, so it is `kind: "error"` and replay raises `RecordedError` carrying the real body.
A refused request is `kind: "refused"` and replay raises `RecordedRefusal`.

* **empty answer set** — a paid response that answers nothing. The live model answers what
  it is asked, so this has to be constructed.
* **malformed response** — a response that does not fit the battery it answers: a choice
  outside its criteria, an id nobody asked for, a noul answered as a score. Also never live.
* **over-budget** — a state the plane refuses to *send*. `DecisionState.validate` raises
  before the transport is reached, so there is a request and no response at all, and the
  honest row records the request beside the guard's own numbers.
* **throttled** — a real provider refusal. This one *is* live, and `--throttle` goes
  looking for it with a deliberate burst. If the provider does not throttle, no row is
  written and the script says so: a made-up 429 would let a reset-time parser pass a test
  against a body no provider ever sent, which is the exact failure the self-test rule in
  `ops/pace_run.sh` exists to prevent.

**Every row is labelled with where it came from.** `fault` says `injected`, `refused` or
`live`, and `note` says what was done to produce it. A fixture whose provenance is not
recorded becomes indistinguishable from a real answer the first time somebody quotes it.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from decision_plane import (  # noqa: E402
    BEFORE_WRITE,
    VAULT_TURN,
    BudgetExceeded,
    LiveTransport,
    RecordedError,
    RecordedRefusal,
    RecordingTransport,
    ReplayTransport,
    plane_with,
    project_before_write,
    project_vault_turn,
    read_fixture,
)
from decision_plane.batch import MODEL, USD_PER_INPUT_TOKEN, to_wire  # noqa: E402
from decision_plane.questions import Battery  # noqa: E402
from decision_plane.specs import before_write as bw  # noqa: E402
from decision_plane.specs import vault_turn as vt  # noqa: E402
from decision_plane.state import DecisionState  # noqa: E402

CORPUS = ROOT / "tests" / "fixtures" / "vault.json"
FAULTS = ROOT / "tests" / "fixtures" / "faults.json"


def pick(data: dict, message_substring: str) -> tuple[str, dict]:
    """The first recorded row whose request's user message contains `message_substring`."""
    for fp, entry in data.items():
        request = entry.get("request", {})
        state = request.get("state", {})
        message = (state.get("turn") or {}).get("user_message", "")
        if message_substring in message:
            return fp, entry
    raise SystemExit(
        f"no recorded row for {message_substring!r} in {CORPUS.name}; run "
        f"bench/record_corpus.py --record first"
    )


def build() -> int:
    """Write the injected and the refused rows, keyed to requests the corpus already holds."""
    if not CORPUS.exists():
        print(f"no corpus at {CORPUS}; run bench/record_corpus.py --record first",
              file=sys.stderr)
        return 2
    data = read_fixture(CORPUS)
    journal = RecordingTransport(NullInner(), FAULTS)

    written = []

    # --- empty answer set ---------------------------------------------------------------
    # A successful call that judged nothing. `validate_answers` sees `asked` non-empty and
    # `returned` empty and raises BadResponse, which must still carry the call's own cost.
    fp, entry = pick(data, "What is our retry policy?")
    questions = entry["request"]["questions"]
    state = entry["request"]["state"]
    empty = dict(entry)
    empty.update(
        {
            "answers": {},
            "usage": entry["usage"],
            "fault_detail": {
                "type": "EmptyAnswerSet",
                "status": 200,
                "message": "the provider billed for a response that answered none of the questions asked",
                "body": json.dumps({"answers": {}}),
            },
            "fault": "injected",
            "note": "the recorded response's answers replaced with {}; its own usage retained",
        }
    )
    journal.record_entry(state, questions, MODEL, empty)
    written.append(("empty_answer_set", fp))

    # --- malformed: a choice outside the criteria it was given --------------------------
    fp2, entry2 = pick(data, "Add a line to the retry note")
    q2, s2 = entry2["request"]["questions"], entry2["request"]["state"]
    bad_choice = dict(entry2)
    answers = {k: dict(v) for k, v in entry2["answers"].items()}
    answers["intent_match"] = {
        "type": "choice", "choice": "definitely_wrong", "probabilities": {"definitely_wrong": 1.0},
        "confidence": 1.0,
    }
    bad_choice.update(
        {
            "answers": answers,
            "fault_detail": {
                "type": "ChoiceOutsideCriteria",
                "status": 200,
                "message": "intent_match chose an option that is not one of the criteria it was given",
                "body": json.dumps({"intent_match": answers["intent_match"]}),
            },
            "fault": "injected",
            "note": "one recorded answer's `choice` replaced with an option outside its criteria",
        }
    )
    journal.record_entry(s2, q2, MODEL, bad_choice)
    written.append(("choice_outside_criteria", fp2))

    # --- malformed: an answer to a question nobody asked --------------------------------
    fp3, entry3 = pick(data, "Summarise the retry policy for me")
    q3, s3 = entry3["request"]["questions"], entry3["request"]["state"]
    fabricated = dict(entry3)
    answers3 = {k: dict(v) for k, v in entry3["answers"].items()}
    answers3["a_question_that_was_never_asked"] = {"type": "noul", "noul": 0.99}
    fabricated.update(
        {
            "answers": answers3,
            "fault_detail": {
                "type": "UnaskedAnswerId",
                "status": 200,
                "message": "the response answered a question id that was not in the battery",
                "body": json.dumps({"added": "a_question_that_was_never_asked"}),
            },
            "fault": "injected",
            "note": "one fabricated answer id added to the recorded answer set",
        }
    )
    journal.record_entry(s3, q3, MODEL, fabricated)
    written.append(("unasked_answer_id", fp3))

    # --- malformed: a noul answered as a score ------------------------------------------
    fp4, entry4 = pick(data, "What was I doing on the fourteenth?")
    q4, s4 = entry4["request"]["questions"], entry4["request"]["state"]
    wrong_kind = dict(entry4)
    answers4 = {k: dict(v) for k, v in entry4["answers"].items()}
    noul_id = next(k for k, v in q4.items() if v.get("type") == "noul")
    answers4[noul_id] = {"type": "score", "score": 0.5, "probabilities": {"0": 0.5, "1": 0.5},
                         "confidence": 0.5}
    wrong_kind.update(
        {
            "answers": answers4,
            "fault_detail": {
                "type": "WrongAnswerKind",
                "status": 200,
                "message": f"{noul_id} asked as a noul and answered as a score",
                "body": json.dumps({noul_id: answers4[noul_id]}),
            },
            "fault": "injected",
            "note": f"answer {noul_id} rewritten with type 'score' against a noul question",
        }
    )
    journal.record_entry(s4, q4, MODEL, wrong_kind)
    written.append(("wrong_answer_kind", fp4))

    # --- over-budget: refused before it was ever sent -----------------------------------
    # The request is real and the figures are the guard's own; nothing is invented. The
    # state is padded until it breaks the limit so the row exercises the exact failure a
    # host meets when it hands the plane too much note.
    roster = {"read_note": "Show the contents of one named note."}
    huge = "x" * 400_000
    state_obj = project_vault_turn(
        user_message="Summarise every note I have ever written.",
        roster=roster,
        active_note={"path": "notes/everything.md", "title": "Everything"},
        hits=[{"path": f"notes/n{i}.md", "text": huge} for i in range(3)],
    )
    battery = vt.build(roster, n_hits=3)
    try:
        state_obj.validate(battery)
        print("!! the padded state passed validation — the budget case did not build",
              file=sys.stderr)
        return 2
    except BudgetExceeded as exc:
        journal.record_refusal(
            state_obj.as_payload(),
            to_wire(battery),
            MODEL,
            reason="over_budget",
            figures={
                "message": str(exc),
                "state_tokens": exc.state_tokens,
                "question_tokens": exc.question_tokens,
                "limit": exc.limit,
                "state_fields": sorted(state_obj.as_payload()),
            },
        )
        written.append(("over_budget", f"~{exc.state_tokens:,} state tokens > {exc.limit:,}"))

    # --- before-write: over-budget, the same way ----------------------------------------
    # The record itself is bounded — `digest_edit` truncates both texts — so the way a
    # before-write request goes over budget is the host handing over the *whole note*
    # instead of the section under discussion. That is the mistake `project_vault_turn`'s
    # docstring warns about, and this row is what it looks like when the guard catches it.
    proposal = bw.digest_edit(path="notes/huge.md", old_text="the old text", new_text="the new text")
    write_state = project_before_write(
        user_message="Rewrite the whole note.",
        proposal=proposal,
        note={"path": "notes/huge.md", "title": "Huge", "body": "w" * 400_000},
    )
    write_battery = bw.build()
    try:
        write_state.validate(write_battery)
        print("!! the padded proposal passed validation", file=sys.stderr)
        return 2
    except BudgetExceeded as exc:
        journal.record_refusal(
            write_state.as_payload(),
            to_wire(write_battery),
            MODEL,
            reason="over_budget",
            figures={
                "message": str(exc),
                "state_tokens": exc.state_tokens,
                "question_tokens": exc.question_tokens,
                "limit": exc.limit,
                "state_fields": sorted(write_state.as_payload()),
            },
        )
        written.append(("over_budget_before_write", f"~{exc.state_tokens:,} state tokens"))

    print(f"{'=' * 78}\nbuilt rows in {FAULTS.name}\n{'=' * 78}")
    for name, where in written:
        print(f"  {name:<28} {where}")
    counted = sum(e.get("usage", {}).get("input_tokens", 0) for e in journal._data.values())
    print(f"\nrows {len(journal._data)}   input tokens {counted:,}   "
          f"spend ${counted * USD_PER_INPUT_TOKEN:.4f} (retained usage of the calls the "
          f"corpus already paid for)")
    return 0


class NullInner:
    """Never called. The fault rows are written with `record_entry`, not `send`."""

    def send(self, state, questions, model):  # pragma: no cover
        raise AssertionError("record_faults writes rows directly; it never calls a model")


def throttle(burst: int) -> int:
    """Fire `burst` calls as fast as the SDK allows and keep any refusal verbatim.

    Deliberately *not* paced: the point is to find the limit, and `ops/pace_run.sh` exists
    for the opposite intent. Nothing is retried — a retry would spend the quota the burst
    is trying to exhaust, and the interesting artifact is the first refusal, not the
    hundredth.
    """
    path = FAULTS
    transport = RecordingTransport(LiveTransport(), path, record_errors=True)
    roster = {"read_note": "Show the contents of one named note."}
    plane = plane_with(transport, events=[VAULT_TURN])
    print(f"firing {burst} vault turns unthrottled; captured refusals land in {path.name}")
    errors = 0
    started = time.perf_counter()
    latencies: list[float] = []
    for i in range(burst):
        try:
            ev = plane.evaluate(
                VAULT_TURN,
                project_vault_turn(
                    user_message=f"What did I write about retry policies, attempt {i}?",
                    roster=roster,
                    active_note={"path": "notes/infra/retry-policy.md", "title": "Retry policy"},
                ),
            )
            latencies.append(ev.batch.latency_ms)
        except Exception as exc:
            errors += 1
            print(f"  refusal {errors} after {i} calls: {type(exc).__name__}: {str(exc)[:200]}")
            if errors >= 3:  # enough to characterise it; do not grind through the cap
                break
    elapsed = time.perf_counter() - started
    latencies.sort()
    print(f"\ncalls {len(latencies)}  refusals {errors}  wall {elapsed:.0f} s")
    if latencies:
        print(f"latency p50 {latencies[len(latencies) // 2]:.0f} ms  "
              f"p95 {latencies[int(len(latencies) * 0.95)]:.0f} ms  max {latencies[-1]:.0f} ms")
        print(f"rate {len(latencies) / elapsed:.2f} calls/s")
    if not errors:
        print("\nNo refusal at this rate and this size. Recorded as a measurement, not a "
              "gap: the corpus carries no throttled row because the provider did not "
              "produce one, and a synthesised 429 would exercise a parser against a body "
              "no provider ever sent.")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", action="store_true", help="write the injected and refused rows")
    ap.add_argument("--throttle", action="store_true", help="deliberately look for a real refusal")
    ap.add_argument("--burst", type=int, default=60, help="calls to fire for --throttle")
    args = ap.parse_args()
    if args.throttle:
        return throttle(args.burst)
    return build()


if __name__ == "__main__":
    raise SystemExit(main())
