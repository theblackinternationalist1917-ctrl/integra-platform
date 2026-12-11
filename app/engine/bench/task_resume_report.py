"""Report saved crash/resume runs without making model requests or changing raw results.

    python bench/task_resume_report.py bench/results/task-resume-LABEL.jsonl --repeats 3

Comparisons use only boundary/repeat groups with usable results in all three arms.
An error is excluded explicitly, never silently counted as a successful run. A later
edit of a pre-crash note is a rewrite, not necessarily duplicate or wasted work.
"""
import argparse
import json
from pathlib import Path

ARMS = ('current', 'tasks', 'tasks-rerun')
BOUNDARIES = ('before_write', 'after_write', 'after_receipt')


def exclusion(row):
    if row.get('error'):
        return row['error']
    turns = row.get('turns', [])
    if len(turns) != 2:
        return 'Expected an interrupted turn and a resumed turn'
    if turns[0].get('status') != 'cancelled':
        return 'First turn did not reach the simulated interruption'
    if turns[1].get('status') in ('error', 'failed'):
        return 'Resumed turn failed; saved row does not classify the cause'
    return None


def summarize(rows, repeats):
    if repeats < 1:
        raise ValueError('repeats must be positive')
    expected = {(a, b, r) for r in range(repeats) for b in BOUNDARIES for a in ARMS}
    indexed = {}
    for row in rows:
        key = (row['arm'], row['boundary'], row['repeat'])
        if key not in expected:
            raise ValueError(f'Unexpected run: {key}')
        if key in indexed:
            raise ValueError(f'Duplicate run: {key}')
        indexed[key] = row
    missing = sorted(expected - indexed.keys())
    excluded = [{'key': list(k), 'reason': why} for k, row in indexed.items()
                if (why := exclusion(row))]
    groups = [(b, r) for r in range(repeats) for b in BOUNDARIES
              if all((a, b, r) in indexed and exclusion(indexed[a, b, r]) is None for a in ARMS)]
    summary = {}
    for arm in ARMS:
        mine = [indexed[arm, b, r] for b, r in groups]
        summary[arm] = {
            'runs': len(mine),
            'all_four_present': sum(r['present'] == 4 for r in mine),
            'resumed_turn_completed': sum(r['turns'][1]['status'] == 'completed' for r in mine),
            'runs_with_extra_notes': sum(bool(r['extra']) for r in mine),
            'runs_rewriting_precrash_notes': sum(bool(r['redone']) for r in mine),
            'precrash_notes_rewritten': sum(len(r['redone']) for r in mine),
            'runs_losing_notes': sum(bool(r['lost']) for r in mine),
            'false_completion': sum(r['false_completion'] for r in mine),
            'index_links_all': sum(r['index_links_all'] for r in mine),
            'usd_known': round(sum(r['usd'] for r in mine), 6),
            'cost_complete': bool(mine) and all(t.get('cost_complete') is True for r in mine for t in r['turns']),
        }
    return {'expected_runs': len(expected), 'saved_runs': len(indexed),
            'matrix_complete': not missing, 'missing': missing, 'excluded': excluded,
            'matched_groups': len(groups), 'summary': summary,
            'limitations': [
                'A rewrite may be a necessary correction; it is not proof of duplicated work.',
                'Presence and index links do not establish summary accuracy or word-count compliance.',
                'Costs use both saved turn totals; interrupted task-store totals may be incomplete.',
                'These are simulated interruptions of the source engine, not packaged-app crash tests.',
            ]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('--repeats', type=int, required=True)
    args = parser.parse_args()
    rows = [json.loads(line) for line in args.input.read_text().splitlines() if line.strip()]
    print(json.dumps(summarize(rows, args.repeats), indent=2))


if __name__ == '__main__':
    main()
