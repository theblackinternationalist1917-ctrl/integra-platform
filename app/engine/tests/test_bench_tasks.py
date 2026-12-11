from __future__ import annotations

import json
from collections import Counter

import pytest

from tasks import EXPECTED_TOOLS, load_tasks, validate_tasks


def test_committed_corpus_has_100_unique_valid_tasks():
    tasks = load_tasks()
    assert len(tasks) == 100
    assert len({task.id for task in tasks}) == 100
    assert {task.expected_tool for task in tasks} == EXPECTED_TOOLS
    assert Counter(task.expected_tool for task in tasks) == {
        tool: 10 for tool in EXPECTED_TOOLS
    }


def test_corpus_contains_the_two_named_stressors():
    tasks = load_tasks()
    assert sum(task.irrelevant_context for task in tasks) == 34
    assert sum(task.failing_tool for task in tasks) == 60


def test_loader_rejects_unknown_tools_and_non_boolean_flags(tmp_path):
    base = {
        "id": "x", "prompt": "do it", "expected_tool": "missing",
        "irrelevant_context": False, "failing_tool": "no",
    }
    path = tmp_path / "tasks.yaml"
    path.write_text(json.dumps([base]))
    with pytest.raises(ValueError, match="expected_tool"):
        load_tasks(path)


def test_validator_rejects_duplicate_ids():
    row = {
        "id": "same", "prompt": "do it", "expected_tool": "none",
        "irrelevant_context": False, "failing_tool": False,
    }
    with pytest.raises(ValueError, match="duplicate"):
        validate_tasks([row, dict(row)])
