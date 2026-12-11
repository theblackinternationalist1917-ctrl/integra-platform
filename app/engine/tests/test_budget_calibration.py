"""Regression test for a bug that would have shipped silently.

The first estimator was `chars / 3.5 * 1.15` and its docstring claimed to run
"deliberately pessimistic". Checked against real `usage.input_tokens`, it under-read
**every single live call** — by 55% at one question and 8% at twenty-five — because a
request carries a fixed overhead that no per-character formula can express. A budget guard
that under-reads does not guard anything; it waves through requests the API will reject.

Nothing in the unit tests could have caught that, because they all used the estimator to
check the estimator. Only recorded `usage` from live calls settles it. So this test reads
the fixtures and asserts the one property that matters: **the estimate is never below the
truth.**

If Jev's tokenizer or request format changes, this is the test that should fail.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from decision_plane import read_fixture
from decision_plane.state import DecisionState, content_chars, estimate_request

FIXTURES = Path(__file__).parent / "fixtures"

# The span the constants were fitted over (`state.py` quotes 556–3,109 characters) and the
# span every recorded request sat inside before `estimator_range.json` existed (538–4,155).
# A guard tested only inside its own fit says nothing about a state outside it, and both
# ends of a real state are outside: a one-line state is far below, a transcript far above.
FITTED_SPAN = (556, 3_109)
PREVIOUSLY_RECORDED_SPAN = (538, 4_155)
RANGE_FIXTURE = FIXTURES / "estimator_range.json"


def recorded_requests():
    """Every recorded call, as (label, state, questions, actual_input_tokens)."""
    for path in sorted(FIXTURES.glob("*.json")):
        data = read_fixture(path)
        for fp, entry in data.items():
            actual = entry.get("usage", {}).get("input_tokens", 0)
            request = entry.get("request")
            if actual and request:
                yield (
                    f"{path.name}:{fp[:8]}",
                    request["state"],
                    request["questions"],
                    actual,
                )


def test_fixtures_exist():
    """Without recorded usage this suite proves nothing, so say so loudly."""
    assert list(recorded_requests()), (
        "no recorded fixtures with usage data — run `python -m decision_plane.spike --record` "
        "and `python bench/triage_eval.py --record` with a key"
    )


def test_the_overhead_constant_dominates_small_requests():
    """The property the old estimator missed: a tiny request is not a tiny number.

    A request with almost no content still costs a few hundred tokens. Any estimator that
    approaches zero as content approaches zero is wrong in the unsafe direction.
    """
    tiny = estimate_request({}, {"i": "Is it urgent?"})
    assert tiny > 250, f"an almost-empty request estimated at {tiny} tokens — overhead is missing"


def test_the_estimate_grows_with_content():
    small = estimate_request({"doc": "x" * 100})
    large = estimate_request({"doc": "x" * 100_000})
    assert large > small * 10


@pytest.mark.parametrize("label,state,questions,actual", list(recorded_requests()))
def test_estimate_is_never_below_recorded_usage(label, state, questions, actual):
    """The direction that matters.

    Over-estimating costs us a request we could have sent. Under-estimating costs a
    rejection at 60k tokens, in production, after the state was already assembled.
    """
    estimated = estimate_request(state, *questions.values())
    assert estimated >= actual, (
        f"{label}: estimated {estimated:,} against {actual:,} actually billed — "
        f"an estimator that reads low is not a budget guard"
    )


def test_the_estimate_is_not_absurdly_pessimistic():
    """Safe is not the same as useless: a 3x over-read would refuse usable requests."""
    overshoot = [
        estimate_request(s, *q.values()) / a for _, s, q, a in recorded_requests()
    ]
    worst = max(overshoot)
    assert worst < 2.0, f"worst over-estimate {worst:.2f}x — tighten CHARS_PER_TOKEN"


def _battery_from(questions):
    """Rebuild a recorded request's battery, so the production guard can be exercised."""
    from decision_plane.batch import Battery
    from decision_plane.questions import QuestionSpec

    return Battery(
        "post_tool",
        [
            QuestionSpec(
                id=qid, kind=q["type"], instructions=q.get("instructions", ""), criteria=q.get("criteria")
            )
            for qid, q in questions.items()
        ],
    )


def test_the_production_guard_stays_above_recorded_usage():
    """The number the budget check uses is `DecisionState.inspect().total_tokens`.

    The first version of this test rebuilt `{"i", "c"}` itself and asserted on that, so it
    passed even when `DecisionState.inspect` was replaced by a stub that raises — it checked a
    second copy of the guard rather than the guard (review R-001). This calls the production
    path, on the payload shape it actually sends.
    """
    rows = list(recorded_requests())
    assert rows, "no recorded requests to check the guard against"
    tightest = None
    for label, state, questions, actual in rows:
        guard = DecisionState(state).inspect(_battery_from(questions)).total_tokens
        assert guard >= actual, (
            f"{label}: the guard estimates {guard:,} tokens but the call billed {actual:,} "
            f"— the budget check can pass a request over its own limit"
        )
        margin = guard - actual
        if tightest is None or margin < tightest[1]:
            tightest = (label, margin, actual)
    assert tightest[1] > 0, f"the guard cleared actual by nothing on {tightest[0]}"

    # A margin of zero is one rounding error away from a margin below zero, which is the
    # direction that gets a request rejected after the state was assembled. The floor is 1%
    # of the row being cleared. This is not decoration: the vault corpus added 135 recorded
    # requests whose shape is denser than the constants had been validated against, and at
    # `CHARS_PER_TOKEN = 4.0` ten of them read low — the tightest by 24 tokens. The floor is
    # what makes that a test failure rather than a production rejection.
    label, margin, actual = tightest
    ratio = (actual + margin) / actual
    assert ratio >= 1.01, (
        f"the guard clears the tightest of {len(rows)} recorded requests by only "
        f"{100 * (ratio - 1):.2f}% ({label}: {actual + margin:,} against {actual:,}); under "
        "1% it is not a guard, and the constants in `state.py` need re-deriving from the "
        "recorded population rather than nudged"
    )


def range_rows():
    """The out-of-range fixture's rows: (label, state, questions, billed, chars)."""
    rows = []
    for fp, entry in sorted(read_fixture(RANGE_FIXTURE).items()):
        actual = entry.get("usage", {}).get("input_tokens", 0)
        request = entry.get("request")
        if not actual or not request:
            continue
        state, questions = request["state"], request["questions"]
        chars = content_chars(state) + sum(content_chars(q) for q in questions.values())
        rows.append((f"{RANGE_FIXTURE.name}:{fp[:8]}", state, questions, actual, chars))
    return rows


def test_the_estimator_is_checked_outside_the_span_it_was_fitted_over():
    """F-016's open half: the fit's own span was the only span with billed evidence.

    Every request recorded before `estimator_range.json` sat between 538 and 4,155
    characters, so "the estimate is never below the truth" was a claim about the range the
    constants had been fitted on. These rows are the evidence for the rest of it: they
    reach below the fit and above everything recorded before, and they carry what was
    actually billed, because without that there is nothing to check the guard against.
    """
    rows = range_rows()
    assert rows, (
        f"{RANGE_FIXTURE.name} is missing or empty — record it live with "
        "`PYTHONPATH=src .venv/bin/python bench/record_estimator_range.py --record`"
    )
    assert all(actual > 0 for *_, actual, _ in rows), "a row carries no billed usage"
    assert min(chars for *_, chars in rows) < FITTED_SPAN[0], (
        f"no recorded request below {FITTED_SPAN[0]} characters, so the fitted span's lower "
        f"end is still the smallest evidence there is"
    )
    assert max(chars for *_, chars in rows) > PREVIOUSLY_RECORDED_SPAN[1], (
        f"no recorded request above {PREVIOUSLY_RECORDED_SPAN[1]} characters, so the guard "
        f"is still only checked where it was fitted"
    )


def test_the_guard_holds_outside_the_span_it_was_fitted_over():
    """The extrapolation claim, on the rows that make it a claim at all.

    `README.md` says the estimate never falls below real billed usage. Checked only on the
    fitted span that was unfalsifiable at the ends where a budget guard earns its keep —
    a nearly-empty state and a state near Jev's own limits.
    """
    rows = [
        r
        for r in range_rows()
        if r[4] < FITTED_SPAN[0] or r[4] > PREVIOUSLY_RECORDED_SPAN[1]
    ]
    assert rows, "the out-of-range fixture holds no out-of-range rows"
    margins = {}
    for label, state, questions, actual, chars in rows:
        guard = DecisionState(state).inspect(_battery_from(questions)).total_tokens
        assert guard >= actual, (
            f"{label}: a {chars:,}-character request estimated at {guard:,} but billed "
            f"{actual:,} — the guard extrapolates low"
        )
        margins[label] = guard - actual
    assert min(margins.values()) > 0


def test_the_quoted_formula_is_not_the_guard():
    """`state.py` quotes `268 + chars/4.83` as the fit, and the fitted residual is not what
    the guard is. Re-derived over the recorded calls the formula under-reads badly once
    requests get big — which is why the shipped constants are not the formula, and why the
    comment says so instead of claiming a fit that no longer holds. Pinned so a re-record
    that contradicts the paragraph fails here rather than ageing it into a false claim."""
    rows = range_rows() + [
        (label, state, questions, actual, None)
        for label, state, questions, actual in recorded_requests()
    ]
    assert rows
    residuals = {}
    for label, state, questions, actual, chars in rows:
        chars = chars if chars is not None else content_chars(state) + sum(
            content_chars(q) for q in questions.values()
        )
        residuals[label] = actual - (268 + chars / 4.83)
    worst = max(residuals.values())
    assert worst > 100, (
        f"the quoted formula now predicts every recorded request to within {worst:.0f} "
        f"tokens — the paragraph in state.py that says it under-reads needs re-deriving"
    )
