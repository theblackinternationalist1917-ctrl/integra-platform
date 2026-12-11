"""Opt-in live final-outcome evaluation. Never writes into a user's vault."""
import argparse
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import time
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'src'))
from decision_plane.env import load_dotenv
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.judgments import Judgments
from integra_runtime.evidence import content_hash
from integra_runtime.providers import create_provider

TASKS = Path(__file__).with_name('tasks.json')
VARIANTS = ('baseline', 'full', 'no-routing', 'no-filtering', 'no-verification', 'no-recovery')


def judge_factory(variant):
    class Ablation(Judgments):
        def start(self, message, recent, active, items, roster):
            if variant == 'baseline': return {}, items
            if variant == 'no-routing': return {}, self.filter(message, items)
            if variant == 'no-filtering':
                return self.route(message, recent, active, [], roster), items
            return super().start(message, recent, active, items, roster)
        def route(self, *args, **kwargs):
            if variant in ('baseline', 'no-routing'): return {}
            return super().route(*args, **kwargs)
        def filter(self, message, items):
            if variant in ('baseline', 'no-filtering'): return items
            return super().filter(message, items)
        def answer(self, *args):
            if variant in ('baseline', 'no-verification'): return True
            return super().answer(*args)
        def edit(self, *args, **kwargs):
            if variant in ('baseline', 'no-verification'): return {'allowed': True, 'evaluation_bypass': True}
            return super().edit(*args, **kwargs)
        def result(self, *args):
            if variant in ('baseline', 'no-recovery'): return {'action': 'accept', 'evaluation_bypass': True}
            return super().result(*args)
    return Ablation


def score_outcome(task, answer, final, status):
    if status != 'completed': return False
    if 'final_file' in task: return final == task['final_file']
    return (task['answer_contains'].lower() in answer.lower()
            and not (task.get('forbidden') and task['forbidden'] in answer))


def evaluate(task, variant, config):
    events = []
    with tempfile.TemporaryDirectory(prefix='integra-evaluation-') as directory:
        path = Path(directory, 'note.md'); path.write_text(task['note'])
        def host(name, args, cancel):
            if cancel.is_set(): raise RuntimeError('Cancelled')
            if name == 'permission.request': return {'approved': False}
            if name == 'vault.search': return [{'path': 'note.md', 'text': path.read_text(), 'revision': content_hash(path.read_text())}]
            if args.get('path') != 'note.md': raise ValueError('Only the scratch note is available')
            text = path.read_text()
            if name == 'vault.read': return {'path': 'note.md', 'content': text, 'revision': content_hash(text), 'exists': True}
            if name == 'vault.apply':
                if content_hash(text) != args['old_hash']: raise ValueError('Stale proposal')
                path.write_text(args['new_text']); return {'ok': True}
            raise ValueError('Unknown capability')
        session = Session(task['id'], directory, config, host, events.append, judge_factory=judge_factory(variant))
        start = time.monotonic()
        try:
            session.run('evaluation', task['request'])
            # This harness explicitly accepts reviewed scratch-only proposals for outcome scoring.
            for ident in list(session.proposals): session.accept(ident)
            answers = [event for event in events if event['type'] == 'answer']
            answer = answers[-1] if answers else {}
            final = path.read_text()
            status = next((e['status'] for e in reversed(events) if e['type'] == 'done'), 'unknown')
            outcome = score_outcome(task, answer.get('text', ''), final, status)
            accounting = [e for e in events if e['type'] == 'accounting']
            return {'task': task['id'], 'split': task['split'], 'variant': variant,
                    'task_complete': outcome, 'false_acceptance': bool(answer.get('supported') and not outcome),
                    'escalations': sum(e.get('action') == 'escalate_model' for e in events),
                    'unnecessary_escalation': sum(e.get('action') == 'escalate_model' for e in events), 'latency_seconds': time.monotonic()-start,
                    'known_usd': sum(e.get('usd') or 0 for e in accounting),
                    'cost_complete': all(e.get('usd') is not None for e in accounting),
                    'input_tokens': sum(e.get('input_tokens', 0) for e in accounting),
                    'output_tokens': sum(e.get('output_tokens', 0) for e in accounting),
                    'cached_input_tokens': sum(e.get('cached_input_tokens') or 0 for e in accounting),
                    'reasoning_calls': sum(e.get('source') == 'reasoning' for e in accounting),
                    'judgment_calls': sum(e.get('source') == 'jev' for e in accounting),
                    'final_file_hash': content_hash(final), 'answer': answer.get('text', ''),
                    'status': status}
        finally: session.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--split', choices=['development', 'holdout'], default='development')
    parser.add_argument('--variants', nargs='+', choices=VARIANTS, default=list(VARIANTS))
    args = parser.parse_args()
    expected = TASKS.with_suffix('.sha256').read_text().strip()
    if hashlib.sha256(TASKS.read_bytes()).hexdigest() != expected: parser.error('Frozen task manifest changed')
    load_dotenv(); config = RuntimeConfig.load(); create_provider(config)  # fail before spending on Jev
    output = args.output.expanduser().resolve()
    if output.exists(): parser.error('Choose a new output file; historical results are immutable')
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('x') as file:
        for task in json.loads(TASKS.read_text()):
            if task['split'] != args.split: continue
            for variant in args.variants:
                result = evaluate(task, variant, config)
                result['manifest_sha256'] = expected
                file.write(json.dumps(result)+'\n'); file.flush()
                print(task['id'], variant, result['task_complete'], flush=True)


if __name__ == '__main__': main()
