from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

import pytest

import report as report_module
from report import metrics, render, validate_matrix
from run import load_results, replay_results, run_benchmark
from tasks import load_tasks


def test_fake_runner_covers_both_arms_and_providers(tmp_path):
    tasks = load_tasks()[:2]
    output = tmp_path / "fake.jsonl"
    rows = run_benchmark(tasks, ["provider-a", "provider-b"], output, fake=True)
    assert len(rows) == 8
    assert {(r["provider"], r["plane"]) for r in rows} == {
        ("provider-a", "off"), ("provider-a", "on"),
        ("provider-b", "off"), ("provider-b", "on"),
    }
    assert all(row["synthetic"] for row in rows)
    assert load_results(output) == rows

    # A retry removes and recreates both arms of the affected pair, never one side alone.
    corrupted = load_results(output)
    corrupted[0]["record"]["error"] = "ProviderError: transient"
    output.write_text("".join(json.dumps(row) + "\n" for row in corrupted))
    retried = run_benchmark(
        tasks, ["provider-a", "provider-b"], output,
        fake=True, resume=True, retry_errors=True,
    )
    assert len(retried) == 8
    assert not any(row["record"]["error"] for row in retried)
    assert len({(r["task"]["id"], r["provider"], r["plane"]) for r in retried}) == 8


def test_replay_is_keyless_and_byte_preserving(tmp_path):
    source = tmp_path / "source.jsonl"
    run_benchmark(load_tasks()[:1], ["provider-a"], source, fake=True)
    destination = tmp_path / "copy.jsonl"
    rows = replay_results(source, destination)
    assert rows == load_results(destination)
    assert source.read_bytes() == destination.read_bytes()


def test_report_refuses_synthetic_evidence(tmp_path):
    output = tmp_path / "fake.jsonl"
    rows = run_benchmark(load_tasks()[:1], ["provider-a"], output, fake=True)
    with pytest.raises(ValueError, match="not reportable"):
        render(rows)
    assert "Decision Plane benchmark" in render(rows, allow_synthetic=True)


def test_quality_drop_is_printed_as_a_loss():
    def row(arm, success, task_id="same-task"):
        return {
            "synthetic": False, "provider": "p", "plane": arm,
            "task": {"id": task_id, "expected_tool": "none", "failing_tool": False},
            "record": {
                "tool_calls": [] if success else [{"name": "read_file"}],
                "finished": True, "recoveries": [], "stopped": None,
                "error": None, "turns": 1, "input_tokens": 1, "output_tokens": 1,
                "wall_ms": 1,
            },
            "jev": {"calls": 0 if arm == "off" else 1, "usd": 0.000001},
            "llm_usd": 0.0,
        }
    # Three tasks must move: that is the derived floor for task success (F-032).
    rows = [row("off", True, f"t{i}") for i in (1, 2, 3, 4)]
    rows += [row("on", True, "t1"), row("on", False, "t2"), row("on", False, "t3"), row("on", False, "t4")]
    text = render(rows)
    assert "LOSS — plane-on quality is lower" in text


def test_report_rejects_an_incomplete_or_duplicate_ab_matrix():
    row = {
        "synthetic": False, "provider": "p", "plane": "off",
        "task": {"id": "task-001", "expected_tool": "none", "failing_tool": False},
        "record": {
            "tool_calls": [], "finished": True, "recoveries": [], "stopped": None,
            "error": None, "turns": 1, "input_tokens": 1, "output_tokens": 1,
            "wall_ms": 1,
        },
        "jev": {"calls": 0, "usd": 0.0}, "llm_usd": 0.0,
    }
    with pytest.raises(ValueError, match="incomplete A/B matrix"):
        validate_matrix([row])
    with pytest.raises(ValueError, match="duplicate benchmark row"):
        validate_matrix([row, row])


def test_metrics_charge_jev_latency_and_cost_instead_of_subtracting_them():
    row = {
        "task": {"expected_tool": "none", "failing_tool": False},
        "record": {
            "tool_calls": [], "finished": True, "recoveries": [], "stopped": None,
            "error": None, "turns": 1, "input_tokens": 10, "output_tokens": 2,
            "wall_ms": 175,
        },
        "jev": {"calls": 1, "usd": 0.00004, "latency_ms": 150},
        "llm_usd": 0.0,
    }
    result = metrics([row])
    assert result["wall_p50"] == 175
    assert result["net_usd"] == pytest.approx(0.00004)

    # A provider/plane exception after selecting a deliberately failing tool is not a
    # recovery. Only a completed run, recorded recovery, or policy stop handles it.
    failed = json.loads(json.dumps(row))
    failed["task"] = {"expected_tool": "fetch", "failing_tool": True}
    failed["record"].update(
        tool_calls=[{"name": "fetch"}], finished=False,
        error="RuntimeError: provider failed", recoveries=[], stopped=None,
    )
    assert metrics([failed])["success_rate"] == 0.0
    failed["record"]["recoveries"] = [{"action": "accept"}]
    assert metrics([failed])["success_rate"] == 0.0


# --- Q19/Q20 · the artifact must name its code, and a verdict must not outrun its own rule --

def _result_row(arm, *, success, error=None, task_id="same-task", turns=1):
    """One comparable row: same task, so the arm is the only difference."""
    return {
        "synthetic": False, "provider": "p", "plane": arm,
        "task": {"id": task_id, "expected_tool": "none", "failing_tool": False},
        "record": {
            "tool_calls": [] if success else [{"name": "read_file"}],
            "finished": True, "recoveries": [], "stopped": None,
            "error": error, "turns": turns, "input_tokens": 1, "output_tokens": 1, "wall_ms": 1,
        },
        "jev": {"calls": 0 if arm == "off" else 1, "usd": 0.000001},
        "llm_usd": 0.0,
    }


def test_a_pair_one_arm_failed_on_is_excluded_rather_than_attributed():
    """R-001: an upstream error is evidence for neither arm, in either direction.

    The previous version compared aggregate error counts, so a loss could be "explained" by an
    error the *other* arm never had.
    """
    def pair(task_id, *, off_error=None, on_error=None, on_success=True):
        return [
            _result_row("off", success=off_error is None, task_id=task_id, error=off_error),
            _result_row("on", success=on_success, task_id=task_id, error=on_error),
        ]

    # The error is on plane-off while plane-on is the arm that reads worse: the pair is gone
    # either way, so the arms cannot be compared at all.
    text = render(pair("t1", off_error="HTTP 500 from p", on_success=False))
    assert "LOSS" not in text
    assert "no provider/task pair completed in both arms" in text

    # The same reversal on one of several pairs: the rest still carry the verdict.
    rows = pair("t1", off_error="HTTP 500 from p", on_success=False)
    rows += pair("t2")
    rows += pair("t3", on_success=False)
    rows += pair("t4", on_success=False)
    rows += pair("t5", on_success=False)   # three tasks move, the derived floor for task success (F-032)
    text = render(rows)
    assert "MATCHED PAIRS ONLY: 1 of 5 provider/task pairs are excluded" in text
    assert "rests on the 4 provider/task pairs both arms completed" in text
    assert "LOSS — plane-on quality is lower on task success" in text


def test_equal_error_counts_on_different_tasks_are_not_matched_evidence():
    """R-001: disjoint errors of equal size are not a comparison, so they are excluded."""
    rows = []
    for index in range(6):
        rows += [_result_row("off", success=True, task_id=f"t{index}"),
                 _result_row("on", success=True, task_id=f"t{index}")]
    # t0 errored plane-off, t1 errored plane-on: aggregate counts are equal (1 and 1).
    rows[0]["record"]["error"] = "HTTP 500 from p"
    rows[0]["record"]["tool_calls"] = []
    rows[3]["record"]["error"] = "HTTP 500 from p"
    rows[3]["record"]["tool_calls"] = []
    # Plane-on then fails three of the four pairs both arms completed -- three tasks is the
    # derived floor for task success, so the drop can resolve (F-032).
    rows[7]["record"].update(tool_calls=[{"name": "read_file"}], finished=True)
    rows[9]["record"].update(tool_calls=[{"name": "read_file"}], finished=True)
    rows[11]["record"].update(tool_calls=[{"name": "read_file"}], finished=True)
    text = render(rows)
    assert "MATCHED PAIRS ONLY: 2 of 6 provider/task pairs are excluded" in text
    assert "LOSS — plane-on quality is lower on task success" in text


def _healthy_row(arm, *, calls, recoveries, task_id="healthy-1"):
    row = _result_row(arm, success=True, task_id=task_id)
    row["task"] = {"id": task_id, "expected_tool": "read_file", "failing_tool": False}
    row["record"]["tool_calls"] = calls
    row["record"]["recoveries"] = recoveries
    return row


def test_a_recovery_is_unnecessary_only_when_the_planes_own_verdict_said_satisfies():
    """R-001: `ok` proves the call executed; the plane's verdict says whether it *worked*."""
    call = {"name": "read_file", "ok": True, "recovery": "escalate_model"}
    satisfying = [{"tool": "read_file", "attempt": 1, "verdict": "satisfies",
                   "action": "escalate_model", "executed": True}]
    assert metrics([_healthy_row("on", calls=[call], recoveries=satisfying)])[
        "unnecessary_recovery_rate"] == 1.0

    # task-026: a wrong `read_file` returned ok=true, the plane judged it `contradicts` and
    # escalated, then `write_file` succeeded. Recovery was correct; the metric said otherwise.
    contradictory = [dict(satisfying[0], verdict="contradicts")]
    assert metrics([_healthy_row("on", calls=[call], recoveries=contradictory)])[
        "unnecessary_recovery_rate"] == 0.0

    # A call that failed is the plane reacting to a real failure, however it judged it.
    failed = [dict(call, ok=False)]
    assert metrics([_healthy_row("on", calls=failed, recoveries=satisfying)])[
        "unnecessary_recovery_rate"] == 0.0


def test_a_recovery_with_no_row_to_read_a_verdict_from_fails_loudly():
    """R-004 + R-002: malformed evidence must not silently become a plausible rate."""
    satisfying = [{"tool": "read_file", "attempt": 1, "verdict": "satisfies",
                   "action": "escalate_model", "executed": True}]
    with pytest.raises(ValueError, match="do not pair up"):
        metrics([_healthy_row("on", calls=[{"name": "read_file", "ok": True,
                                            "recovery": "escalate_model"}], recoveries=[])])
    # A call the plane acted on with no row, *after* one with a row: the first version
    # returned True at the first hit and reported 1.0 from this.
    with pytest.raises(ValueError, match="do not pair up"):
        metrics([_healthy_row(
            "on",
            calls=[{"name": "read_file", "ok": True, "recovery": "escalate_model"},
                   {"name": "search", "ok": True, "recovery": "escalate_model"}],
            recoveries=satisfying,
        )])
    # A recovery row no call claims -- the call says the plane never judged it.
    with pytest.raises(ValueError, match="do not pair up"):
        metrics([_healthy_row("on", calls=[{"name": "read_file", "ok": True, "recovery": None}],
                              recoveries=satisfying)])
    # Required-field access: a call with no `ok` cannot be scored, and must not be skipped.
    with pytest.raises(KeyError):
        metrics([_healthy_row(
            "on",
            calls=[{"name": "read_file", "recovery": "escalate_model"}],
            recoveries=satisfying,
        )])


def test_the_report_stamp_names_the_program_that_computed_the_metrics():
    """R-003: the stamp used to name HEAD, which contained none of the metric code."""
    digest = hashlib.sha256(Path(str(report_module.__file__)).read_bytes()).hexdigest()[:12]
    text = render([_result_row("off", success=True), _result_row("on", success=False)])
    assert f"report.py sha256:{digest}" in text


def test_the_stamp_reports_a_working_copy_that_differs_from_its_commit(monkeypatch):
    """R-003/R-004: both halves of the stamp are pinned, not just the hash."""
    class Done:
        def __init__(self, out):
            self.returncode, self.stdout = 0, out

    def fake_run(cmd, **_kwargs):
        if list(cmd[:2]) == ["git", "rev-parse"]:
            return Done("f" * 40 + "\n")
        return Done(" M report.py\n")

    monkeypatch.setattr(subprocess, "run", fake_run)
    modified = report_module._renderer_revision()
    assert modified.startswith("report.py sha256:")
    assert "f" * 12 in modified
    assert "working-tree copy differs" in modified

    def clean_run(cmd, **_kwargs):
        return Done("f" * 40 + "\n" if list(cmd[:2]) == ["git", "rev-parse"] else "")

    monkeypatch.setattr(subprocess, "run", clean_run)
    clean = report_module._renderer_revision()
    assert "working-tree copy differs" not in clean
    assert clean.startswith("report.py sha256:")


def test_the_metric_counts_a_satisfying_recovery_on_any_of_several_calls():
    """R-004: the join walks every call of a task, not the first one it happens to match."""
    calls = [
        {"name": "read_file", "ok": True, "recovery": "accept"},
        {"name": "search", "ok": True, "recovery": "retry_new_args"},
    ]
    recoveries = [
        {"tool": "read_file", "attempt": 1, "verdict": "satisfies", "action": "accept",
         "executed": False},
        {"tool": "search", "attempt": 1, "verdict": "satisfies", "action": "retry_new_args",
         "executed": True},
    ]
    row = _healthy_row("on", calls=calls, recoveries=recoveries)
    assert metrics([row])["unnecessary_recovery_rate"] == 1.0

    # The same shape with the plane judging the second call `partial` is not a defect.
    row["record"]["recoveries"][1]["verdict"] = "partial"
    assert metrics([row])["unnecessary_recovery_rate"] == 0.0


def test_a_loss_with_matched_error_rates_carries_no_caveat():
    # Three tasks must move: that is the derived floor for task success (F-032).
    rows = [_result_row("off", success=True, task_id=f"t{i}") for i in (1, 2, 3, 4)]
    rows += [_result_row("on", success=(i == 1), task_id=f"t{i}") for i in (1, 2, 3, 4)]
    text = render(rows)
    assert "LOSS — plane-on quality is lower" in text
    assert "MATCHED PAIRS ONLY" not in text


def test_the_printed_call_saving_is_the_arithmetic_the_reader_can_do():
    """The verdict must be derivable from the table it summarises (F-027's class).

    The efficiency branch subtracted the arms' *unrounded* means, so the clean third pass's glm
    half printed `0.69 fewer model calls per task` above two cells reading `3.29` and `2.61`,
    which differ by **0.68** — a claim the reader cannot reproduce from what is in front of them.
    The saving now comes from the arm values at the precision the table prints, and the gate tests
    that same number, so the threshold and the printed figure cannot disagree either.

    Three tasks a side, because thirds are what make the rounding bite: 10/3 = 3.33 and
    5/3 = 1.67 differ by 1.66, while the unrounded difference is 1.67.
    """
    import re

    turns = {"t1": (3, 2), "t2": (3, 2), "t3": (4, 1)}
    rows = [
        _result_row(arm, success=True, task_id=task_id, turns=pair[0 if arm == "off" else 1])
        for task_id, pair in turns.items()
        for arm in ("off", "on")
    ]
    text = render(rows)
    assert "EFFICIENCY WIN" in text

    table = re.search(r"^\| LLM calls / task \| (\d+\.\d\d) \| (\d+\.\d\d) \|$", text, flags=re.M)
    printed = re.search(r"on (\d+\.\d\d) fewer model calls per task", text)
    assert table and printed, text
    visible = float(table.group(1)) - float(table.group(2))
    assert abs(visible - float(printed.group(1))) < 0.005, (
        f"the verdict prints {printed.group(1)} where the table's own cells differ by "
        f"{visible:.2f} ({table.group(1)} - {table.group(2)})"
    )


def test_a_fake_run_stamps_every_row_with_the_code_that_produced_it(tmp_path):
    """Q19: a row is evidence about a program, so it has to name the program."""
    rows = run_benchmark(load_tasks()[:1], ["provider-a"], tmp_path / "fake.jsonl", fake=True)
    assert rows
    for row in rows:
        code = row["code"]
        assert code["git_rev"], row
        assert code["git_dirty"] in (True, False), row
        assert len(code["thresholds_sha256"]) == 64, row


def test_a_report_refuses_an_artifact_spanning_two_code_states():
    """Q19's hazard: a resumed file that straddles a code change compares two programs."""
    rows = [_result_row("off", success=True), _result_row("on", success=True)]
    rows[0]["code"] = {"git_rev": "a" * 40, "git_dirty": False, "thresholds_sha256": "b" * 64}
    rows[1]["code"] = {"git_rev": "c" * 40, "git_dirty": False, "thresholds_sha256": "d" * 64}
    with pytest.raises(ValueError, match="more than one code state"):
        render(rows)


def test_an_unstamped_artifact_is_labelled_rather_than_guessed():
    """The committed pre-Q19 M4 artifact is exactly this case."""
    text = render([_result_row("off", success=True), _result_row("on", success=True)])
    assert "unstamped" in text


def test_a_plane_failure_counts_against_the_plane_instead_of_vanishing():
    """R-001: a decision-plane crash is an outcome, not upstream weather.

    Excluded as an "upstream failure" it disappears from the verdict completely, so the plane
    can never be held to account for its own reliability.
    """
    # Both arms complete their task, so task success cannot carry the verdict (R-004): the
    # only difference is that the plane crashed on one of them.
    rows = [_result_row("off", success=True), _result_row("on", success=True)]
    rows[1]["record"]["error"] = "plane: KeyError: missing decision"
    rows[1]["record"]["error_source"] = "plane"
    rows[1]["record"]["errors"] = [{"error": "plane: KeyError: missing decision",
                                    "error_source": "plane"}]

    text = render(rows)
    assert "no provider/task pair completed" not in text, "a plane failure is not an exclusion"
    assert "LOSS" in text
    assert "plane failure rate" in text, "the verdict must name the metric it rests on"


def test_an_upstream_failure_is_still_excluded_from_the_verdict():
    """The other half of R-001: a provider outage is evidence for neither arm."""
    rows = [_result_row("off", success=True), _result_row("on", success=False)]
    rows[1]["record"]["error"] = "ProviderError: HTTP 500 from p"
    rows[1]["record"]["error_source"] = "provider"

    assert "no provider/task pair completed" in render(rows)


def test_evidence_after_a_valid_recovery_is_validated_too():
    """R-002: the early return let a later malformed pair produce a clean rate.

    Two non-accept calls: the first is valid and satisfying, the second is missing `ok`. The
    old metric returned True on the first and never read the second, so malformed evidence
    became a plausible number -- the silent failure this project forbids. The first call must
    come first for this to have teeth: make it the malformed one and the old code raises too.
    """
    row = _result_row("on", success=True)
    row["task"] = {"id": "same-task", "expected_tool": "read_file", "failing_tool": False}
    row["record"]["tool_calls"] = [
        {"name": "read_file", "ok": True, "recovery": "different_tool"},
        {"name": "search", "recovery": "different_tool"},
    ]
    row["record"]["recoveries"] = [
        {"tool": "read_file", "action": "different_tool", "verdict": "satisfies"},
        {"tool": "search", "action": "different_tool", "verdict": "satisfies"},
    ]
    with pytest.raises(KeyError):
        metrics([row])


def test_a_plane_off_call_with_no_recovery_row_is_not_malformed_evidence():
    """R-001 (the round after): plane-off never judges anything, so `recovery=None` and no
    row is the normal case, not an orphan. Pairing it raised, and the committed artifacts
    could not be rendered at all -- a validation pass that rejects the ordinary case."""
    row = _result_row("off", success=True)
    row["task"] = {"id": "same-task", "expected_tool": "read_file", "failing_tool": False}
    row["record"]["tool_calls"] = [{"name": "read_file", "ok": True, "recovery": None}]
    row["record"]["recoveries"] = []

    assert metrics([row])["unnecessary_recovery_rate"] == 0.0


def test_a_later_provider_failure_cannot_erase_a_plane_failure():
    """A guard, not a regression test: the *report's* reading of a multi-failure history.

    The defect this was written for is in the loop, and `tests/test_loop.py
    ::test_a_later_provider_failure_does_not_erase_a_plane_failure` is what pins it. This
    case passes against the pre-fix renderer too, because a hand-built row carries the
    `error_source` the loop would have had to preserve -- said plainly, because a claim of
    teeth it does not have is worse than no test.

    A turn-start plane crash does not stop the loop calling the provider, and that call can
    fail too. Keeping only the last error let the provider outage overwrite the plane crash,
    after which the row was excluded as upstream and the plane's failure disappeared.
    """
    rows = [_result_row("off", success=True), _result_row("on", success=True)]
    rows[1]["record"]["errors"] = [
        {"error": "plane: RuntimeError: plane broke", "error_source": "plane"},
        {"error": "ProviderError: HTTP 500 from p", "error_source": "provider"},
    ]
    rows[1]["record"]["error"] = "plane: RuntimeError: plane broke"
    rows[1]["record"]["error_source"] = "plane"

    text = render(rows)
    assert "no provider/task pair completed" not in text, "a plane failure kept the pair"
    assert "plane failure rate" in text


def test_a_host_failure_cannot_alter_the_verdict_but_is_still_reported():
    """R-001 (third round): a harness bug must not manufacture a plane win or loss.

    The row is host-failed *and* unfinished, which is what a real crash looks like. Excluding
    it is the point: kept in, `finished=False` reads as a task-success regression and the
    verdict blames the plane for the harness's bug. The previous version of this test left
    the row `finished=True` and never asserted the verdict, so it hid exactly that.
    """
    rows = [_result_row("off", success=True), _result_row("on", success=True)]
    rows[1]["record"]["finished"] = False
    rows[1]["record"]["error"] = "TypeError: host bug"
    rows[1]["record"]["error_source"] = "loop"
    rows[1]["record"]["errors"] = [{"error": "TypeError: host bug", "error_source": "loop"}]

    text = render(rows)
    assert "no provider/task pair completed" in text, "a host-failed pair is not evidence"
    assert "host failure rate" in text, "but it is still reported"
    assert "task success" not in text.split("**Verdict:**")[1], (
        "the harness bug must not appear as a plane-on quality regression"
    )


def test_the_verdict_is_derivable_from_the_population_printed_beside_it():
    """F-027: a verdict no reader can check against the numbers beside it is not evidence.

    The third pass's `glm-5.3` half returned `LOSS` on *success with irrelevant context* while
    the report's only table showed that slice **equal** -- 31/34 in both arms, re-derived here
    with the report's own `_success` predicate. The verdict was computed over the matched-pair
    subset (31/33 vs 30/33), which the report referred to in prose and never printed, so the
    one metric the verdict named was invisible and a whole-table reading said the opposite.
    Both populations are printed now, and this asserts the second is the verdict's own inputs.
    """
    rows = load_results("bench/results/m4-glm-r2.jsonl")
    text = render(rows)
    assert text.count("| metric | plane off | plane on |") == 2, (
        "the report must print the population the verdict is computed over, not only refer to "
        "it (F-027)"
    )

    off = [row for row in rows if row["plane"] == "off"]
    on = [row for row in rows if row["plane"] == "on"]
    pairs = report_module.matched_pairs(off, on)
    matched_off = metrics([a for a, _ in pairs])
    matched_on = metrics([b for _, b in pairs])
    whole_off = metrics(off)

    section = text.split("the population the verdict uses")[1]
    for value in (
        matched_off["irrelevant_context_success"],
        matched_on["irrelevant_context_success"],
    ):
        assert f"{value * 100:.1f}%" in section, (
            "the metric the verdict names is not among the numbers printed beside it (F-027)"
        )

    # Otherwise this artifact cannot exhibit the defect and the test would pass vacuously.
    assert whole_off["irrelevant_context_success"] != matched_off["irrelevant_context_success"], (
        "this artifact's two populations agree, so it cannot pin the F-027 repair"
    )

    verdict = section.split("**Verdict:**")[1]
    assert "success with irrelevant context" in verdict
    assert matched_on["irrelevant_context_success"] < matched_off["irrelevant_context_success"], (
        "the verdict names a metric that must be a regression in the table it points at"
    )


def test_the_committed_reports_regenerate_from_their_artifacts():
    """Two claims at once, both enforced rather than asserted (R-002 of the fourth round).

    The regression the gate caught: a validation pass that rejects real evidence, so neither
    committed artifact renders. And the claim made when they were regenerated: that every
    metric, count and verdict reproduces. Checking for the words "Verdict:" would pass on
    arbitrary numbers, which is no check at all -- so this compares the whole report.

    Only the renderer-stamp line is normalised, because it names the program doing the
    rendering and must change whenever report.py changes.
    """
    import re as _re

    def normalise(text: str) -> str:
        return _re.sub(r"^\*\*Rendered by:\*\*.*$", "", text, flags=_re.M)

    for inputs, report in (
        (("bench/results/m4-r3.jsonl",),
         "bench/results/m4-r3-report.md"),
        (("bench/results/m4-glm-r2.jsonl", "bench/results/m4-qwen-r2.jsonl"),
         "bench/results/m4-report.md"),
        (("bench/results/m4-glm.jsonl", "bench/results/m4-qwen.jsonl"),
         "bench/results/m4-report-firstpass.md"),
    ):
        rows = [row for path in inputs for row in load_results(path)]
        assert normalise(render(rows)) == normalise(Path(report).read_text()), (
            f"{report} no longer reproduces from its inputs -- regenerate it, or say why the "
            "numbers moved"
        )


def test_an_unreadable_failure_provenance_raises_instead_of_deciding_the_verdict():
    """"Not plane" must not mean "anything that is not plane" (R-001, fourth round).

    An unrecognised source was silently accepted as provider-or-host evidence, so malformed
    evidence produced a plausible verdict *and* a confident caveat explaining it. The legacy
    shape -- one error, no history -- is the deliberate exception, and it is asserted here so
    the exception is a decision rather than an accident.
    """
    rows = [_result_row("off", success=True), _result_row("on", success=True)]
    rows[1]["record"]["error"] = "typo"
    rows[1]["record"]["errors"] = [{"error": "typo", "error_source": "typo"}]
    with pytest.raises(ValueError, match="unknown provenance"):
        render(rows)

    legacy = _result_row("on", success=True)
    legacy["record"]["error"] = "ProviderError: HTTP 500 from p"
    legacy["record"].pop("errors", None)
    legacy["record"].pop("error_source", None)
    assert "no provider/task pair completed" in render(
        [_result_row("off", success=True), legacy]
    ), "a row with no provenance history still reads as an upstream failure"


def test_a_summary_that_contradicts_the_failure_history_raises():
    """R-001 (fifth round): validating only the history left the summary unchecked.

    Two accounts of what failed, both plausible, and the verdict would be decided from one
    while the caveat explained the other.
    """
    rows = [_result_row("off", success=True), _result_row("on", success=True)]
    rows[1]["record"]["error"] = "TypeError: host bug"
    rows[1]["record"]["error_source"] = "loop"
    rows[1]["record"]["errors"] = [{"error": "ProviderError: HTTP 500", "error_source": "provider"}]
    with pytest.raises(ValueError, match="not one of its history entries"):
        render(rows)

    unknown = _result_row("on", success=True)
    unknown["record"]["error"] = "typo"
    unknown["record"]["error_source"] = "typo"
    unknown["record"]["errors"] = [{"error": "typo", "error_source": "provider"}]
    with pytest.raises(ValueError, match="unknown failure provenance"):
        render([_result_row("off", success=True), unknown])

    hollow = _result_row("on", success=True)
    hollow["record"]["error"] = "ProviderError: HTTP 500"
    hollow["record"]["error_source"] = "provider"
    hollow["record"]["errors"] = []
    with pytest.raises(ValueError, match="and an empty history"):
        render([_result_row("off", success=True), hollow])


def test_a_crossed_or_missing_summary_pair_raises():
    """R-001 (sixth round): membership was checked per field, so the summary could mix entries.

    The producer defines the summary as one label for the most consequential failure, so it
    must be one whole history entry. An exact-pair rule is the complete version of that; two
    independent membership checks were not, and a crossed pair sailed through both.
    """
    crossed = _result_row("on", success=True)
    crossed["record"]["error"] = "TypeError: host bug"          # entry one's error
    crossed["record"]["error_source"] = "plane"                 # entry two's source
    crossed["record"]["errors"] = [
        {"error": "TypeError: host bug", "error_source": "loop"},
        {"error": "plane: RuntimeError: broke", "error_source": "plane"},
    ]
    with pytest.raises(ValueError, match="not one of its history entries"):
        render([_result_row("off", success=True), crossed])

    missing = _result_row("on", success=True)
    missing["record"]["error"] = "ProviderError: HTTP 500"
    missing["record"]["errors"] = [{"error": "ProviderError: HTTP 500", "error_source": "provider"}]
    missing["record"].pop("error_source", None)
    with pytest.raises(ValueError, match="not one of its history entries"):
        render([_result_row("off", success=True), missing])


def test_impossible_failure_shapes_raise():
    """R-001 (seventh round): shapes `RunRecord.fail()` cannot produce must not render.

    Relationship checks were a sequence of holes -- an unknown source, a crossed pair, an
    entry with no message -- because each ruled out only what the last review named. A shape
    check is finite: exactly two fields, a message, a known source, and a summary that is
    (None, None) or one whole entry.
    """
    cases = {
        "provenance with no error": {"error": None, "error_source": "plane", "errors": []},
        "entry with no message": {"error": None, "error_source": "provider",
                                  "errors": [{"error_source": "provider"}]},
        "entry with an extra field": {"error": "boom", "error_source": "provider",
                                      "errors": [{"error": "boom", "error_source": "provider",
                                                  "extra": 1}]},
        "summary the history lacks": {"error": "boom", "error_source": "provider",
                                      "errors": [{"error": "other", "error_source": "provider"}]},
    }
    for label, record in cases.items():
        row = _result_row("on", success=True)
        row["record"].update(record)
        with pytest.raises(ValueError) as caught:
            render([_result_row("off", success=True), row])
        assert str(caught.value), label


def test_the_clean_and_the_failed_shapes_still_render():
    """The validator must not reject the shapes the producer actually emits."""
    clean = _result_row("on", success=True)
    clean["record"].update({"error": None, "error_source": None, "errors": []})
    assert "Verdict:" in render([_result_row("off", success=True), clean])

    failed = _result_row("on", success=True)
    failed["record"].update({
        "error": "plane: RuntimeError: broke", "error_source": "plane",
        "errors": [{"error": "plane: RuntimeError: broke", "error_source": "plane"}],
    })
    assert "plane failure rate" in render([_result_row("off", success=True), failed])


def test_the_impossible_summary_shape_raises_in_both_encodings():
    """Audit A-1: the seventh round's shape check covered only the history branch.

    A provenance with no message is impossible in either encoding -- `RunRecord.fail` writes
    the message, the source and the history entry together -- but it raised in one and was
    silently accepted in the other. The silently-accepted one is the legacy shape, which is
    what every committed row uses, and there it returned no sources at all: not excluded, not
    attributed, a decision-plane crash reading as a clean data point at a 0% plane failure
    rate. Patching the branch would have re-created the problem a level down, so the invariant
    is checked above it.
    """
    for label, record in (
        ("history form", {"error": None, "error_source": "plane", "errors": []}),
        ("legacy form, message dropped", {"error": None, "error_source": "plane"}),
    ):
        row = _result_row("on", success=True)
        row["record"].update(record)
        with pytest.raises(ValueError, match="no failure message"):
            render([_result_row("off", success=True), row])


def test_malformed_evidence_is_refused_as_a_value_error_not_a_traceback():
    """Audit A-2: `main()` catches ValueError, so a TypeError or a KeyError escapes as a
    traceback instead of the designed SystemExit message."""
    shapes = (
        ("scalar history", {"error": "boom", "error_source": "provider", "errors": 0}),
        ("boolean history", {"error": "boom", "error_source": "provider", "errors": False}),
        ("float history", {"error": "boom", "error_source": "plane", "errors": 3.5}),
        ("dict message", {"error": {"a": 1}, "error_source": "plane",
                          "errors": [{"error": {"a": 1}, "error_source": "plane"}]}),
        ("string entry", {"error": "boom", "error_source": "provider", "errors": ["boom"]}),
    )
    for label, record in shapes:
        row = _result_row("on", success=True)
        row["record"].update(record)
        with pytest.raises(ValueError) as caught:
            render([_result_row("off", success=True), row])
        assert str(caught.value), label


def test_the_legacy_default_still_reads_as_an_upstream_failure():
    """What the legacy exception is for, and the only thing it claims: a row written before
    provenance existed reads as the provider's failure, so the committed artifacts render."""
    row = _result_row("on", success=True)
    row["record"]["error"] = "ProviderError: HTTP 500 from p"
    row["record"].pop("errors", None)
    row["record"].pop("error_source", None)
    assert "no provider/task pair completed" in render(
        [_result_row("off", success=True), row]
    )
