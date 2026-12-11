#!/usr/bin/env python3
"""GFM *rendering*-shape check — the sibling of `table_shape.py`, for the defect it cannot see.

`table_shape.py` counts cells per row and walks *through* blank lines by design (a blank line must
not hide a split row from it). That is exactly why it cannot report a table a blank line has
*fragmented*: it reads `0 mismatches` on the fragmented text and on the repaired text alike —
measured 2026-10-17 (tick W2.6) on `ops/WORKFLOWS_LOG.md`, where the blank lines between rows made a
row table render as one table plus a pipe-laden paragraph.

Keep both readings. They answer two different defects:

  * `table_shape.py`     — a row whose cell count disagrees with its header (a split row).
  * this script          — a table broken into several by blank lines (a rendering defect).

What this reports, per file:

  * `blank_between_rows` — blank lines lying strictly between two `|`-rows. A blank line ends a GFM
    table, so anything > 0 means the rows below it render as a paragraph.
  * `gfm_tables` / `rows_per_table` — how many tables a renderer would make, and the rows in each.

Usage
    python3 scripts/table_render_shape.py <file.md> [more.md ...]

Exit 1 if any blank line falls between two rows, else 0.

Negative control (prove the reading can fail before trusting a green run):
    git show <sha>:ops/WORKFLOWS_LOG.md > /tmp/log.old.md
    python3 scripts/table_render_shape.py /tmp/log.old.md   # expect blank_between_rows > 0

Fixing a fragmentation: delete only the blank lines that sit between two rows (nearest preceding
*and* following non-blank line each start with `|`), never a regex over the whole file, and assert
the non-blank line sequence is unchanged afterwards.

Ported here by queue row W2.7 so `tests/test_docs.py` and a human share one implementation.
Importable: `inspect(text)` returns the reading as data; `check(path)` prints it.
"""
import re
import sys

SEP = re.compile(r"^\|[\s:|-]+\|\s*$")


def inspect(text):
    """The rendering reading, as data."""
    lines = text.split("\n")
    rows = [i for i, l in enumerate(lines) if l.startswith("|")]
    frag = 0
    for a, b in zip(rows, rows[1:]):
        if b > a + 1 and all(lines[k].strip() == "" for k in range(a + 1, b)):
            frag += b - a - 1
    tables = 0
    counts = []
    i = 0
    while i < len(lines):
        if lines[i].startswith("|") and i + 1 < len(lines) and SEP.match(lines[i + 1]):
            tables += 1
            n = 0
            j = i + 2
            while j < len(lines) and lines[j].startswith("|"):
                n += 1
                j += 1
            counts.append(n)
            i = j
        else:
            i += 1
    return {
        "pipe_rows": len(rows),
        "blank_between_rows": frag,
        "gfm_tables": tables,
        "rows_per_table": counts,
    }


def check(path):
    """Print the rendering reading for one file and return its blank-between-rows count."""
    report = inspect(open(path, encoding="utf-8").read())
    print("%s: pipe_rows=%d blank_between_rows=%d gfm_tables=%d rows_per_table=%s"
          % (path, report["pipe_rows"], report["blank_between_rows"], report["gfm_tables"],
             report["rows_per_table"]))
    return report["blank_between_rows"]


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    rc = 0
    for path in sys.argv[1:]:
        rc |= 1 if check(path) else 0
    return rc


if __name__ == "__main__":
    sys.exit(main())
