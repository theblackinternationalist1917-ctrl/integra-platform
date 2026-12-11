#!/usr/bin/env python3
"""Offline diagnostics of recorded whole/staged local plans; never launches inference.

These historical runs share subjects and model, but differ in context limits and code versions.
They illustrate tradeoffs, not a matched causal quality comparison. Every staged iteration is kept.
"""
import argparse
import copy
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))
from integra_runtime import goals, planning

FILES = [('whole', 'local-live-suite-Qwen3.5-2B.json'),
         ('staged-1', 'local-pipeline-suite-Qwen3.5-2B.json'),
         ('staged-2', 'local-pipeline-suite2-Qwen3.5-2B.json'),
         ('staged-3', 'local-pipeline-suite3-Qwen3.5-2B.json')]
# Content-presence diagnostics selected from the supplied subjects. Not factual correctness proofs.
RUBRICS = {'Enzymes': ['active site', 'denatur', 'inhibit'],
           'First World War': ['sarajevo', 'alliance', 'militar'],
           'Markets': ['equilibrium', 'elastic', 'price ceiling']}


def walk(items):
    for item in items:
        yield item
        yield from walk(item.get('children') or [])


def diagnose(plan, subject):
    # Recheck the old output against current structure/identity rules, without changing raw evidence.
    plan = planning.prepare(goals.check_plan(copy.deepcopy(plan), [subject], goals.KINDS, 28))
    planning.validate(plan, horizon=28)
    nodes = list(walk([g for b in plan['branches'] for g in b['goals']]))
    titles = [re.sub(r'\s+', ' ', g['title'].strip().lower()) for g in nodes]
    content = '\n'.join(g['title'] + ' ' + g['detail'] for g in nodes).lower()
    rubric = {term: term in content for term in RUBRICS[subject]}
    counts = Counter(titles)
    return {'branches': len(plan['branches']), 'goals': len(nodes),
            'exact_duplicate_titles': sorted(t for t, n in counts.items() if n > 1),
            'goals_with_source_reference': sum(bool(g.get('sources')) for g in nodes),
            'goals_with_done_description': sum(bool(g.get('detail', '').strip()) for g in nodes),
            'milestone_weeks': planning.coverage(plan, '', 28)['milestone_weeks'],
            'content_presence_proxy': rubric, 'structure_valid': True}


def compare():
    output = {'mode': 'offline historical output diagnostics', 'new_inference_requests': 0,
              'limits': ['Same subjects/model; different context limits and historical code versions.',
                         'No matched quality, latency, cost, or path-selection claim.',
                         'Phrase presence and source labels do not prove semantic coverage or factual support.'],
              'inputs': [], 'rows': []}
    for arm, filename in FILES:
        path = ROOT / 'bench/results' / filename
        raw = path.read_bytes()
        record = json.loads(raw)
        output['inputs'].append({'arm': arm, 'path': str(path.relative_to(ROOT)),
                                 'sha256': hashlib.sha256(raw).hexdigest(), 'model': record['model'],
                                 'context': record.get('window', record.get('ctx'))})
        for subject in RUBRICS:
            measured = record['plan ' + subject]
            row = {'arm': arm, 'subject': subject, 'generation_ok': measured['ok'],
                   'recorded_seconds': measured['seconds']}
            if measured['ok']:
                try: row.update(diagnose(measured['value']['plan'], subject))
                except ValueError as exc: row.update(structure_valid=False, error=str(exc))
            else: row['error'] = measured.get('error')
            output['rows'].append(row)
    return output


def selftest():
    record = json.loads((ROOT / 'bench/results' / FILES[0][1]).read_text())
    original = record['plan Enzymes']['value']['plan']
    clean = diagnose(original, 'Enzymes')
    altered = copy.deepcopy(original)
    goals_list = altered['branches'][0]['goals']
    goals_list.append(copy.deepcopy(goals_list[0]))
    for g in walk([g for b in altered['branches'] for g in b['goals']]):
        g['sources'] = []; g['detail'] = 'No supporting description.'; g['title'] = 'Generic task'
    bad = diagnose(altered, 'Enzymes')
    assert bad['exact_duplicate_titles'] and bad['goals_with_source_reference'] == 0
    assert not any(bad['content_presence_proxy'].values())
    assert clean['goals_with_source_reference'] > 0 and any(clean['content_presence_proxy'].values())
    del altered['branches']
    try: diagnose(altered, 'Enzymes')
    except ValueError: pass
    else: raise AssertionError('Malformed plans must not pass current structural checks')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--selftest', action='store_true')
    args = parser.parse_args()
    if args.selftest: selftest()
    report = compare()
    raw = json.dumps(report, indent=2) + '\n'
    if args.output: args.output.write_text(raw)
    else: print(raw, end='')
