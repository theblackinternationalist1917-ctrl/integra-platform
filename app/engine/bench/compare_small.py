#!/usr/bin/env python3
"""Apple Intelligence and small local models side by side, from bench/results/*-compare*.json
(bench/apple_live.py --label compare, bench/local_pipeline.py --label compare-<model>): the same
plan, grading and structure-only Auto through the same pipeline.

    .venv/bin/python bench/compare_small.py
"""
import json
import sys
from pathlib import Path

HARNESS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARNESS / 'src'))
from integra_runtime.build_apple import is_title                                       # noqa: E402

RESULTS = HARNESS / 'bench' / 'results'
RUNS = [('Apple Intelligence', 'apple-live-compare.json')] + [
    (name, f'local-pipeline-compare-{stem}.json') for name, stem in
    [('Qwen 3.5 0.8B', 'Qwen3.5-0.8B-Q4_K_M'), ('Qwen 3.5 2B', 'Qwen3.5-2B-Q4_K_M'), ('LFM2.5 2.6B', 'LFM2.5-2.6B-QAD-Q4_0')]]


def plan(r):
    if not r or not r.get('ok'): return f'failed: {(r or {}).get("error", "not run")[:60]}'
    p = r['value']['plan']
    goals = [g for b in p['branches'] for g in b['goals'] if g['kind'] != 'problems']
    detail = sum(len(g['detail']) for g in goals) / max(1, len(goals))
    return f'{r["seconds"]:.0f} s: {len(p["branches"])} parts, {len(goals)} goals, ~{detail:.0f} chars each'


def grade(r):
    if not r or not r.get('ok'): return f'failed: {(r or {}).get("error", "not run")[:60]}'
    right = [x['correct'] for x in r['value']['results']] == [True, False]
    return f'{r["seconds"]:.0f} s: {"right" if right else "WRONG"}'


def build(r):
    if not r or not r.get('ok'): return f'failed: {(r or {}).get("error", "not run")[:60]}'
    v = r['value']
    if v.get('errors'): return f'failed: {v["errors"][0][:60]}'
    tops = [f for f in v['folders'] if '/' not in f]
    notes = [Path(k).stem for k in v['files'] if k != 'Start here.md']
    bad = [n for n in notes if not is_title(n)]
    return f'{r["seconds"]:.0f} s: {len(tops)} folders, {len(v["folders"]) - len(tops)} subfolders, {len(notes)} notes' + \
        (f', {len(bad)} not titles' if bad else '')


def main():
    for name, file in RUNS:
        path = RESULTS / file
        if not path.exists():
            print(f'\n{name}: not run'); continue
        d = json.loads(path.read_text())
        memory = f'  (held {d["peak_bytes"] / 2**30:.2f} GB, free memory {d["free_at_start"]}% -> {d["lowest_free_percent"]}%)' if 'peak_bytes' in d else ''
        print(f'\n{name}{memory}')
        print(f'  plan   {plan(d.get("plan"))}')
        print(f'  grade  {grade(d.get("grade"))}')
        print(f'  auto   {build(d.get("build"))}')
        if d.get('build', {}).get('ok') and not d['build']['value'].get('errors'):
            print('         ' + ', '.join(Path(k).stem for k in d['build']['value']['files'] if k != 'Start here.md')[:300])


if __name__ == '__main__':
    main()
