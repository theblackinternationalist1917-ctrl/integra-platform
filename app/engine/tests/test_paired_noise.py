"""Noise claims must respond to changed outcomes and require matched same-code observations."""
import copy
import json
from pathlib import Path

import pytest

from paired_eval import summarise


def recorded_rows():
    path = Path(__file__).resolve().parents[1] / 'bench/results/paired-continuity-20261016-d.jsonl'
    return [json.loads(line) for line in path.read_text().splitlines()]


def test_continuity_noise_reacts_to_a_single_run_and_a_majority_change():
    rows = recorded_rows()
    result = summarise(rows)
    assert result['_noise_reference_continuity-rerun'] == 'continuity'
    assert result['_noise_pairs_continuity-rerun'] == 6
    assert result['_noise_floor_continuity-rerun'] == result['_run_flips_continuity-rerun'] == 0
    # The disabled baseline failed all six: using it as the noise reference must fail this test.
    changed = copy.deepcopy(rows)
    candidates = [r for r in changed if r['arm'] == 'continuity-rerun' and r['task'] == 'undo-after-trim']
    candidates[0]['passed'] = False
    result = summarise(changed)
    assert result['_run_flips_continuity-rerun'] == 1
    assert result['_noise_floor_continuity-rerun'] == 0
    candidates[1]['passed'] = False
    result = summarise(changed)
    assert result['_run_flips_continuity-rerun'] == 2
    assert result['_noise_floor_continuity-rerun'] == 1
    assert summarise(rows)['_run_flips_continuity-rerun'] == 0  # raw observations unchanged


@pytest.mark.parametrize('rerun,reference', [('rerun', 'current'), ('tight-rerun', 'tight'),
                                           ('continuity-rerun', 'continuity')])
def test_missing_and_unmatched_runs_are_not_measured_as_agreement(rerun, reference):
    template = recorded_rows()[0]
    rows = [{**template, 'arm': reference, 'task': 'one', 'repeat': 0, 'passed': True},
            {**template, 'arm': rerun, 'task': 'one', 'repeat': 1, 'passed': False}]
    result = summarise(rows)
    assert result[f'_noise_pairs_{rerun}'] == 0
    assert result[f'_noise_unmatched_{rerun}'] == 2
    assert result[f'_noise_floor_{rerun}'] is None and result[f'_run_flips_{rerun}'] is None
    rows.append({**rows[1], 'repeat': 0})
    result = summarise(rows)
    assert result[f'_noise_pairs_{rerun}'] == result[f'_noise_unmatched_{rerun}'] == 1
    assert result[f'_noise_floor_{rerun}'] == result[f'_run_flips_{rerun}'] == 1
