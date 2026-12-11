#!/usr/bin/env python3
"""GFM table-shape check — every row of a table must have the same cell count as its header.

Ported into this repo by queue row **W2.7** from the harness skill's copy, so the test that gates
`ops/WORKFLOWS_STATE.md` and `ops/WORKFLOWS_LOG.md` and a human running a check by hand share **one**
implementation rather than two that drift. Two properties it gets right, both learned the hard way
(tick W2.5):

  * It walks a table body **through blank lines**. A blank line ends a *rendered* GFM table, but it
    does NOT mean the rows below are untested. A checker that walked only while lines start with `|`
    examined 9 of `ops/WORKFLOWS_LOG.md`'s 20 rows and reported a green `0/9` — a weak oracle that
    would have survived a split row anywhere past the ninth.
  * It **prints the population it examined** (`rows_checked`) and counts `|`-starting lines that fall
    outside any detected table (`pipe_rows_outside_any_table`), so a partial walk is a visible reading
    rather than a silent pass.

Usage
    python3 scripts/table_shape.py <file.md> [more.md ...]

Exit 1 on any mismatch, else 0. Cells are split on *unescaped* pipes only
(`re.split(r'(?<!\\\\)\\|', line)`, minus the two outer empties) — a bare `line.count('|') - 1` counts
an escaped `\\|` too and so reads the same wrong number before and after a repair.

What this reading **cannot** see: a table a blank line has *fragmented* reads `0 mismatches` here, on
the fragmented text and on the repaired text alike (measured 2026-10-17, tick W2.6). That defect is
`scripts/table_render_shape.py`'s; keep both readings, because a checker that reads the same number
before and after a repair is not the oracle for that repair.

Negative control (prove the checker can fail, before trusting a green run):
    git show HEAD:ops/WORKFLOWS_LOG.md > /tmp/log.head.md
    python3 scripts/table_shape.py /tmp/log.head.md      # expect the mismatches you just fixed

Importable: `inspect(text)` returns the reading as data, for the suite; `check(path)` prints it the
way a human reads it. `tests/test_docs.py` uses `inspect` and asserts on the two lane artifacts.
"""
import re
import sys

SEP = re.compile(r"^\|[\s:|-]+\|\s*$")


def cells(line):
    """The cells of one table row, split on unescaped pipes, outer empties removed."""
    parts = re.split(r"(?<!\\)\|", line)
    if parts and parts[0].strip() == "":
        parts = parts[1:]
    if parts and parts[-1].strip() == "":
        parts = parts[:-1]
    return parts


def inspect(text):
    """The reading, as data: tables found, rows examined, mismatches, rows outside any table."""
    lines = text.split("\n")
    i = rows = tables = outside = 0
    mismatches = []
    while i < len(lines):
        line = lines[i]
        if line.startswith("|") and i + 1 < len(lines) and SEP.match(lines[i + 1]):
            tables += 1
            ncol = len(cells(line))
            j = i + 2
            while j < len(lines):
                ln = lines[j]
                if ln.startswith("|"):
                    c = cells(ln)
                    rows += 1
                    if len(c) != ncol:
                        mismatches.append(
                            {
                                "line": j + 1,
                                "id": (c[0].strip() if c else "?"),
                                "cells": len(c),
                                "header": ncol,
                            }
                        )
                    j += 1
                elif ln.strip() == "":
                    j += 1          # blank lines inside a table do not end the check
                else:
                    break
            i = j
        else:
            if line.startswith("|"):
                outside += 1     # a table row with no header above it — suspicious
            i += 1
    return {
        "tables": tables,
        "rows_checked": rows,
        "mismatches": mismatches,
        "pipe_rows_outside_any_table": outside,
    }


def check(path):
    """Print the reading for one file and return its mismatch count."""
    report = inspect(open(path, encoding="utf-8").read())
    for bad in report["mismatches"]:
        print("%s: MISMATCH line %d id=%s cells=%d header=%d"
              % (path, bad["line"], bad["id"], bad["cells"], bad["header"]))
    print("%s: tables=%d rows_checked=%d mismatches=%d pipe_rows_outside_any_table=%d"
          % (path, report["tables"], report["rows_checked"], len(report["mismatches"]),
             report["pipe_rows_outside_any_table"]))
    return len(report["mismatches"])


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
