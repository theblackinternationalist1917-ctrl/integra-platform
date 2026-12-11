"""Doc smoke tests — a claim in prose and the artifact it quotes stay in step.

Three findings sit in the gap between a document and the repo it describes:

* **F-005** — the README quick start's only `python` fence did not compile (a literal `...`
  inside a dict literal), and its trailing comment claimed 12 judgments where the block's own
  call puts 10 on the wire. Nothing compiled the fence, so nothing could notice.
* **F-008** — the batching table's latency columns sit under a section headed *MEASURED*
  while no committed artifact carries a latency sample (F-001 withdrew the ranges; the
  columns survived unmarked). The caveat lived in the paragraph *below* the table, so a
  reader quoting the table alone walked away with a number this repo cannot produce.
* **F-009** — `ops/AUDIT_STATE.md` told a reader to check `ops/.audit.lock.d/` (a directory)
  and `ops/.audit.lock.d/started`, neither of which the lease has been since `a221cf5`: it is
  a **file** holding `<epoch> <token>`. The documented check therefore could never fire.
* **F-012** — the README quick start called `FakeTransport()` a fixture replay. That
  transport returns deterministic hash-derived synthetic answers and never opens a fixture
  (`ReplayTransport` does), so the first thing a reader runs was labelled as recorded Jev
  answers.
* **F-013** — `ops/BUILD_LOG.md` claims to be append-only, and one tick's write-back
  *replaced* the previous tick's row instead of appending after it, so a whole tick vanished
  from the timing record. The row is restored here (with the end it never observed recorded
  as unknown) and the property is pinned: every row committed at HEAD is still present, in
  order.
* **W2.7** (the lane's own board, not `ops/AUDIT_FINDINGS.md`) — the two artifacts this lane
  writes every tick, `ops/WORKFLOWS_STATE.md` and `ops/WORKFLOWS_LOG.md`, had **no shape gate at
  all**: a row split by a literal `|` inside a cell (W2.5) and a table fragmented by blank lines
  (W2.6) were both found by a hand-run checker and could each be reintroduced silently. The
  checker is `scripts/table_shape.py` (+ its rendering sibling), and the tests below read it
  rather than re-implementing it.

Each test fails against the tree before its fix and passes after it. They are deliberately
about prose, not behaviour: the behaviour is pinned elsewhere (`test_replay.py`,
`test_trace.py`), and what went wrong repeatedly was the prose drifting away from it.
"""

from __future__ import annotations

import importlib.util
import re
import subprocess
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path

import pytest

import decision_plane
from decision_plane import FakeTransport

ROOT = Path(__file__).resolve().parents[1]
README = ROOT / "README.md"
PLAN = ROOT / "docs" / "PLAN.md"
AUDIT_STATE = ROOT / "ops" / "AUDIT_STATE.md"
AUDIT_FINDINGS = ROOT / "ops" / "AUDIT_FINDINGS.md"
LEASE_LIB = ROOT / "ops" / "lease.sh"
BUILD_LOG = ROOT / "ops" / "BUILD_LOG.md"
LANE_STATE = ROOT / "ops" / "WORKFLOWS_STATE.md"
LANE_LOG = ROOT / "ops" / "WORKFLOWS_LOG.md"


def _fences(text: str, tag: str = "python") -> list[str]:
    return re.findall(r"```" + tag + r"\n(.*?)```", text, re.S)


# --- F-006 · "N tests" is a claim about this suite, not decoration ---------------


def test_suite_size_claims_match_the_suite(request):
    """The minimum suite size is quoted in four places across README and PLAN.

    It has drifted before (F-006 kept a stale milestone line beside a correct table).
    The count varies with platform and optional dependencies, so the documented count is a
    lower bound. Keep all four claims consistent and verify the full collection meets it.
    A partial run skips this: the claims are about the whole suite.
    """
    collected = len(request.session.items)
    if collected < 50:
        pytest.skip("partial run — these claims quote the whole suite")

    claims = [
        (f"{path.name}: {m.group(0)}", int(m.group(1)))
        for path in (README, PLAN)
        for m in re.finditer(r"\bat least (\d+) tests\b", path.read_text())
    ]
    assert len(claims) == 4, f"the suite-size claims moved or changed shape: {claims}"
    assert len({n for _, n in claims}) == 1, f"the suite-size claims disagree: {claims}"
    wrong = [where for where, n in claims if n > collected]
    assert not wrong, f"the suite is {collected} tests; these claims disagree: {wrong}"


# --- F-005 · the quick start compiles, and its count is the wire's ---------------


def test_readme_python_fences_compile():
    fences = _fences(README.read_text())
    assert fences, "README.md has no python fence to check"
    for i, src in enumerate(fences):
        compile(src, f"{README.name}:python fence {i}", "exec")


def test_readme_quick_start_runs_and_its_judgment_count_matches(monkeypatch):
    """The block is executed as written, keyless, against a transport that records the wire.

    Before the fix the fence raised `SyntaxError`; with only the syntax repaired and the
    comment left at 12, the count assertion below is what fails.
    """
    text = README.read_text()
    claim = re.search(r"\[one request, (\d+) judgments\]", text)
    assert claim, "README.md no longer states the quick start's judgment count"
    src = next((f for f in _fences(text) if "default_plane" in f), None)
    assert src, "README.md has no runnable quick-start block"

    seen: list[FakeTransport] = []

    def factory(*args, **kwargs):
        transport = FakeTransport(*args, **kwargs)
        seen.append(transport)
        return transport

    monkeypatch.setattr(decision_plane, "FakeTransport", factory)
    exec(compile(src, str(README), "exec"), {"__name__": "__readme_quick_start__"})

    assert len(seen) == 1, "the quick start built no transport"
    calls = seen[0].calls
    assert len(calls) == 1, "the quick start should make exactly one request"
    assert len(calls[0]["questions"]) == int(claim.group(1)), (
        f"README claims {claim.group(1)} judgments; the block sends "
        f"{len(calls[0]['questions'])}"
    )


# --- F-008 · no latency figure is printed without its caveat ---------------------


def _line_starting(text: str, prefix: str, path: Path) -> str:
    found = next((ln for ln in text.splitlines() if ln.startswith(prefix)), None)
    assert found, f"{path.name} no longer carries the table row {prefix!r}"
    return found


def test_latency_figures_are_backed_by_the_committed_trace():
    """F-008's caveat may be removed only after the trace itself lands.

    The original fix marked latency columns ``uncommitted``. Q17 replaces that prose with
    three append-only live samples per question count, so the stronger pin is now that the
    figures printed in both documents are values recomputed from that artifact.
    """
    from decision_plane.trace import read_jsonl
    from trace_report import batching_summary

    summary = batching_summary(read_jsonl(ROOT / "traces" / "m0-batching.jsonl"))
    assert [int(row["repeats"]) for row in summary] == [3, 3, 3, 3]
    one, twenty_five = summary[0], summary[-1]
    readme = README.read_text()
    plan = PLAN.read_text()
    assert f"| 1 | {one['p50_ms']:.0f} ms |" in readme
    assert f"| 25 | **{twenty_five['p50_ms']:.0f} ms** |" in readme
    for row in summary:
        expected = (
            f"| {int(row['questions'])} | "
            f"{'**' if row['questions'] == 25 else ''}{row['p50_ms']:.0f}"
        )
        assert expected in plan


# --- F-009 · the documented audit BUSY check matches the lease --------------------


def _documented_audit_busy_check() -> str:
    found = re.search(r"`([^`]*\[ -f ops/\.audit\.lock\.d \][^`]*)`", AUDIT_STATE.read_text())
    assert found, (
        "ops/AUDIT_STATE.md no longer carries an executable check for the audit lease; "
        "the lease is a *file* holding `<epoch> <token>` (F-009)"
    )
    return found.group(1)


def _busy(expression: str, lease: Path) -> bool:
    """Run the documented check verbatim, against a lease at `lease`."""
    out = subprocess.run(
        ["bash", "-c", expression.replace("ops/.audit.lock.d", str(lease))],
        capture_output=True,
        text=True,
    )
    return out.returncode == 0


def test_documented_audit_busy_check_matches_the_lease_the_library_writes(tmp_path):
    expression = _documented_audit_busy_check()
    lease = tmp_path / "audit.lock"

    # A fresh lease, written by the library itself, must read as live.
    acquired = subprocess.run(
        ["bash", "-c", f'. "{LEASE_LIB}"; lease_acquire "{lease}" "test-token" 1500'],
        capture_output=True,
        text=True,
    )
    assert acquired.returncode == 0, acquired.stdout + acquired.stderr
    assert re.fullmatch(r"\d+ test-token\n", lease.read_text()), lease.read_text()
    assert _busy(expression, lease), "the documented check cannot see a live lease"

    # An epoch past the threshold is stale, and a missing lease is nothing.
    lease.write_text("1000000000 ancient-token\n")
    assert not _busy(expression, lease)
    lease.unlink()
    assert not _busy(expression, lease)


# --- F-012 · the quick start names the transport it actually builds ----------------


def _quick_start_block() -> str:
    src = next((f for f in _fences(README.read_text()) if "default_plane" in f), None)
    assert src, "README.md has no runnable quick-start block"
    return src


def test_readme_quick_start_names_the_transport_it_builds():
    """`FakeTransport` returns deterministic hash-derived answers; it never opens a fixture.

    The block's inline comment used to read "replays fixtures", which is `ReplayTransport`'s
    job and not what the reader is looking at: the synthetic transport's own docstring says
    its answers "carry no information about what Jev would actually say". The pin is that the
    prose names *this* transport as synthetic — and that the class agrees with the prose
    (it declares itself synthetic and is deterministic, not fixture-backed).
    """
    lines = _quick_start_block().splitlines()
    at = next((i for i, ln in enumerate(lines) if "default_plane(" in ln), None)
    assert at is not None, "the quick start no longer builds a plane by hand"
    line = lines[at]
    assert "FakeTransport" in line, f"the quick start's transport line moved: {line!r}"

    # The explanation runs over the comment lines *below* the call as well: a contradiction
    # in a continuation comment (F-012's review, R-002) is still the block's prose.
    comment_lines = []
    for ln in lines[at:]:
        if "#" not in ln:
            break
        comment_lines.append(ln.split("#", 1)[1])
    comment = re.sub(r"\s+", " ", " ".join(comment_lines)).lower()
    assert "synthetic" in comment, (
        "the quick start must label its transport synthetic — it derives deterministic "
        f"hash-based answers and opens no fixture (F-012): {line!r}"
    )
    assert "replay" not in comment, (
        "replaying fixtures is `ReplayTransport`'s job; the quick start builds "
        f"`FakeTransport` (F-012): {line!r}"
    )
    assert re.search(r"\bno fixture\b|\bwithout a fixture\b", comment), (
        "the quick start's explanation must carry the promise its transport keeps — no "
        f"fixture is read (F-012): {line!r}"
    )

    # The prose and the artifact have to agree about which one this is.
    synthetic = decision_plane.FakeTransport
    assert synthetic.synthetic is True
    assert synthetic is not decision_plane.ReplayTransport
    battery = {"q": {"type": "noul", "instructions": "ignore me"}}
    assert synthetic().send({}, battery, "m")["answers"] == synthetic().send({}, battery, "m")["answers"], (
        "the transport the quick start builds must be deterministic"
    )


# --- F-013 · the build log is append-only, and a deleted row stays visible ---------


BUILD_LOG_ROW = re.compile(r"\|\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}Z)\s*\|")

# The seven rows of this file written before F-010's remedy keep their only stamp in the
# **end** cell and carry `—` where the start would be (measured 2026-10-17, tick W13: the file
# carries 55 data rows and 7 of them are unstamped). A reader keyed on the start stamp cannot
# see any of them, so a tick that deleted or reordered one of those rows passed every walk
# below -- which is the W10.3 hole (a reader blind to part of its population, and an assertion
# that compared it to a sibling reader which shrank the same way) on the log that predates this
# lane. Their identity is therefore taken from the cells that are never legitimately rewritten:
# the start cell **as written** (here the literal `—`) and the queue cell. A stamp in the *end*
# cell is not an identity: F-010's remedy explicitly permits correcting that cell (`f313492`
# did), so keying on it would read a permitted correction as a lost row, which is the expensive
# direction. The widening is a no-op on the recorded maps -- measured over all 57 revisions,
# the loss map stays `{('2026-09-17 18:06Z', 'F-004')}` and the corrections map stays the two
# documented transitions.
#
# This log carries `\|` escapes since W17 (2026-10-17), which escaped three rows that split on
# content pipes in their summary cell, so every positional reader below splits on *unescaped*
# pipes only -- the same rule `_wlog_cells` uses for `ops/WORKFLOWS_LOG.md`.
BUILD_LOG_UNSTAMPED_START = "—"


def _build_log_row_key(line: str) -> tuple[str, str] | None:
    """A build-log row's identity -- (start cell as written, queue cell) -- or `None`.

    `None` means "not a data row this reader can key": the header, the separator, or a line
    whose start cell is neither a stamp nor the recorded `—`. `_build_log_file_rows` is the
    population these keys are asserted against, so this reader's own criterion has to stay
    independent of it -- a reader that walked the population list would make that assertion
    tautological.
    """
    if not line.startswith("|"):
        return None
    # Split on *unescaped* pipes only: this log now carries `\|` inside cells (W17 repaired
    # three split rows by escaping their content pipes), and a bare `line.split("|")` would
    # shift every cell after an escape — the queue cell included, which reads as a different
    # row (the same trap `_wlog_cells` names for `ops/WORKFLOWS_LOG.md`).
    cells = re.split(r"(?<!\\)\|", line)
    if len(cells) < 7:
        return None
    m = BUILD_LOG_ROW.match(line)
    start = m.group(1) if m else cells[1].strip()
    if not m and start != BUILD_LOG_UNSTAMPED_START:
        return None
    queue = cells[3].strip()
    if not queue:
        return None
    return (start, queue)

# F-013 documents exactly one row that genuinely disappeared from this log: the `18:06Z`
# tick, replaced by the next tick's write-back at `221253e` (restored above). Every other
# revision of the file is a pure append — cell corrections included, since `f313492`
# corrected an end time in place, which is F-010's own remedy. The record is keyed by
# *transition*, not just by row: a row lost, restored and lost again is a second loss and
# must fail, so the test compares the whole mapping rather than the set of keys.
LOST_ROWS_RECORDED = {("2026-09-17 18:06Z", "F-004"): ["87c8a50→221253e"]}

# Rows whose two timing cells cannot both be true: the start was written ahead of the event
# instead of measured when the work began (F-010). Nothing checked this until the test below
# -- `tests/test_docs.py` guarded row identity and stable-cell edits, but never whether the
# times a row asserts are internally possible. Named, not excused: a sixth instance fails.
IMPOSSIBLE_TIMING_RECORDED = {
    ("2026-09-18 05:00Z", "Q19"),
    ("2026-09-18 07:10Z", "Q21–Q26 review, 8 gate rounds, contract fix"),
    ("2026-09-18 07:20Z", "audit A-1…A-4"),
    ("2026-09-18 07:57Z", "F-015 (from the M1 claim audit)"),
    ("2026-09-18 08:03Z", "F-017 (from the M1 claim audit)"),
}


# Q18 closes the narrower hole left by F-013: keeping (start, queue) while replacing the
# rest of a row used to pass. These are the only historical stable-cell corrections, each
# already explained in F-010/F-013 -- plus the third below, which is the F-010 remedy applied
# under a collision rather than a licence: the draft row was committed by another session
# while the tick was still writing it. Keying by transition prevents an exception from
# becoming a general licence to edit that row again.
CORRECTED_ROWS_RECORDED = {
    ("2026-09-17 17:08Z", "F-004"): [
        "170d380→4cae6f1",
        "d75780d→f313492",
    ],
    # 2026-09-18 12:53Z / this lane's Q31 tick. Another session committed this lane's
    # in-progress write-back as `c69c5a7` (12:58:30Z, mid-tick) and captured the row as a
    # draft: end `13:38Z`, duration `45`, neither of which had happened -- the F-010 class,
    # written because the tick estimated elapsed time instead of reading the clock. `fc0697a`
    # corrected both cells to the observed `12:59Z` / `6`, and the row's own summary says so.
    ("2026-09-18 12:53Z", "Q29 (ticked, write-back), Q31 (landed), Q32 (queued)"): [
        "c69c5a7→fc0697a",
    ],
}


def _build_log_file_rows(text: str) -> list[str]:
    """Every data row the file itself carries: `|`-starting lines, less header and separator.

    This is the population `_row_ids` must see. Before W13 the two readers below matched one
    start-stamp pattern, so the seven rows carrying `—` in the start cell were invisible to
    *both* and the walks read 48 of the file's 55 rows while reporting no losses.
    """
    return [line for line in text.splitlines() if line.startswith("|")][2:]


def _row_ids(text: str) -> list[tuple[str, str]]:
    """Each tick row's identity — utc start and queue id — in file order.

    Deliberately not the whole line: correcting the end, minutes or summary cells in place
    is permitted (F-010), and `f313492` did exactly that. Deleting or reordering a *row* is
    what these tests pin. The seven rows whose start cell is `—` are keyed by that cell as
    written, so they are walked rather than skipped (see `_build_log_row_key`).
    """
    ids = []
    for line in text.splitlines():
        key = _build_log_row_key(line)
        if key:
            ids.append(key)
    return ids


def _stable_rows(text: str) -> dict[tuple[str, str], tuple[str, str, str, str]]:
    """Identity -> stable evidence cells: end, commit, tests, duration.

    Summary prose may be clarified without changing the evidence. The four returned cells
    may only change in the explicitly recorded historical corrections above.
    """
    rows = {}
    for line in text.splitlines():
        key = _build_log_row_key(line)
        if not key:
            continue
        cells = re.split(r"(?<!\\)\|", line)
        rows[key] = tuple(cells[i].strip() for i in (2, 4, 5, 6))
    return rows


def _lost_rows(older: Sequence, newer: Sequence) -> list:
    """Rows `older` carries that `newer` no longer does, or carries out of order."""
    have = set(newer)
    lost = [row for row in older if row not in have]
    i = 0
    for row in newer:
        if i < len(older) and row == older[i]:
            i += 1
    if i < len(older) and older[i] not in lost:
        lost.append(older[i])
    return lost


def _git(*args: str) -> str | None:
    """Read the authoring repository's history when this source is its repository root."""
    return _git_in(ROOT, *args)


def test_the_row_a_tick_overwrote_is_back_and_carries_no_unobserved_end():
    """F-013's own harm: the 18:06Z tick left no row at all, so a tick is invisible.

    The row came from `87c8a50`. Its `18:15Z` / `9` cells were written ahead of the event
    (F-010's defect, in the row that the same audit had already flagged), so they are not
    restored as evidence: the end is recorded as unknown.
    """
    restored = next(
        (ln for ln in BUILD_LOG.read_text().splitlines() if ln.startswith("| 2026-09-17 18:06Z")),
        None,
    )
    assert restored, (
        "ops/BUILD_LOG.md is the timing record the schedule is tuned from, and the 18:06Z "
        "tick's row is missing again (F-013)"
    )
    cells = re.split(r"(?<!\\)\|", restored)
    assert "a240711" in cells[4], restored
    assert cells[2].strip() == "—" and cells[6].strip() == "—", (
        "the restored row must not carry an end or a duration that was never observed "
        f"(F-010/F-013): {restored!r}"
    )


def test_the_build_log_never_loses_or_reorders_a_row_before_it_commits():
    """The pre-commit gate: the working tree carries every row HEAD committed, in order.

    This is the half that fires *before* a tick commits damage — which is when it matters,
    because afterwards HEAD and the file agree again. The history half below is what still
    holds on a clean checkout.
    """
    committed = _git("show", "HEAD:ops/BUILD_LOG.md") or ""
    if not committed:
        pytest.skip("not a git checkout carrying ops/BUILD_LOG.md at HEAD")

    lost = _lost_rows(_row_ids(committed), _row_ids(BUILD_LOG.read_text()))
    assert not lost, (
        "the working tree no longer carries every row HEAD committed (F-013) — a row was "
        f"deleted or reordered: {lost} (see LOST_ROWS_RECORDED for the one exception the "
        "history records)"
    )


def test_the_build_log_never_replaces_a_committed_rows_evidence_cells():
    """Q18: preserving only start/queue is not enough; stable cells must survive too."""
    committed = _git("show", "HEAD:ops/BUILD_LOG.md") or ""
    if not committed:
        pytest.skip("not a git checkout carrying ops/BUILD_LOG.md at HEAD")
    before = _stable_rows(committed)
    after = _stable_rows(BUILD_LOG.read_text())
    changed = {key: (value, after.get(key)) for key, value in before.items()
               if after.get(key) != value}
    assert not changed, (
        "a committed build-log row had its end/commit/tests/duration evidence replaced "
        f"in the working tree (Q18): {changed}"
    )


def test_the_only_row_this_log_ever_lost_is_the_one_f013_restored():
    """Every revision of the file git knows about, not just the one before the commit.

    Comparing the working tree with HEAD is a gate, not a proof: once a deletion is
    *committed*, the two are identical and the gate is tautological. Walking the file's own
    history makes a committed deletion visible forever, and asserting the complete loss
    mapping exactly (`==`, not `<=`) keeps the record from becoming a licence to lose more
    rows later — including the same row a second time. Every revision of this file is a pure
    append apart from the single transition F-013 records; the run that established that is
    quoted in the finding.
    """
    shas = _git("log", "--first-parent", "--format=%H", "--", "ops/BUILD_LOG.md") or ""
    if len(shas.split()) < 2:
        pytest.skip("not a git checkout carrying a history for ops/BUILD_LOG.md")
    revs = list(reversed(shas.split()))
    versions = [_git("show", f"{sha}:ops/BUILD_LOG.md") or "" for sha in revs]
    assert versions[0], "the oldest revision of ops/BUILD_LOG.md did not read back"

    # The population the walk actually saw, asserted *before* the map it feeds: an exact map
    # means nothing if the reader was blind, and this reader was -- measured 2026-10-17 (tick
    # W13), it read 48 of the file's 55 rows. W10.1's hole, on this log.
    counts = [len(_row_ids(v)) for v in versions]
    assert all(c > 0 for c in counts), (
        f"a revision of ops/BUILD_LOG.md read as carrying no rows ({counts}), so the row "
        "reader is blind and 'no unrecorded loss' would mean nothing"
    )
    assert counts[-1] > counts[0], (
        f"ops/BUILD_LOG.md did not grow across its own history ({counts[0]} -> {counts[-1]} "
        "rows), so nothing was really walked"
    )

    losses: dict[tuple[str, str], list[str]] = {}
    for i in range(len(revs) - 1):
        for row in _lost_rows(_row_ids(versions[i]), _row_ids(versions[i + 1])):
            losses.setdefault(row, []).append(f"{revs[i][:7]}→{revs[i + 1][:7]}")

    unrecorded = {row: where for row, where in losses.items() if row not in LOST_ROWS_RECORDED}
    assert not unrecorded, (
        "a tick row was deleted or reordered in this log's committed history and nothing "
        f"here records which one (F-013): {unrecorded}"
    )
    assert losses == LOST_ROWS_RECORDED, (
        "LOST_ROWS_RECORDED no longer describes what the history did, transition for "
        f"transition — it records {LOST_ROWS_RECORDED} and the history shows {losses}"
    )


def test_the_only_stable_cell_corrections_are_the_documented_exceptions():
    """Q18's history half: corrections are named transitions, not silent forgiveness."""
    shas = _git("log", "--first-parent", "--format=%H", "--", "ops/BUILD_LOG.md") or ""
    if len(shas.split()) < 2:
        pytest.skip("not a git checkout carrying a history for ops/BUILD_LOG.md")
    revs = list(reversed(shas.split()))
    versions = [_stable_rows(_git("show", f"{sha}:ops/BUILD_LOG.md") or "") for sha in revs]
    corrections: dict[tuple[str, str], list[str]] = {}
    for i in range(len(revs) - 1):
        for key in versions[i].keys() & versions[i + 1].keys():
            if versions[i][key] != versions[i + 1][key]:
                corrections.setdefault(key, []).append(
                    f"{revs[i][:7]}→{revs[i + 1][:7]}"
                )
    assert corrections == CORRECTED_ROWS_RECORDED, (
        "stable build-log evidence changed outside the two documented F-010/F-013 "
        f"corrections (Q18): expected {CORRECTED_ROWS_RECORDED}, saw {corrections}"
    )


def test_the_build_log_row_reader_sees_every_row_the_file_carries():
    """The reader's population is asserted against the *file*, not against a sibling reader.

    Measured 2026-10-17 (tick W13): `_row_ids` and `_stable_rows` both keyed on
    `BUILD_LOG_ROW`, a start-stamp pattern, and seven of the file's 55 data rows carry `—`
    where the start would be -- so all three walks (this log's two history walks and the
    pre-commit pair) read 48 rows and reported clean. Two readers sharing one blind pattern is
    not a cross-check: the walk is complete and simply cannot see part of its population, which
    is W2.5's class reached by the other mechanism (there: a walk that stopped at a blank line;
    here: rows the pattern cannot match). The population therefore comes from the file.
    """
    text = BUILD_LOG.read_text()
    file_rows = _build_log_file_rows(text)
    unread = [row[:60] for row in file_rows if _build_log_row_key(row) is None]
    ids = _row_ids(text)
    assert len(ids) == len(file_rows), (
        "the build-log row reader walked a fraction of the file: it read "
        f"{len(ids)} rows where ops/BUILD_LOG.md carries {len(file_rows)} data rows, so its "
        "'no row was lost' is a claim about the rows it could parse -- the rows it could not "
        f"key are {unread}"
    )
    repeated = sorted({k for k in ids if ids.count(k) > 1})
    assert not repeated, (
        "two rows of ops/BUILD_LOG.md share one identity, so a loss walk keyed on it cannot "
        f"tell them apart and a swap would read as no loss: {repeated}"
    )


# --- the workflows log is append-only too, and a tick's timing record survives ---------
#
# `ops/WORKFLOWS_LOG.md` is this lane's own record, and it carries the same F-013 class of
# risk as the build log above: a tick that *replaced* a row instead of appending one leaves a
# file that is shape-clean and cell-clean — `scripts/table_shape.py` and
# `scripts/table_render_shape.py` read the file as it now is — so no reading this repo
# already had could refuse it. The BUILD_LOG block above is the apparatus; this is the same
# walk over this lane's log.
#
# Measured 2026-10-17 (tick W10.1) over all 36 revisions of the file: every revision is a
# pure append, so the loss map is empty *on purpose*, and the single stable-cell change is
# the one recorded below — the W2.12 row was written before its own commit, as the log
# requires, carrying a placeholder in its commit cell, and `000c2ba` replaced that cell with
# the sha that resolves. Recorded rather than forgiven: an empty map that nothing checks
# would be a gate that cannot fail, which is why the history test asserts the population it
# walked before it asserts the map.
#
# The cells are split on *unescaped* pipes only: this log carries three `\|` escapes (and
# `ops/BUILD_LOG.md` carries ten since W17), and the obvious `line.split("|")` mis-slices every
# row holding one — which shifts the identity cell and reads as a lost row.
WORKFLOWS_LOG = ROOT / "ops" / "WORKFLOWS_LOG.md"
WORKFLOWS_LOG_ROW = re.compile(r"\|\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?Z)\s*\|")

WLOG_LOST_ROWS_RECORDED: dict[tuple[str, str], list[str]] = {}
WLOG_CORRECTED_ROWS_RECORDED: dict[tuple[str, str], list[str]] = {
    (
        "2026-10-17 06:30Z",
        '**W2.12 — the failing-check assertion asserted an empty list where the claim was that no list exists** (tick `7495221d3dcf`, DeepSeek)',
    ): ["7679714→000c2ba"],
    # The Oct 23 audit measured this correction from both immutable commit blobs.
    # Retain the exact transition, rather than accepting arbitrary future rewrites.
    (
        "2026-10-23 13:17Z",
        '**W11.11 — increment 10: Settings offers the five decisions on a procedure, so a person decides rather than only reads** (app, source)',
    ): ["bf6b5b6→b69f026"],
}


def _wlog_cells(line: str) -> list[str]:
    """A row's cells, split on unescaped pipes only (three rows carry `\\|`)."""
    return re.split(r"(?<!\\)\|", line)


def _wlog_row_ids(text: str) -> list[tuple[str, str]]:
    """Each tick row's identity — its UTC start and its `item` cell — in file order."""
    ids = []
    for line in text.splitlines():
        m = WORKFLOWS_LOG_ROW.match(line)
        if m:
            ids.append((m.group(1), _wlog_cells(line)[3].strip()))
    return ids


def _wlog_stable_rows(text: str) -> dict[tuple[str, str], tuple[str, str, str, str]]:
    """Identity -> stable evidence cells: end, commits, suite, minutes."""
    rows = {}
    for line in text.splitlines():
        m = WORKFLOWS_LOG_ROW.match(line)
        if not m:
            continue
        cells = _wlog_cells(line)
        rows[(m.group(1), cells[3].strip())] = tuple(cells[i].strip() for i in (2, 4, 5, 6))
    return rows


# Follow the integrated mainline: sibling snapshots are not successive edits.
def _wlog_history() -> list[str]:
    """Every revision of this lane's log that git knows about, oldest first."""
    shas = _git("log", "--first-parent", "--format=%H", "--", "ops/WORKFLOWS_LOG.md") or ""
    return list(reversed(shas.split()))


def test_the_workflows_log_never_loses_or_reorders_a_row_before_it_commits():
    """The pre-commit gate: this lane's write-back appends a row, never replaces one."""
    committed = _git("show", "HEAD:ops/WORKFLOWS_LOG.md") or ""
    if not committed:
        pytest.skip("not a git checkout carrying ops/WORKFLOWS_LOG.md at HEAD")
    lost = _lost_rows(_wlog_row_ids(committed), _wlog_row_ids(WORKFLOWS_LOG.read_text()))
    assert not lost, (
        "the working tree no longer carries every row HEAD committed — the F-013 class, on "
        f"this lane's own log: a row was deleted or reordered: {lost}"
    )


def test_the_workflows_log_never_replaces_a_committed_rows_evidence_cells():
    """Q18 on this log: preserving start/item is not enough; the evidence must survive."""
    committed = _git("show", "HEAD:ops/WORKFLOWS_LOG.md") or ""
    if not committed:
        pytest.skip("not a git checkout carrying ops/WORKFLOWS_LOG.md at HEAD")
    before = _wlog_stable_rows(committed)
    after = _wlog_stable_rows(WORKFLOWS_LOG.read_text())
    changed = {k: (v, after.get(k)) for k, v in before.items() if after.get(k) != v}
    assert not changed, (
        "a committed row of this lane's log had its end/commits/suite/minutes evidence "
        f"replaced in the working tree: {changed}"
    )


def test_the_workflows_log_history_records_no_lost_row():
    """Every revision git knows about: the log appended, and nothing was ever dropped.

    Comparing the working tree with HEAD is a gate, not a proof — once a deletion is
    committed the two agree again, so only the file's own history makes a committed
    replacement visible forever. The recorded map is empty on purpose, so the population the
    walk actually saw is asserted first: a walk whose row reader returned `[]` for every
    revision would report no losses and read green, which is the hole this closes.
    """
    revs = _wlog_history()
    if len(revs) < 2:
        pytest.skip("not a git checkout carrying a history for ops/WORKFLOWS_LOG.md")
    versions = [_git("show", f"{sha}:ops/WORKFLOWS_LOG.md") or "" for sha in revs]
    assert versions[0], "the oldest revision of ops/WORKFLOWS_LOG.md did not read back"

    counts = [len(_wlog_row_ids(v)) for v in versions]
    assert all(c > 0 for c in counts), (
        f"a revision of ops/WORKFLOWS_LOG.md read as carrying no rows ({counts}), so the row "
        "reader is blind and 'no losses' would mean nothing"
    )
    assert counts[-1] > counts[0], (
        f"the log did not grow across its own history ({counts[0]} -> {counts[-1]} rows), so "
        "nothing was really walked"
    )

    losses: dict[tuple[str, str], list[str]] = {}
    for i in range(len(revs) - 1):
        for row in _lost_rows(_wlog_row_ids(versions[i]), _wlog_row_ids(versions[i + 1])):
            losses.setdefault(row, []).append(f"{revs[i][:7]}→{revs[i + 1][:7]}")
    assert losses == WLOG_LOST_ROWS_RECORDED, (
        "this lane's log lost or reordered a tick row in its committed history and nothing "
        f"records which one: {losses} (recorded: {WLOG_LOST_ROWS_RECORDED})"
    )


def test_the_workflows_log_only_has_the_documented_stable_cell_corrections():
    """A cell correction is a named transition, not silent forgiveness."""
    revs = _wlog_history()
    if len(revs) < 2:
        pytest.skip("not a git checkout carrying a history for ops/WORKFLOWS_LOG.md")
    versions = [_wlog_stable_rows(_git("show", f"{sha}:ops/WORKFLOWS_LOG.md") or "") for sha in revs]
    corrections: dict[tuple[str, str], list[str]] = {}
    for i in range(len(revs) - 1):
        for key in versions[i].keys() & versions[i + 1].keys():
            if versions[i][key] != versions[i + 1][key]:
                corrections.setdefault(key, []).append(f"{revs[i][:7]}→{revs[i + 1][:7]}")
    assert corrections == WLOG_CORRECTED_ROWS_RECORDED, (
        "stable evidence in this lane's log changed outside the one recorded correction: "
        f"expected {WLOG_CORRECTED_ROWS_RECORDED}, saw {corrections}"
    )


# --- this lane's log: the arithmetic of its own timing cells --------------------------
#
# `_timing_rows` below reads the build log for F-010 -- an end cell that precedes its start.
# This lane's own log had no such reading, so a row recording time that did not pass was
# unguarded here the way it once was on `ops/BUILD_LOG.md`.
#
# Measured 2026-10-17 (tick W10.2) over all 37 revisions and the working tree, and
# **corrected 2026-10-17 (tick W10.3)**: W10.2 read **28 distinct rows** where the file
# carried **37** -- the log had 9 rows whose start stamp is `HH:MM:SS` and the reader's
# pattern required `HH:MMZ`, so the count was the *reader's*, not the file's. With the
# pattern widened the same walk reads **38 distinct rows of 38**, and **two** of them
# carry an end cell that abbreviates the date away -- the W2.11
# row's `06:20Z` and the W6.1 row's `07:07Z`. Read against the start cell's own date both
# are in the right order, and **zero** rows end before they start; read as literal strings
# they look like two impossible rows, which is why the reader completes the abbreviated form
# instead of the two rows being recorded as offenders. The abbreviated set is recorded
# rather than forgiven: a third one is named here rather than silently absorbed.
_WLOG_ROW = re.compile(r"\|\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?Z)\s*\|")
WLOG_ABBREVIATED_ENDS_RECORDED = {
    ("2026-10-17 06:11Z", "06:20Z"),
    ("2026-10-17 06:43Z", "07:07Z"),
    # The 2026-10-17 decks row (23:06Z -> 23:41Z, commit 53923d3): end stamped as its own
    # minute by design, date-less because the stamp and the commit shared the minute.
    ("2026-10-17 23:06Z", "23:41Z"),
    # W11.12, 9c1b5d0: this specific committed end cell omits its date.
    ("2026-10-23 15:00Z", "15:11Z"),
}


def _wlog_file_rows(text: str) -> list[str]:
    """Every data row the file itself carries: `|`-starting lines, less header and separator.

    This is the population the readers must see. W10.2's two readers matched the same row
    regex, so a start stamp the regex could not match shrank *both* of them together and the
    assertion comparing one to the other stayed green (measured 2026-10-17, tick W10.3:
    `_wlog_row_ids` read 29 rows of the 38 the file carried, because the pattern required
    `HH:MMZ` and nine rows carry `HH:MM:SS`).
    """
    return [line for line in text.splitlines() if line.startswith("|")][2:]


def _wlog_timing_rows(text: str) -> list[tuple[str, str, str, str]]:
    """(start, raw end, completed end, item) for every row carrying both timing cells.

    Split on *unescaped* pipes: this log carries three `\\|` escapes, and the obvious
    `line.split("|")` mis-slices every row holding one, shifting both timing cells.
    """
    rows = []
    for line in text.splitlines():
        m = _WLOG_ROW.match(line)
        if not m:
            continue
        cells = [c.strip() for c in _wlog_cells(line)]
        if len(cells) < 4:
            continue
        start, raw = cells[1], cells[2]
        if not (start.endswith("Z") and raw.endswith("Z")):
            continue
        end = f"{start[:10]} {raw}" if len(raw) == 6 else raw
        rows.append((start, raw, end, cells[3]))
    return rows


def _wlog_timing_offenders(text: str) -> set[tuple[str, str]]:
    """Row identities whose end cell precedes their start cell."""
    return {(s, item) for s, _raw, end, item in _wlog_timing_rows(text) if end < s}


def test_the_workflows_log_never_ends_before_it_starts():
    """A row whose end precedes its start records time that did not pass (F-010).

    Identity and stable evidence were pinned by the W10.1 block above; the arithmetic of
    the timing cells was not. The reading is the file's whole history, not just today's
    text, because once such a row is committed its cells cannot be repaired.
    """
    text = LANE_LOG.read_text()
    rows = _wlog_timing_rows(text)
    file_rows = _wlog_file_rows(text)
    unread = [r[:60] for r in file_rows if not _WLOG_ROW.match(r)]
    assert len(rows) == len(file_rows), (
        "the timing reader walked a fraction of this lane's log: it read "
        f"{len(rows)} rows where the file carries {len(file_rows)} data rows, so its "
        "'no row ends before it starts' would be a reading about the rows it could parse "
        f"-- the rows it could not parse are {unread}"
    )
    assert _wlog_abbreviated_ends(text) == WLOG_ABBREVIATED_ENDS_RECORDED, (
        "the rows of this lane's log that abbreviate the end date changed: expected "
        f"{sorted(WLOG_ABBREVIATED_ENDS_RECORDED)}, saw "
        f"{sorted(_wlog_abbreviated_ends(text))} -- a new one is named here, not absorbed "
        "by the reader"
    )

    offenders = _wlog_timing_offenders(text)
    for sha in _wlog_history():
        offenders |= _wlog_timing_offenders(_git("show", f"{sha}:ops/WORKFLOWS_LOG.md") or "")
    assert offenders == set(), (
        "a row of this lane's log ends before it starts, which records time that did not "
        f"pass: {sorted(offenders)}"
    )


def _wlog_abbreviated_ends(text: str) -> set[tuple[str, str]]:
    """(start, raw end) for rows whose end cell carries a time but no date."""
    return {(s, raw) for s, raw, _end, _item in _wlog_timing_rows(text) if len(raw) == 6}


# --- and no timing cell records a time that had not happened ---------------------------
#
# Both readings above compare a row's end against its own start, so a row whose end is in
# the **future** passes them: `13:00Z -> 13:47Z` is perfectly in order. Measured
# 2026-10-17 (tick W12): `ops/WORKFLOWS_LOG.md`'s W10.3 row claims `13:00Z -> 13:47Z`
# (`~46` min) while the commit that carries it (`4a01c8d`) is stamped **13:12:16Z** — so the
# end it records was 35 minutes ahead of the clock when it was committed, F-010's defect (a
# stamp inferred rather than measured) on this lane's own log, in the row recording the fix
# for a *reader* that could not see rows. The state file's `Last updated` line repeated the
# same unmeasured stamp. The true end was never observed, so the row's cells stand as the
# evidence rather than being repaired with a number nobody measured — the F-010 remedy, and
# the reason this map names the one instance instead of the row being rewritten. A second
# instance is a failure, not an absorption.
#
# The reading is **minute-granular** on purpose: a stamp inside the current minute is not
# refused, because the clock a tick reads and the clock this suite runs on agree to the
# minute often enough that refusing it would redden honest rows. W10.3's 35-minute gap is far
# outside that.
WLOG_FUTURE_TIMING_RECORDED: set[tuple[str, str]] = {
    ("2026-10-17 13:00Z", "2026-10-17 13:47Z"),
}
BUILD_LOG_FUTURE_TIMING_RECORDED: set[tuple[str, str]] = set()

_TIMING_STAMP = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?Z")


def _future_timing_cells(text: str, now: str) -> set[tuple[str, str]]:
    """(row identity, offending stamp) for every timing cell later than `now`, minute-granular.

    Identity is the row's own start cell — which is `—` on the seven `ops/BUILD_LOG.md` rows
    written before F-010's remedy, where the only stamp sits in the *end* cell. Those seven
    are therefore visible to this reading even though `BUILD_LOG_ROW` (which keys a row by its
    start stamp) cannot see them at all: this reader takes whichever of the two cells carries
    a stamp, so a row whose start is unknown is still read for a stamp that had not happened.
    """
    found: set[tuple[str, str]] = set()
    for line in _wlog_file_rows(text):
        cells = [c.strip() for c in _wlog_cells(line)]
        if len(cells) < 4:
            continue
        for cell in (cells[1], cells[2]):
            m = _TIMING_STAMP.search(cell)
            if m and m.group(0)[:16] > now[:16]:
                found.add((cells[1], m.group(0)))
    return found


def _timing_rows_without_a_stamp(text: str) -> list[str]:
    """Data rows whose two timing cells carry no stamp at all — the population this misses."""
    bare = []
    for line in _wlog_file_rows(text):
        cells = [c.strip() for c in _wlog_cells(line)]
        if len(cells) < 4:
            continue
        if not any(_TIMING_STAMP.search(cell) for cell in (cells[1], cells[2])):
            bare.append(line[:70])
    return bare


def _recorded_stamps_present(text: str, recorded) -> set[tuple[str, str]]:
    """The recorded instances that are still rows of the file, as (start cell, stamp) pairs."""
    present = set()
    for line in _wlog_file_rows(text):
        cells = [c.strip() for c in _wlog_cells(line)]
        if len(cells) < 4:
            continue
        for start, stamp in recorded:
            if cells[1] == start and stamp in cells[2]:
                present.add((start, stamp))
    return present


def test_no_timing_cell_records_a_time_that_had_not_happened():
    """A row may not stamp a time later than the clock this suite ran at (F-010, other half).

    The end-before-start reading cannot see this: an end that is 35 minutes ahead of the clock
    is in the right order. The population is asserted before the map, because "no impossible
    stamp" is otherwise a claim about the rows the reader happened to parse — the W10.3 hole
    one log over.

    **The mapping is `seen - recorded`, not `seen == recorded`, and that is W14's fix.** The
    reading compares a stamp against the clock, so it sees an instance only while the clock is
    still behind it: measured 2026-10-17, W12 committed this test at 13:36Z with the one
    instance it records stamping `13:47Z`, and **by 13:48Z the suite was red on HEAD** — the
    instance had become history, `seen` was empty, and an equality against a non-empty map
    turned a recorded exception into a permanent failure. The reading is one-shot by
    construction (it catches an inferred stamp in the tick that writes it, before the commit),
    so the record is pinned the other way: every recorded instance must still be a row of the
    file. **W15 landed the permanent half** as
    `test_no_timing_cell_records_a_time_later_than_the_commit_that_carries_it` below — the
    row's stamp against the commit that *carries* it, which is the reading that does not
    expire — so this clock reading is the pre-commit half of the pair rather than the whole
    guard.
    """
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%MZ")
    for path, recorded in (
        (LANE_LOG, WLOG_FUTURE_TIMING_RECORDED),
        (BUILD_LOG, BUILD_LOG_FUTURE_TIMING_RECORDED),
    ):
        text = path.read_text()
        bare = _timing_rows_without_a_stamp(text)
        assert not bare, (
            f"{path.relative_to(ROOT)} carries data rows with no stamp in either timing "
            f"cell, so this reading is blind to them: {bare}"
        )
        new = sorted(_future_timing_cells(text, now) - recorded)
        assert not new, (
            f"{path.relative_to(ROOT)} records a time that had not happened at {now} -- a "
            "stamp inferred instead of measured (F-010), which is a claim in the record that "
            f"no reading supports: {new}"
        )
        missing = sorted(recorded - _recorded_stamps_present(text, recorded))
        assert not missing, (
            f"{path.relative_to(ROOT)} no longer carries a row recording an instance this "
            "suite holds as a known exception, so the exception cannot be checked and the row "
            f"may have been rewritten: {missing}"
        )


# --- this lane's board and its plan doc are pinned against their own history ----------
#
# W10.1 pinned `ops/WORKFLOWS_LOG.md` and named what was left: the two artifacts a tick
# edits most -- `ops/WORKFLOWS_STATE.md`, the lane's only memory, and the plan doc whose
# State cells a tick moves -- had no reading that could refuse a tick which *replaced* or
# *reordered* a row. The shape tests cannot see it: `scripts/table_shape.py` and
# `scripts/table_render_shape.py` read each file as it now is, so a queue row overwritten by
# its neighbour's text, or a plan row silently losing its State cell, passes every check
# this repo had.
#
# Measured 2026-10-17 (tick W10.2): 62 revisions of the board (14 -> 63 rows, no id ever
# lost or reordered), 30 revisions of the plan doc (9 rows in every one, no row lost, no
# State cell ever empty), and the working tree against HEAD on each -- 63 and 9 rows, none
# lost. Both maps below are therefore empty *on purpose*, and each history test asserts the
# population it walked before it asserts the map: a blinded row reader returning `[]` for
# every revision would report no losses and read green, which is the hole this closes.
LANE_PLAN = ROOT / "docs" / "REMAINING_WORKFLOWS_2026-10-16.md"

# Only a row's own id is stable here. A board row's state and evidence cells are edited
# every tick and a plan row's State cell tracks the work, so those are not the identity.
_BOARD_ROW = re.compile(r"^\|\s*([A-Za-z][A-Za-z0-9.\u00b7\u2013-]*)\s*\|")
_BOARD_HEADER_CELLS = {"id", "Work", "finding", "blocker", "start"}
LANE_STATE_LOST_ROWS_RECORDED: dict[str, list[str]] = {}
LANE_PLAN_LOST_ROWS_RECORDED: dict[str, list[str]] = {}
LANE_PLAN_EMPTY_STATE_RECORDED: dict[str, list[str]] = {}


def _board_row_ids(text: str) -> list[str]:
    """Every row's id cell across the board's three tables -- queue, findings, blockers."""
    ids = []
    for line in text.splitlines():
        if not line.startswith("|"):
            continue
        m = _BOARD_ROW.match(line)
        if not m:
            continue
        rid = m.group(1)
        if rid in _BOARD_HEADER_CELLS:
            continue
        ids.append(rid)
    return ids


def _plan_table_rows(text: str) -> list[tuple[str, str, str]]:
    """(work, required, state) for each row of the plan doc's table, in file order."""
    rows = []
    for line in text.splitlines():
        if not line.startswith("|") or line.startswith("| ---") or line.startswith("| Work"):
            continue
        cells = [c.strip() for c in _wlog_cells(line)[1:-1]]
        if len(cells) >= 3:
            rows.append((cells[0], cells[1], cells[2]))
    return rows


def _plan_works(text: str) -> list[str]:
    return [work for work, _required, _state in _plan_table_rows(text)]


def _plan_empty_states(text: str) -> list[str]:
    """The work cell of every plan row whose third cell -- its State -- carries nothing."""
    return [
        work
        for work, _required, state in _plan_table_rows(text)
        if not state or state in ("—", "-")
    ]


def _revision_rows(path: str, reader) -> list[tuple]:
    """`reader(text)` for every revision git holds of `path`, oldest first."""
    revs = list(reversed((_git("log", "--first-parent", "--format=%H", "--", path) or "").split()))
    return [tuple(reader(_git("show", f"{sha}:{path}") or "")) for sha in revs]


def _loses_across_history(versions: list[tuple]) -> dict[str, list[str]]:
    """Which rows each consecutive pair of revisions lost or reordered."""
    losses: dict[str, list[str]] = {}
    for i in range(len(versions) - 1):
        for row in _lost_rows(list(versions[i]), list(versions[i + 1])):
            losses.setdefault(row, []).append(str(i))
    return losses


def test_the_lane_board_never_loses_or_reorders_a_row_before_it_commits():
    """The pre-commit gate: the working tree carries every board row HEAD committed."""
    committed = _git("show", "HEAD:ops/WORKFLOWS_STATE.md") or ""
    if not committed:
        pytest.skip("not a git checkout carrying ops/WORKFLOWS_STATE.md at HEAD")
    before = _board_row_ids(committed)
    after = _board_row_ids(LANE_STATE.read_text())
    assert before, "the board's row reader read no rows at HEAD, so it cannot see a loss"
    lost = _lost_rows(before, after)
    assert not lost, (
        "the working tree no longer carries every row HEAD committed to this lane's board "
        f"-- the F-013 class, on the lane's own memory: {lost}"
    )


def test_the_lane_board_history_records_no_lost_row():
    """Every revision git holds: a board row survives, in order, or the map names it."""
    versions = _revision_rows("ops/WORKFLOWS_STATE.md", _board_row_ids)
    if len(versions) < 2:
        pytest.skip("not a git checkout carrying a history for ops/WORKFLOWS_STATE.md")
    counts = [len(v) for v in versions]
    assert all(c > 0 for c in counts), (
        f"a revision of this lane's board read as carrying no rows ({counts}), so the row "
        "reader is blind and 'no losses' would mean nothing"
    )
    assert counts[-1] > counts[0], (
        f"the board did not grow across its own history ({counts[0]} -> {counts[-1]} rows), "
        "so nothing was really walked"
    )
    losses = _loses_across_history(versions)
    assert losses == LANE_STATE_LOST_ROWS_RECORDED, (
        "this lane's board lost or reordered a row in its committed history and nothing "
        f"records which one: {losses} (recorded: {LANE_STATE_LOST_ROWS_RECORDED})"
    )


def test_the_plan_doc_never_loses_a_row_or_its_state_cell_before_it_commits():
    """The pre-commit gate on the plan doc: rows, and their State cells, survive."""
    committed = _git("show", "HEAD:docs/REMAINING_WORKFLOWS_2026-10-16.md") or ""
    if not committed:
        pytest.skip("not a git checkout carrying docs/REMAINING_WORKFLOWS_2026-10-16.md")
    before = _plan_works(committed)
    assert before, "the plan reader read no rows at HEAD, so it cannot see a loss"
    lost = _lost_rows(before, _plan_works(LANE_PLAN.read_text()))
    assert not lost, (
        f"a plan row HEAD committed is gone from docs/REMAINING_WORKFLOWS_2026-10-16.md: {lost}"
    )
    empty = _plan_empty_states(LANE_PLAN.read_text())
    assert not empty, (
        "a plan row's State cell carries nothing, so a reader cannot tell whether the row "
        f"was moved or left behind: {empty}"
    )


def test_the_plan_doc_history_records_no_lost_row_or_empty_state():
    """Every revision git holds: the plan's rows survive and none loses its State cell."""
    works = _revision_rows("docs/REMAINING_WORKFLOWS_2026-10-16.md", _plan_works)
    states = _revision_rows(
        "docs/REMAINING_WORKFLOWS_2026-10-16.md", _plan_empty_states
    )
    if len(works) < 2:
        pytest.skip("not a git checkout carrying a history for the plan doc")
    counts = [len(v) for v in works]
    assert all(c > 0 for c in counts), (
        f"a revision of the plan doc read as carrying no rows ({counts}), so the row reader "
        "is blind and 'no losses' would mean nothing"
    )
    assert len(set(counts)) == 1, (
        f"the plan doc's row count changed across its own history ({sorted(set(counts))}), "
        "so the walk was not over one stable population"
    )
    losses = _loses_across_history(works)
    assert losses == LANE_PLAN_LOST_ROWS_RECORDED, (
        "the plan doc lost or reordered a row in its committed history and nothing records "
        f"which one: {losses} (recorded: {LANE_PLAN_LOST_ROWS_RECORDED})"
    )
    emptied = {(work, str(i)) for i, v in enumerate(states) for work in v}
    assert emptied == set(), (
        "a plan row's State cell carried nothing in some committed revision, so the row "
        f"could be read as moved when it was only stripped: {sorted(emptied)}"
    )


def _timing_rows(text: str) -> list[tuple[str, str, str]]:
    """(start, end, queue) for every row that carries both timing cells."""
    rows = []
    for line in text.splitlines():
        if not line.startswith("| 20"):
            continue
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line.strip("|"))]
        if len(cells) < 3:
            continue
        start, end, queue = cells[0], cells[1], cells[2]
        if start.endswith("Z") and end.endswith("Z"):
            rows.append((start, end, queue))
    return rows


def _timing_offenders(text: str) -> set[tuple[str, str]]:
    """Row identities whose end cell precedes their start cell."""
    return {(start, queue) for start, end, queue in _timing_rows(text) if end < start}


def test_no_row_ends_before_it_starts():
    """A row whose end precedes its start records time that did not pass (F-010).

    Row identity and stable-cell edits were both pinned; the arithmetic of the cells was not.
    Five rows went in that way -- one from the Q19 benchmark work, two from the project's own
    review rounds, and two written in a single session by an operator who typed plausible
    start times rather than measuring them, minutes after recording this very defect. The
    documented instances are named so a sixth fails here instead of being noticed by a reader.
    """
    # The working tree first: a tick must see its own impossible row *before* committing it,
    # because once committed the cells cannot be repaired — their true values were never
    # observed — and the suite would stay red forever. The history walk then keeps a committed
    # one from being quietly dropped later.
    offenders = _timing_offenders(Path("ops/BUILD_LOG.md").read_text())
    shas = _git("log", "--first-parent", "--format=%H", "--", "ops/BUILD_LOG.md") or ""
    if len(shas.split()) >= 2:
        for sha in reversed(shas.split()):
            offenders |= _timing_offenders(_git("show", f"{sha}:ops/BUILD_LOG.md") or "")

    assert offenders == IMPOSSIBLE_TIMING_RECORDED, (
        "rows whose end precedes their start changed: expected the "
        f"{len(IMPOSSIBLE_TIMING_RECORDED)} documented instances, saw {len(offenders)} "
        f"-- new {sorted(offenders - IMPOSSIBLE_TIMING_RECORDED)}, "
        f"gone {sorted(IMPOSSIBLE_TIMING_RECORDED - offenders)}"
    )


# --- a timing cell may not stamp a time later than the commit that carries it -----------
#
# The clock reading above is one-shot by construction: it catches an inferred stamp in the
# tick that writes it and is blind to the same stamp once the clock has passed it (W14 fixed
# its expiry; the instance it records stays in the file's history). The **permanent** half is
# the row's stamp against the commit that *carries* it, because a row is written before its
# commit: a stamp later than that commit's own time is a time that had not happened when the
# row was written, read out of the log's own `%cI` rather than from the clock this suite runs
# on. This is the reading queue row W15 asked for.
#
# Measured 2026-10-17 (tick W15), over both logs' whole history -- 42 revisions of
# `ops/WORKFLOWS_LOG.md` (42 values keyed) and 58 of `ops/BUILD_LOG.md` (40 values keyed) --
# **seven** values in those histories are later than the commit that first carried them:
#
#   lane log   2026-10-17 13:00Z -> 13:47Z   carried by `4a01c8d` at 13:12:16Z  (W12's row)
#   build log  2026-09-17 16:24Z -> 16:33Z   carried by `49a2dd8` at 16:28:50Z
#   build log  2026-09-17 17:08Z -> 17:13Z   carried by `170d380` at 17:12:58Z
#   build log  2026-09-17 17:08Z -> 17:50Z   carried by `4cae6f1` at 17:26:45Z
#   build log  2026-09-17 18:06Z -> 18:15Z   carried by `87c8a50` at 18:14:17Z
#   build log  2026-09-18 10:58Z -> 11:05Z   carried by `1b244e7` at 11:03:35Z
#   build log  2026-09-18 12:53Z -> 13:38Z   carried by `c69c5a7` at 12:58:30Z
#
# The lane log's instance is W12's own -- the clock reading catches it too, but only until
# 13:47Z, while this one sees it permanently. The build log's six are F-010's defect on the
# older log, and two of them are values a reader of the current file cannot see at all: the
# `17:50Z` was an intermediate value the F-004 row carried between `4cae6f1` and `f313492`, and
# the `18:06Z` row's `18:15Z` is the very stamp F-013's remedy declined to restore -- that row
# was deleted by an overwriting tick and came back with `--` in the end cell, and this reading
# recovers the unaudited value from the history that still holds it. The row counts agreeing
# with F-010 and F-013 on those two is what makes the reading credible rather than novel.
#
# Keying by **value** rather than by the row is what makes the two intermediate ones visible:
# an end cell corrected later must be judged against the commit that carried *that* value, so
# the F-004 row's replacement `17:26Z`, in the file from `f313492` at 23:00:12Z, is honest
# while the `17:50Z` it replaced is not, and neither inherits the other's verdict. The true end
# was never observed in any of the seven, so the values stand as the evidence rather than being
# repaired with a number nobody measured (F-010's remedy, and the reason each is **named**). An
# **eighth instance is a failure, not an absorption.**
#
# What this leaves ungated, stated rather than hidden: a stamp inside the same minute as the
# commit that carries it (the reading is minute-granular, so a few-seconds overshoot passes),
# and a commit whose committer date was rewritten by plumbing rather than read from the clock
# -- this reading takes `%cI` at its word.
WLOG_FUTURE_VS_CARRY_COMMIT_RECORDED: set[tuple[str, str]] = {
    ("2026-10-17 13:00Z", "2026-10-17 13:47Z"),
    # bf6b5b6 recorded an end in the future; b69f026 corrected it. Preserve the
    # historical invalid value as an audited defect, not as a true measured time.
    ("2026-10-23 13:17Z", "2026-10-23 14:18Z"),
    # b8bc6ef wrote an end taken from the coming minute (the tick's own clock read 10:37:10Z;
    # the commit is stamped 10:37:48Z) and W11.16 named it rather than repairing it.
    ("2026-10-24 10:30Z", "2026-10-24 10:38Z"),
    # W9.7 recorded 14:14Z before its carrying commit. Retain this exact historical
    # defect explicitly; no observation exists from which to invent a replacement end.
    ("2026-10-24 14:01Z", "2026-10-24 14:14Z"),
}
BUILD_LOG_FUTURE_VS_CARRY_COMMIT_RECORDED: set[tuple[str, str]] = {
    ("2026-09-17 16:24Z", "2026-09-17 16:33Z"),
    ("2026-09-17 17:08Z", "2026-09-17 17:13Z"),
    ("2026-09-17 17:08Z", "2026-09-17 17:50Z"),
    ("2026-09-17 18:06Z", "2026-09-17 18:15Z"),
    ("2026-09-18 10:58Z", "2026-09-18 11:05Z"),
    ("2026-09-18 12:53Z", "2026-09-18 13:38Z"),
}


def _git_in(root: Path, *args: str) -> str | None:
    """A git invocation in any repo — the hand-built control needs one outside ROOT."""
    try:
        # A cross-platform release embeds this project under engine/. Its enclosing app's
        # history is not the calibrated authoring history of ops/ and cannot prove these
        # append-only audit properties. Keep the existing no-history skips in that layout;
        # source, contract and runtime tests still run, and the authoring checkout runs these.
        if root.resolve() == ROOT.resolve():
            top = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel"],
                                 capture_output=True, text=True)
            if top.returncode or Path(top.stdout.strip()).resolve() != root.resolve():
                return None
        out = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    except FileNotFoundError:  # pragma: no cover — no git on PATH
        return None
    return out.stdout if out.returncode == 0 else None


def _commit_minutes(root: Path, relpath: str) -> dict[str, str]:
    """revision -> its committer time as `YYYY-MM-DD HH:MM` UTC, minute-granular."""
    listing = _git_in(root, "log", "--first-parent", "--format=%H %cI", "--", relpath) or ""
    minutes: dict[str, str] = {}
    for line in listing.splitlines():
        sha, _, stamp = line.partition(" ")
        if not stamp:
            continue
        iso = stamp.strip().replace("Z", "+00:00")
        minutes[sha] = (
            datetime.fromisoformat(iso).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M")
        )
    return minutes


def _lane_log_timing_values(text: str) -> list[tuple[str, str]]:
    """(start cell, completed end) for every lane-log row carrying both timing cells.

    The pair is the key rather than the row's `(start, item)` identity because a recorded
    exception reads best as *this row's start, this value it carried*; the test asserts the
    pair identifies one row of each file before the walk relies on it.
    """
    return [(start, end) for start, _raw, end, _item in _wlog_timing_rows(text)]


def _build_log_timing_values(text: str) -> list[tuple[str, str]]:
    """(start cell, end) for the build log's rows, in the lane log's own key shape."""
    return [(start, end) for start, end, _queue in _timing_rows(text)]


def _carry_commits(root: Path, relpath: str, reader) -> dict[tuple[str, str], str]:
    """(row start, end value) -> committer minute of the first revision carrying that value.

    Keyed by the value rather than by the row: an end cell corrected later must be judged
    against the commit that carried *that* value, not against the row's latest text. Every
    revision that carries the path must read back, or the walk would skip input silently —
    the W15 gate round's finding, fixed in place and falsified by its own reproduction.
    """
    minutes = _commit_minutes(root, relpath)
    revs = list(reversed((_git_in(root, "log", "--first-parent", "--format=%H", "--", relpath) or "").split()))
    carried: dict[tuple[str, str], str] = {}
    for sha in revs:
        text = _git_in(root, "show", f"{sha}:{relpath}")
        if text is None:
            # A revision whose path is genuinely absent (a deletion) is skipped knowingly; one
            # that carries it and did not read back is a hole, because a value carried only
            # there would go unchecked. All 100 revisions of the two logs read back on
            # 2026-10-17 (42 + 58, no absent path, no empty blob).
            assert _git_in(root, "cat-file", "-e", f"{sha}:{relpath}") is None, (
                f"{relpath} did not read back at {sha[:7]} although that revision carries it, "
                "so this walk would skip a revision and a value carried only there would go "
                "unchecked"
            )
            continue
        for key in reader(text):
            if key not in carried:
                carried[key] = minutes.get(sha, "")
    return carried


def _rows_with_both_cells_stamped(text: str) -> list[str]:
    """Data rows whose two leading cells each carry a stamp — read without the row pattern."""
    out = []
    for line in _wlog_file_rows(text):
        cells = [c.strip() for c in _wlog_cells(line)][1:]  # drop the leading pipe's empty cell
        if len(cells) >= 3 and _TIMING_STAMP.search(cells[0]) and _TIMING_STAMP.search(cells[1]):
            out.append(line)
    return out


def test_no_timing_cell_records_a_time_later_than_the_commit_that_carries_it():
    """F-010's permanent half, both logs: no row may stamp a time its own commit predates.

    The population is asserted before the map, per file, against a reading that does not use
    the row pattern: the lane log reads every data row it carries, and the build log reads
    every row whose two leading cells each carry a stamp (19 of its 55 do not, and the reader
    skips those too). A walk that keyed nothing, or a `%cI` that did not resolve, would
    otherwise report "no offender" about rows it never read -- the W10.3 hole one artifact
    over.
    """
    checked = []
    for path, recorded, reader, population_of in (
        (LANE_LOG, WLOG_FUTURE_VS_CARRY_COMMIT_RECORDED, _lane_log_timing_values, _wlog_file_rows),
        (
            BUILD_LOG,
            BUILD_LOG_FUTURE_VS_CARRY_COMMIT_RECORDED,
            _build_log_timing_values,
            _rows_with_both_cells_stamped,
        ),
    ):
        relpath = str(path.relative_to(ROOT))
        text = path.read_text()
        rows = reader(text)
        population = len(population_of(text))
        assert len(rows) == population, (
            f"the timing reader read {len(rows)} rows of {relpath} where the file carries "
            f"{population} rows this reading is about — a row the reader cannot parse is a row "
            "this reading is blind to (the W10.3 hole)"
        )
        collisions = sorted({key for key in rows if rows.count(key) > 1})
        assert not collisions, (
            f"{relpath} carries two timing rows sharing one (start, end) pair, so this "
            f"reading's key would stand for both rows: {collisions}"
        )
        revs = (_git_in(ROOT, "log", "--first-parent", "--format=%H", "--", relpath) or "").split()
        if len(revs) < 2:
            pytest.skip(f"not a git checkout carrying a history for {relpath}")
        minutes = _commit_minutes(ROOT, relpath)
        unreadable = [sha for sha in revs if not minutes.get(sha)]
        assert not unreadable, (
            f"a revision of {relpath} has no readable committer time, so this reading would "
            f"compare stamps against nothing: {unreadable}"
        )
        committed_rows = reader(_git_in(ROOT, "show", f"{revs[0]}:{relpath}") or "")
        committed_starts = {start for start, _end in committed_rows}
        carried = _carry_commits(ROOT, relpath, reader)
        assert carried, f"the carry walk keyed no value of {relpath} at all"
        offenders = {key for key, cm in carried.items() if key[1][:16] > cm}
        assert offenders == recorded, (
            f"a timing cell of {relpath} stamps a time later than the commit that carries it — "
            "a stamp inferred instead of measured (F-010), which is a claim in the record that "
            f"no reading supports: new {sorted(offenders - recorded)}, "
            f"gone {sorted(recorded - offenders)}"
        )
        checked.append(
            (
                relpath,
                len(carried),
                population,
                len([r for r in rows if r[0] not in committed_starts]),
            )
        )

    assert len(checked) == 2, checked
    for relpath, keyed, population, uncommitted in checked:
        # The walk keys values out of the history, so a row only the working tree carries yet —
        # this tick's own log row, written before its commit — is legitimately unkeyed; that
        # boundary is subtracted rather than counted against the whole working tree.
        #
        # What this floor's own force is, stated rather than over-claimed: it catches a walk
        # that keyed materially fewer values **while still reproducing the recorded offender
        # set**. A walk truncated outright is caught first by the offenders assertion above
        # (measured 2026-10-17: keying 5 values reads red on `gone [...13:47Z]`, not here), and
        # an end cell edited in the working tree is caught by the stable-cell walk
        # (`test_the_workflows_log_never_replaces_a_committed_rows_evidence_cells`; measured:
        # the W12 row's `13:37Z` -> `13:39Z` reddens it), not by this floor.
        assert keyed >= population - uncommitted, (
            f"the carry walk keyed {keyed} values for {relpath}, fewer than the {population} rows "
            f"the file carries less the {uncommitted} that no revision carries yet, so its offender "
            "set is a reading about a fraction of the file"
        )


# --- the findings board: one well-formed heading per id, and the table agrees ------


_HEADING = re.compile(r"^### (F-\S*)", re.M)
_TABLE_ROW = re.compile(r"^\| (F-\d+) \| (?:high|medium|low) \| [^|]+ \| .*\|$", re.M)


def _finding_headings(text: str) -> list[str]:
    """Every `### F…` heading's id cell, in file order — malformed ones included."""
    return [match.group(1) for match in _HEADING.finditer(text)]


def _finding_rows(text: str) -> list[str]:
    """The id cell of every summary-table row, in file order."""
    return [match.group(1) for match in _TABLE_ROW.finditer(text)]


def test_the_findings_board_has_one_well_formed_heading_per_id():
    """`ops/AUDIT_FINDINGS.md` is read first by every tick, and its ids must resolve.

    A finding's id is the key the whole board is written against: the summary table, this
    board's status rules ("ids are never renumbered, never reused"), and every citation in
    `ops/BUILD_STATE.md` and `ops/BUILD_LOG.md` point at one. Two ways it has broken, both
    silent until a reader tripped over them:

    * **A heading that is not an id.** `fd6e0c4` inserted an id note into the *middle of a
      line* of F-026's own detail, splitting `…the file held **36** `### F-` headings against
      **24** unique ids` in two. The tail became a real markdown heading whose id cell reads
      `F-` — a 27th `### F-` heading against 26 ids — and, because the sentence now began
      mid-phrase, a reader (or any script splitting the file on headings) saw a finding that
      does not exist. The commit's own message claimed "26 detail headings" was verified;
      the claim was never measured.
    * **A row and its heading drifting apart.** F-026's root cause was a table row losing its
      one-liner to its neighbour's row, so the table described an id the detail did not.

    Deliberately not asserted: the order of the headings. Findings are filed in the source
    paragraph that produced them, not by id, and `F-025`/`F-026` were both appended out of
    order by design. Counts are not asserted either — the board grows; it is the *shape* of
    every heading and the agreement between headings and table that has to hold.
    """
    text = AUDIT_FINDINGS.read_text()

    headings = _finding_headings(text)
    malformed = [id_ for id_ in headings if not re.fullmatch(r"F-\d+", id_)]
    assert not malformed, (
        "a `### F…` heading in ops/AUDIT_FINDINGS.md does not carry an id — a split line or a "
        f"stray `###` reads as one: {malformed!r} (all headings: {headings})"
    )

    duplicates = sorted({id_ for id_ in headings if headings.count(id_) > 1})
    assert not duplicates, (
        f"an id carries more than one detail heading in ops/AUDIT_FINDINGS.md: {duplicates}"
    )

    rows = _finding_rows(text)
    assert sorted(headings) == sorted(rows), (
        "the findings board's detail headings and its summary table describe different ids, so "
        "a status lives where nothing reads it or a finding has no status at all: headings-only "
        f"{sorted(set(headings) - set(rows))}, table-only {sorted(set(rows) - set(headings))}"
    )


# --- the claims F-028 and F-029 measured: a qualified M3 promise, a live fixture count ---


LOOP = ROOT / "src" / "demo_agent" / "loop.py"


def test_every_place_that_promises_one_judgment_per_result_qualifies_it():
    """M3's promise is true only until the recovery budget is spent (F-028).

    `loop.py` returns *before any plane call* once `sum(r.action != "accept") >=
    max_recoveries`, so a fourth tool result on a `max_recoveries=3` run is never judged --
    and never paid for: measured `tool_results=4 -> recoveries=3, budget_spent=True` (and
    `2 -> 2, spent=False` below the cap, so it is the cap and not the path). The behaviour is
    deliberate, tested and already documented in the README's limitations, and the record
    carries the flag -- what drifted is the *unqualified* definition-of-done row, the plan's
    M3 paragraph and the module docstring, which a reader meets first. So each place the
    claim is made has to carry the qualification, and the old unqualified sentence has to be
    gone rather than sitting beside it.
    """
    qualification = "until the recovery budget is spent"
    documents = {
        "README.md": README.read_text(),
        "docs/PLAN.md": PLAN.read_text(),
        "src/demo_agent/loop.py": LOOP.read_text(),
    }
    for name, text in documents.items():
        assert qualification in text, (
            f"{name} promises one `post_tool()` judgment per tool result without saying the "
            "promise ends at the recovery cap (F-028)"
        )

    for name, fragment in (
        ("README.md", "every tool result gets one `post_tool()` judgment and"),
        ("docs/PLAN.md", "is judged once by `post_tool()`, and loop code"),
        ("docs/PLAN.md", "followed by one `post_tool()` judgment, and **loop code"),
        ("src/demo_agent/loop.py", "judgment, and *loop code* — never the model — carries out"),
    ):
        assert fragment not in documents[name], (
            f"{name} still states the unqualified claim {fragment!r} (F-028); the qualifier "
            "must replace it, not sit next to it"
        )


def test_the_plan_states_the_fixture_count_the_directory_holds():
    """`docs/PLAN.md`'s file table said `fixtures/ # [x] 55 recorded requests+responses` (F-029).

    The number was true when written -- 50 triage entries at `4cae6f1` plus `spike.json`'s 5
    is exactly 55 -- and the Q15/Q7 re-recording grew the directory without moving the line.
    Every other line in that table describes the present, so this one now states what the
    directory can produce, counted the way the transport counts it: keyed on the request
    fingerprint, one entry per recorded request+response pair.
    """
    counts = {
        path.name: len(decision_plane.read_fixture(path))
        for path in sorted((ROOT / "tests" / "fixtures").glob("*.json"))
    }
    total = sum(counts.values())
    line = next(
        (ln for ln in PLAN.read_text().splitlines() if ln.strip().startswith("fixtures/")), None
    )
    assert line is not None, "the plan's file table no longer lists tests/fixtures/"
    assert f"{total} recorded request" in line, (
        f"the plan's fixture count is stale: the directory holds {total} unique pairs "
        f"({counts}), but the line reads {line!r}"
    )


# --- W2.7 · the lane's own two artifacts have a shape gate -------------------------


def _lane_script(name: str):
    """Import `scripts/<name>.py` by path — one implementation, shared with a human.

    The two checkers live in `scripts/` because that is where someone running a check by hand
    looks for them; loading them by path keeps the suite from depending on `scripts/` being an
    importable package, and keeps the test from carrying a second copy that can drift.
    """
    path = ROOT / "scripts" / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"_lane_{name}", path)
    assert spec is not None and spec.loader is not None, f"{path} is not importable as a module"
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_no_lane_artifact_row_has_a_different_cell_count_from_its_header():
    """A literal `|` inside a cell is a column separator, and it splits the row (W2.5).

    Measured on this board on 2026-10-17: writing `[renderer:error|warning]` into a log row made
    it **8 cells where the header has 7**, and into a queue row **5 where it has 4**. The check
    splits on *unescaped* pipes only, because the obvious `line.count('|') - 1` counts an escaped
    `\\|` too and so returns the same wrong number before and after a repair.

    **W17** extended it to `ops/BUILD_LOG.md`, the timing record that predates this lane: three of
    its **55** data rows carried unescaped pipes inside their summary cell and split into **12**,
    **9** and **10** cells where the header has **7** (the `F-025, Q27` row, the `Q29/Q31/Q32` row
    and the `task 4` row). The remedy was to *escape* the content pipes (`\\|` renders as `|`, so
    the visible text is unchanged); with the escapes in place the three positional readers of that
    log were widened to split on unescaped pipes too, and
    `test_the_build_log_reader_splits_on_unescaped_pipes_before_an_identity_cell` guards that.

    The population is asserted, not assumed: a checker that walks only while lines start with `|`
    stops at the first blank line and once read 9 of the log's 20 rows green, which is why
    `rows_checked` is in the failure message and `pipe_rows_outside_any_table` is required to be 0.
    """
    table_shape = _lane_script("table_shape")
    for path in (LANE_STATE, LANE_LOG, BUILD_LOG):
        report = table_shape.inspect(path.read_text())
        population = (
            f"{path.name}: tables={report['tables']} rows_checked={report['rows_checked']} "
            f"pipe_rows_outside_any_table={report['pipe_rows_outside_any_table']}"
        )
        assert report["tables"] >= 1, f"no table was found in {path.name} at all — {population}"
        assert report["rows_checked"] > 0, f"the shape check examined no row — {population}"
        assert report["pipe_rows_outside_any_table"] == 0, (
            "a `|`-starting line in this artifact belongs to no table the checker detected, so the"
            f" rows around it were never examined: {population}"
        )
        assert not report["mismatches"], (
            "a row of this artifact has a different cell count from its header — a literal pipe in"
            f" a cell splits it, and everything after it lands in the wrong column: "
            f"{report['mismatches']} ({population})"
        )


def test_the_build_log_reader_splits_on_unescaped_pipes_before_an_identity_cell():
    """A `\\|` inside an *early* cell must not shift the identity or the stable cells (W17).

    Escaping `ops/BUILD_LOG.md`'s three split rows put `\\|` into that file, and both positional
    readers of it — `_build_log_row_key` (identity: start + queue) and `_stable_rows` (end,
    commit, tests, minutes) — split on the bare pipe, which splits at an escaped one too. On the
    three repaired rows the escapes sit in the *last* (summary) cell, so the indices read are
    unaffected; but a future row whose escape falls *before* the queue cell would shift every cell
    after it and read as a *different* row — the class `_wlog_cells` already names for
    `ops/WORKFLOWS_LOG.md`. This synthetic row puts an escape in the queue cell and asserts both
    readers still see what they claim: mutate either back to `line.split("|")` and this goes red.
    """
    row = (
        "| 2026-01-01 00:00Z | 2026-01-01 00:01Z | Q1 \\| Q2 | abc1234 | 1 passed | 1 "
        "| a *b* \\| *c* |"
    )
    key = ("2026-01-01 00:00Z", "Q1 \\| Q2")
    assert _build_log_row_key(row) == key, (
        "the identity reader split at an escaped pipe inside the queue cell and read a different "
        f"row: {_build_log_row_key(row)!r}"
    )
    stable = _stable_rows(row + "\n")
    assert stable.get(key) == ("2026-01-01 00:01Z", "abc1234", "1 passed", "1"), (
        "the stable-cell reader split at an escaped pipe and read the wrong evidence cells: "
        f"{stable!r}"
    )


def test_no_blank_line_splits_a_lane_artifact_table():
    """A blank line ends a GFM table, so rows below it render as a pipe-laden paragraph (W2.6).

    Measured 2026-10-17: nine blank lines sat strictly between two rows of `ops/WORKFLOWS_LOG.md`,
    which made a 20-row table render as one table of 9 rows plus a paragraph — while the cell-count
    check read `0 mismatches` on the fragmented text *and* on the repaired text, because reading
    through blanks is exactly what makes it blind to them. Two readings, two defects; this is the
    second, and it is the only one that can see a fragmented table.
    """
    render_shape = _lane_script("table_render_shape")
    for path in (LANE_STATE, LANE_LOG):
        report = render_shape.inspect(path.read_text())
        population = (
            f"{path.name}: pipe_rows={report['pipe_rows']} gfm_tables={report['gfm_tables']} "
            f"rows_per_table={report['rows_per_table']}"
        )
        assert report["gfm_tables"] >= 1, f"no table renders in {path.name} — {population}"
        assert report["blank_between_rows"] == 0, (
            "a blank line sits strictly between two table rows, so a renderer ends the table there"
            f" and the rows below it stop being rows: {population}"
        )


def test_the_lane_artifact_checkers_fail_on_the_defects_they_watch_for():
    """The negative control: each reading must fire on a defective table and stay quiet on a good one.

    A checker that cannot fail is the hole this queue row exists to close, so the control is
    asserted here rather than trusted. Four synthetic tables, each chosen for a trap this lane has
    already fallen into: a well-formed table whose cell *contains* an escaped pipe (a naive
    `count('|')` reads 3 cells there), the same table with the pipe unescaped (a split row), a
    table with a blank line between two of its rows (a fragmentation), and the same table without
    the blank line.
    """
    table_shape = _lane_script("table_shape")
    render_shape = _lane_script("table_render_shape")

    header = "| id | item |\n| --- | --- |\n"
    well_formed = header + "| F1 | a cell with an escaped pipe \\| inside it |\n"
    split_row = header + "| F1 | first | second |\n"
    unfragmented = header + "| F1 | first |\n| F2 | second |\n"
    fragmented = header + "| F1 | first |\n\n| F2 | second |\n"

    good = table_shape.inspect(well_formed)
    assert good["mismatches"] == [] and good["rows_checked"] == 1, (
        "the cell check fired on a well-formed table whose cell carries an *escaped* pipe — it is"
        f" splitting on every pipe, not just the unescaped ones: {good}"
    )

    bad = table_shape.inspect(split_row)
    assert len(bad["mismatches"]) == 1, (
        f"the cell check did not see a row with one cell too many: {bad}"
    )
    assert bad["mismatches"][0]["cells"] == 3 and bad["mismatches"][0]["header"] == 2, bad

    quiet = render_shape.inspect(unfragmented)
    assert quiet["blank_between_rows"] == 0 and quiet["rows_per_table"] == [2], (
        f"the rendering check invented a fragmentation in a contiguous table: {quiet}"
    )

    broken = render_shape.inspect(fragmented)
    assert broken["blank_between_rows"] == 1, (
        f"the rendering check did not see the blank line between two rows: {broken}"
    )
    # The second row is *not* a second table: a GFM table needs a header, and a `|` line under a
    # blank one renders as a paragraph. So the reading is one table that lost a row — which is why
    # `rows_per_table` (the population a reader actually sees) is asserted, not just the blank count.
    assert broken["gfm_tables"] == 1 and broken["rows_per_table"] == [1], broken
