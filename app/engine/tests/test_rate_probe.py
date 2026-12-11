"""The rate probe's arithmetic, checked for free — because the alternative is checking it
on a run that spends quota.

`bench/probe_rate_limits.py` gates a quota-spending run: its summariser is what decides
what the probe reports, and the probe's own self-test is hand-computable exactly so this
does not have to be discovered on a paid pass. `pythonpath` in `pyproject.toml` includes
`bench`, so the script is importable here rather than needing a package.

The second test is the one that matters most for a spending script: `--plan` must reach the
provider zero times, and the way to assert that is to run it with no key in the environment
at all. If `--plan` ever starts calling, it will raise rather than quietly spend.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROBE = ROOT / "bench" / "probe_rate_limits.py"


def test_the_probe_summariser_is_hand_checkable():
    import probe_rate_limits as prl

    assert prl.selftest() == 0


def test_a_single_reading_has_a_p50_and_a_zero_quantile_is_the_minimum():
    import probe_rate_limits as prl

    one = prl.summarise([{"latency_ms": 250.0, "input_tokens": 5}])
    assert one["latency"]["p50"] == 250.0 and one["latency"]["max"] == 250.0
    assert prl.quantile([10.0, 20.0, 30.0], 0.0) == 10.0
    assert prl.quantile([10.0, 20.0, 30.0], 1.0) == 30.0


def test_plan_makes_no_call_even_with_no_key_in_the_environment():
    """`--plan` must be free. Proven by running it where a live call could not succeed."""
    env = {k: v for k, v in os.environ.items() if k != "TYPESAFE_API_KEY"}
    out = subprocess.run(
        [sys.executable, str(PROBE), "--plan"],
        capture_output=True,
        text=True,
        env=env,
        cwd=str(ROOT),
        timeout=120,
    )
    assert out.returncode == 0, out.stdout + out.stderr
    assert "--plan: no calls made." in out.stdout


def test_the_refusal_capture_journals_only_refusals(tmp_path):
    """The guard for the defect the probe caused: a success must not become a fault row.

    `RecordingTransport(inner, path, record_errors=True)` journals successes as well, and
    pointed at a committed fault corpus that wrote 200 ordinary rows into it. `RefusalCapture`
    is the fix, and this is the assertion that it stays fixed.
    """
    import probe_rate_limits as prl
    from decision_plane import RecordingTransport, read_fixture

    class Refuses:
        def __init__(self) -> None:
            self.calls = 0

        def send(self, state, questions, model):
            self.calls += 1
            if self.calls % 2:
                return {"model": model, "answers": {"q": {"type": "noul", "noul": 0.9}},
                        "usage": {"input_tokens": 7}}
            raise RuntimeError("throttled by the test")

    path = tmp_path / "capture.json"
    inner = Refuses()
    capture = prl.RefusalCapture(inner, RecordingTransport(inner, path))

    questions = {"q": {"type": "noul", "instructions": "Is it okay?"}}
    for i in range(4):
        state = {"value": i}  # a distinct request each time, so fingerprints do not collide
        try:
            capture.send(state, questions, "jev-test")
        except RuntimeError:
            pass

    rows = read_fixture(path)
    assert inner.calls == 4, "the wrapper did not delegate every call"
    assert capture.refusals == 2, f"expected 2 refusals, counted {capture.refusals}"
    assert len(rows) == 2, (
        f"the capture holds {len(rows)} rows for 2 refusals — a successful call became a "
        f"fixture row, which is the defect that polluted the fault corpus"
    )
    assert all(entry.get("fault") == "live" for entry in rows.values()), rows
    assert all(entry.get("kind") == "error" for entry in rows.values()), rows
