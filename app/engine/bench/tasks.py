"""Validated benchmark task corpus.

``tasks.yaml`` is JSON-compatible YAML so the benchmark stays dependency-free in the
core development environment.  The optional ``demo`` extra still supplies PyYAML for
callers that want to consume it as YAML.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

TASKS_PATH = Path(__file__).with_name("tasks.yaml")
EXPECTED_TOOLS = frozenset(
    {
        "none", "read_file", "write_file", "search", "fetch", "fetch_api",
        "open_doc", "list_repos", "run_migration", "deploy",
    }
)
REQUIRED_FIELDS = frozenset(
    {"id", "prompt", "expected_tool", "irrelevant_context", "failing_tool"}
)


@dataclass(frozen=True)
class Task:
    id: str
    prompt: str
    expected_tool: str
    irrelevant_context: bool
    failing_tool: bool

    @classmethod
    def from_row(cls, row: dict[str, Any], *, index: int) -> "Task":
        if not isinstance(row, dict):
            raise ValueError(f"task {index} must be an object")
        missing = REQUIRED_FIELDS - row.keys()
        extra = row.keys() - REQUIRED_FIELDS
        if missing or extra:
            raise ValueError(
                f"task {index} fields: missing={sorted(missing)} extra={sorted(extra)}"
            )
        if not isinstance(row["id"], str) or not row["id"].strip():
            raise ValueError(f"task {index} has an invalid id")
        if not isinstance(row["prompt"], str) or not row["prompt"].strip():
            raise ValueError(f"task {row['id']!r} has an empty prompt")
        if row["expected_tool"] not in EXPECTED_TOOLS:
            raise ValueError(
                f"task {row['id']!r} expected_tool must be one of {sorted(EXPECTED_TOOLS)}"
            )
        for flag in ("irrelevant_context", "failing_tool"):
            if type(row[flag]) is not bool:
                raise ValueError(f"task {row['id']!r} {flag} must be a boolean")
        if row["expected_tool"] == "none" and row["failing_tool"]:
            raise ValueError(f"task {row['id']!r} cannot fail without an expected tool")
        return cls(**row)


def validate_tasks(rows: Iterable[dict[str, Any]]) -> list[Task]:
    tasks = [Task.from_row(row, index=i) for i, row in enumerate(rows, 1)]
    ids = [task.id for task in tasks]
    duplicates = sorted({task_id for task_id in ids if ids.count(task_id) > 1})
    if duplicates:
        raise ValueError(f"duplicate task ids: {', '.join(duplicates)}")
    return tasks


def load_tasks(path: str | Path = TASKS_PATH) -> list[Task]:
    """Load the JSON-compatible YAML corpus and validate every row."""
    source = Path(path)
    try:
        rows = json.loads(source.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{source} is not JSON-compatible YAML: {exc}") from exc
    if not isinstance(rows, list):
        raise ValueError(f"{source} must contain a top-level task list")
    return validate_tasks(rows)


__all__ = ["Task", "load_tasks", "validate_tasks", "TASKS_PATH", "EXPECTED_TOOLS"]
