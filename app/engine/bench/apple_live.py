#!/usr/bin/env python3
"""Apple Intelligence's jobs on the real on-device model: what they produce, how long they take,
and what the checks threw away. Needs Apple Intelligence turned on.

    .venv/bin/python bench/apple_live.py [--label NAME] [--only plan,problems,grade,build]

Runs a plan from material, a problem set (with its key check), grading, and an Auto build, one
after another, and writes everything they produced to bench/results/apple-live-<label>.json for
reading: the point is the quality of what comes back, not only that it comes back.
"""
import argparse
import json
import sys
import time
from pathlib import Path

HARNESS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARNESS / 'src'))
from integra_runtime import apple, build_apple, goals_apple                      # noqa: E402
from integra_runtime.config import RuntimeConfig                                 # noqa: E402
from integra_runtime.demo import DemoJudgments                                   # noqa: E402
from integra_runtime.engine import Session                                       # noqa: E402
from integra_runtime.verifiers import content_hash                               # noqa: E402

MATERIAL = """Enzymes are proteins that act as biological catalysts: they speed up chemical reactions without being used up.

Each enzyme has an active site whose shape fits its substrate. Heat above about 40 degrees Celsius changes that shape, and the enzyme stops working; this is called denaturation.

Pepsin digests proteins in the stomach, where the pH is about 2. Amylase in saliva begins breaking starch into sugars in the mouth, at a pH of about 7. Lipase from the pancreas breaks fats into fatty acids and glycerol in the small intestine.

The Michaelis constant, Km, is the substrate concentration at which the reaction rate is half of its maximum, Vmax. A low Km means the enzyme reaches half its maximum rate at a low substrate concentration.

A competitive inhibitor competes with the substrate for the active site: it raises the apparent Km and leaves Vmax unchanged. A non-competitive inhibitor binds elsewhere on the enzyme: it lowers Vmax and leaves Km unchanged."""


class Vault:
    def __init__(self): self.files = {}
    def __call__(self, name, args, cancel):
        if name == 'vault.read':
            text = self.files.get(args['path'])
            return {'content': text or '', 'revision': content_hash(text or ''), 'exists': text is not None, 'editor_revision': None, 'author': 'unknown'}
        if name == 'vault.apply':
            self.files[args['path']] = args['new_text']; return {'ok': True, 'path': args['path']}
        raise AssertionError(name)


def timed(label, fn, out, said):
    print(f'-- {label}', flush=True)
    start = time.monotonic()
    try:
        value = fn()
        out[label] = {'ok': True, 'seconds': round(time.monotonic() - start, 1), 'progress': list(said), 'value': value}
    except Exception as exc:
        out[label] = {'ok': False, 'seconds': round(time.monotonic() - start, 1), 'progress': list(said), 'error': f'{type(exc).__name__}: {exc}'}
    said.clear()
    print(f'   {"ok" if out[label]["ok"] else "FAILED: " + out[label]["error"]} in {out[label]["seconds"]} s', flush=True)


def run_jobs(model, only=('plan', 'problems', 'grade', 'build')):
    """The four jobs through Apple Intelligence's pipeline, on `model` — Apple's helper, or anything
    with the same interface (bench/local_pipeline.py gives llama.cpp one)."""
    out, said = {}, []
    sources = [{'name': 'Enzymes', 'text': MATERIAL}]
    if 'plan' in only: timed('plan', lambda: goals_apple.plan({'request': 'Understand how enzymes work well enough to pass my biology exam',
                                            'horizon_days': 28, 'problem_sets': True, 'sources': sources}, model, said.append), out, said)
    if 'problems' in only: timed('problems', lambda: goals_apple.problems({'goal': {'title': 'Enzyme kinetics and inhibition'}, 'count': 6,
                                                    'types': ['choice', 'numeric'], 'sources': sources}, model, said.append), out, said)
    if 'grade' in only: timed('grade', lambda: goals_apple.grade({'items': [
        {'prompt': 'Why does heating an enzyme above 40 °C stop it working?', 'rubric': 'The active site changes shape (denaturation)',
         'answer': 'Heat denatures it: the active site loses its shape.', 'response': 'the heat changes the shape of the active site so the substrate no longer fits'},
        {'prompt': 'Why does heating an enzyme above 40 °C stop it working?', 'rubric': 'The active site changes shape (denaturation)',
         'answer': 'Heat denatures it: the active site loses its shape.', 'response': 'because the enzyme gets used up in the reaction'}]}, model, said.append), out, said)
    if 'build' in only:
        events, vault = [], Vault()
        session = Session('live', 'vault', RuntimeConfig(apple_build=True), vault, events.append, judge_factory=DemoJudgments, demo=True)
        session.config = RuntimeConfig(apple_build=True, turn_timeout=900)
        session.lock.acquire()
        def build():
            build_apple.run(session, 't', 'Revising for my biology exam: enzymes, digestion and cell respiration', model, fallback_ok=False)
            for ident in list(session.proposals): session.accept(ident)
            return {'files': vault.files, 'folders': next((e['folders'] for e in events if e['type'] == 'structure'), []),
                    'progress': [e['message'] for e in events if e['type'] == 'progress'],
                    'errors': [e['message'] for e in events if e['type'] == 'error']}
        timed('build', build, out, said)
        session.close()
    return out


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--label', default='live'); parser.add_argument('--only', default='plan,problems,grade,build')
    args = parser.parse_args()
    model = apple.AppleModel()
    status = model.status(fresh=True)
    if not status['available']: sys.exit(status['message'])
    out = {'status': status, **run_jobs(model, set(args.only.split(',')))}
    model.stop()
    path = HARNESS / 'bench' / 'results' / f'apple-live-{args.label}.json'
    path.write_text(json.dumps(out, indent=1, ensure_ascii=False))
    print(path)


if __name__ == '__main__':
    main()
