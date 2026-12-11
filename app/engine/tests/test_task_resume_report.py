import copy

import pytest

from task_resume_report import ARMS, BOUNDARIES, summarize


def matrix():
    return [{'arm': arm, 'boundary': boundary, 'repeat': 0,
             'turns': [{'status': 'cancelled', 'cost_complete': True},
                       {'status': 'completed', 'cost_complete': True}],
             'present': 4, 'extra': [], 'redone': [], 'lost': [],
             'false_completion': False, 'index_links_all': True, 'usd': 0.01}
            for boundary in BOUNDARIES for arm in ARMS]


def test_complete_matrix():
    rows = matrix()
    rows[0]['redone'] = ['a', 'b']
    result = summarize(rows, 1)
    assert result['matrix_complete'] and result['matched_groups'] == 3
    assert result['summary']['current']['precrash_notes_rewritten'] == 2
    assert result['summary']['current']['usd_known'] == 0.03


def test_partial_matrix_uses_only_matched_groups():
    result = summarize(matrix()[:-1], 1)
    assert not result['matrix_complete']
    assert result['missing'] == [('tasks-rerun', 'after_receipt', 0)]
    assert all(s['runs'] == 2 for s in result['summary'].values())


@pytest.mark.parametrize('error_kind', ['outer', 'turn'])
def test_failure_excludes_the_same_group_from_every_arm(error_kind):
    rows = matrix()
    if error_kind == 'outer':
        rows[0]['error'] = 'ConnectionResetError'
    else:
        rows[0]['turns'][1]['status'] = 'error'
    result = summarize(rows, 1)
    assert len(result['excluded']) == 1
    assert all(s['runs'] == 2 for s in result['summary'].values())


def test_incomplete_cost_and_unsuccessful_completion_stay_visible():
    rows = matrix()
    rows[0]['turns'][1].update(status='cancelled', cost_complete=False)
    rows[0].update(present=3, lost=['a'], index_links_all=False)
    result = summarize(rows, 1)['summary']['current']
    assert result['runs'] == 3
    assert result['resumed_turn_completed'] == 2
    assert result['all_four_present'] == 2
    assert result['runs_losing_notes'] == 1
    assert not result['cost_complete']


def test_duplicate_and_unexpected_runs_are_rejected():
    rows = matrix()
    with pytest.raises(ValueError, match='Duplicate'):
        summarize(rows + [copy.deepcopy(rows[0])], 1)
    rows[0]['repeat'] = 1
    with pytest.raises(ValueError, match='Unexpected'):
        summarize(rows, 1)
