"""Point the plane at a real vault — read-only, and never a source of recorded fixtures.

    PYTHONPATH=src python bench/real_vault.py --vault ~/Documents/Editorial\\ Work
    PYTHONPATH=src python bench/real_vault.py --vault ~/Documents/Editorial\\ Work --serve 20

The synthetic corpus in `tests/fixtures/vault.json` was written by hand, and a corpus you
wrote is a corpus shaped like your own assumptions. This drives the same batteries from a
vault somebody actually keeps, which is what answers "does this work on a folder like
mine" rather than "does this work on the eight notes I invented".

**Read-only, and loudly so.** The vault is opened `"r"` only; nothing here writes, renames,
creates or deletes anything under `--vault`, and `--serve` uses `FakeTransport` by default
so a run costs nothing and sends nothing anywhere. `--live` exists and is deliberately not
the default.

**It does not record a fixture, and that is a decision rather than an omission.** A
recorded row carries the *request*, which carries the state, which carries the note's own
text. Recording this vault would commit somebody's private notes into the repository. The
one place a note's text leaves this machine is a live call to the provider, which is what
`--live` is for and why it is opt-in and off.

What it measures, all of it from the files themselves: how many notes there are, how big
they get, and — the number that matters for the batteries — how many real notes fit the
64k budget *with their whole body* against how many fit once the projection sends a section
rather than the file.
"""

from __future__ import annotations

import argparse
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from decision_plane import VAULT_TURN, DecisionState, plane_with, project_vault_turn  # noqa: E402
from decision_plane.client import DecisionPlaneClient  # noqa: E402
from decision_plane.specs import vault_turn as vt  # noqa: E402
from decision_plane.transport import FakeTransport  # noqa: E402

SERVE = ROOT / "serve.py"

#: The tool roster a vault host would offer. Small on purpose: a Choice over a large roster
#: spreads its probability, and the point here is the state, not the roster.
ROSTER = {
    "read_note": "Show the contents of one named note.",
    "search_vault": "Find notes whose text matches a query.",
    "list_vault": "List the notes in a folder.",
    "write_note": "Propose a change to a note, staged for the owner to accept.",
    "link_notes": "Add or repair a wikilink between two notes.",
}

#: How much of a note the projection sends. Not the file — see the module docstring.
SECTION_CHARS = 400


def frontmatter(text: str) -> tuple[dict[str, str], str]:
    """A minimal `---` block reader. Not a YAML parser: this script reads, never rewrites."""
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    fields: dict[str, str] = {}
    for line in text[3:end].splitlines():
        key, sep, value = line.partition(":")
        if sep and key.strip() and not key.startswith(" "):
            fields[key.strip()] = value.strip()
    return fields, text[end + 4 :]


def title_of(path: Path, fields: dict[str, str], body: str) -> str:
    if fields.get("title"):
        return fields["title"]
    for line in body.splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return path.stem


def scan(vault: Path, *, max_bytes: int = 400_000):
    """Every markdown note, read only. Yields `(path, fields, body)`."""
    for path in sorted(vault.rglob("*.md")):
        if ".obsidian" in path.parts or path.name.startswith("."):
            continue
        try:
            if path.stat().st_size > max_bytes:
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        fields, body = frontmatter(text)
        yield path, fields, body


def measure(vault: Path) -> dict:
    """The vault's own shape, and what the budget guard says about it."""
    rows = list(scan(vault))
    if not rows:
        raise SystemExit(f"no markdown notes under {vault}")
    sizes = sorted(len(b) for _p, _f, b in rows)
    body_state = DecisionState()
    whole_fit = whole_over = 0
    projected_over = 0
    project = []
    for path, fields, body in rows:
        rel = str(path.relative_to(vault))
        section = body.strip()[:SECTION_CHARS]
        project.append((rel, title_of(path, fields, body), fields.get("tags", ""), section))
        # 1: the whole note as one state field, which is what a naive host would send.
        probe = DecisionState().set("note", body)
        report = probe.inspect(vt.build(ROSTER))
        if report.fits:
            whole_fit += 1
        else:
            whole_over += 1
        # 2: the projection this repo ships — a path, a title, a section.
        projected = project_vault_turn(
            user_message="What does this note say?",
            roster=ROSTER,
            active_note={"path": rel, "title": project[-1][1], "tags": fields.get("tags", ""),
                         "section": section},
        )
        if not projected.inspect(vt.build(ROSTER)).fits:
            projected_over += 1
    return {
        "notes": len(rows),
        "chars_median": statistics.median(sizes),
        "chars_p90": sizes[int(len(sizes) * 0.9)],
        "chars_max": sizes[-1],
        "whole_note_fits": whole_fit,
        "whole_note_over_budget": whole_over,
        "projection_over_budget": projected_over,
        "projected": project,
    }


def serve_probe(vault: Path, rows: list[tuple], sample: int, *, live: bool) -> int:
    """Drive the real notes through `serve.py` over stdio — the contract, on this vault."""
    args = ["--transport", "live"] if live else ["--transport", "fake", "--seed", "real-vault"]
    step = max(len(rows) // sample, 1)
    chosen = rows[::step][:sample]
    print(f"\ndriving {len(chosen)} real notes through {SERVE.name} over stdio "
          f"({'LIVE — this sends the section to the provider' if live else 'fake transport — nothing leaves this machine'})")
    ok = refused = 0
    with DecisionPlaneClient(*args) as client:
        for rel, title, tags, section in chosen:
            state = project_vault_turn(
                user_message=f"What does {title!r} say?",
                roster=ROSTER,
                active_note={"path": rel, "title": title, "tags": tags, "section": section},
            )
            try:
                answer = client.ask(VAULT_TURN, state.as_payload())
            except Exception as exc:  # a refusal is a fact about the run
                refused += 1
                print(f"  REFUSED {rel}: {type(exc).__name__}: {exc}")
                continue
            ok += 1
            decision = answer["decisions"]["vault_turn"]
            print(
                f"  {rel[:44]:<44} {answer['batch']['input_tokens']:>6,} tok  "
                f"intent={decision['intent']:<14} tool={str(decision['tool']):<12} "
                f"search={decision['needs_search']}"
            )
    print(f"\nanswered {ok}, refused {refused}, of {len(chosen)} sampled")
    if not live:
        print("** every decision above comes from FakeTransport's hash-derived answers and "
              "means nothing about this vault — the transport proves the plumbing, not the "
              "judgment. **")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--vault", required=True, help="a real vault directory (read-only)")
    ap.add_argument("--serve", type=int, default=0, metavar="N", help="drive N notes over stdio")
    ap.add_argument("--live", action="store_true",
                    help="use the live provider for --serve; sends note sections to it")
    args = ap.parse_args()

    vault = Path(args.vault).expanduser().resolve()
    if not vault.is_dir():
        raise SystemExit(f"not a directory: {vault}")
    before = sorted(p for p in vault.rglob("*") if p.is_file())

    print(f"{'=' * 78}\n{vault}\n{'=' * 78}")
    m = measure(vault)
    print(f"notes                {m['notes']:,}")
    print(f"note size, chars     median {m['chars_median']:,.0f}   p90 {m['chars_p90']:,.0f}   "
          f"max {m['chars_max']:,}")
    print(f"whole note as state  fits {m['whole_note_fits']:,}   "
          f"OVER BUDGET {m['whole_note_over_budget']:,}")
    print(f"projected (shipped)  OVER BUDGET {m['projection_over_budget']:,}")
    if m["whole_note_over_budget"]:
        print(
            f"\nRead: a host that hands the plane a whole note loses "
            f"{m['whole_note_over_budget']:,} of {m['notes']:,} notes to `BudgetExceeded` "
            f"before a call is made. The shipped projection — path, title, tags, a "
            f"{SECTION_CHARS}-char section — loses {m['projection_over_budget']:,}."
        )

    if args.serve:
        serve_probe(vault, m["projected"], args.serve, live=args.live)

    after = sorted(p for p in vault.rglob("*") if p.is_file())
    if after != before:
        print(f"\n!! the vault changed during this run: {len(after) - len(before)} files "
              f"appeared or vanished — this script is read-only and something else moved it")
        return 2
    print(f"\nread-only check: {len(before):,} files before and after, identical listing.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
