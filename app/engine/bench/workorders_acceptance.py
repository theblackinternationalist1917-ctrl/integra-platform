"""Opt-in real local-model acceptance. Usage comes from llama.cpp, never synthetic receipts.

Run: .venv/bin/python bench/workorders_acceptance.py --model /absolute/model.gguf --output /absolute/evidence
The eight-note fixture is synthetic; the inference is real, local and read-only. No provider keys.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import threading

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from integra_runtime.config import RuntimeConfig
from integra_runtime.providers import create_provider
from integra_runtime.engine import Session
from integra_runtime import workorders, local_server
from integra_runtime.workorders_store import Store


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if not args.model.is_absolute() or not args.model.is_file(): raise ValueError('Name an existing local model')
    args.output.mkdir(parents=True, exist_ok=False)
    fixture_file = Path(__file__).parent / 'fixtures/workorders-migration.json'
    fixture = json.loads(fixture_file.read_text())
    evidence = {'fixture_sha256': hashlib.sha256(fixture_file.read_bytes()).hexdigest(),
                'model': str(args.model), 'mode': 'real local inference on synthetic source notes',
                'review_requirements': fixture['review_requirements'], 'semantic_acceptance': 'requires review',
                'failure': None, 'snapshots': []}
    with tempfile.TemporaryDirectory(prefix='integra-research-acceptance-') as directory:
        root = Path(directory); vault = root / 'vault'; vault.mkdir()
        for name, text in fixture['notes'].items(): (vault / name).write_text(text)
        store = Store(root / 'private')
        def host(name, request, cancel):
            if name.startswith('workflow.'): return store.handle(name, request)
            if name == 'vault.read':
                path = request['path']
                if path not in fixture['notes']: raise ValueError('Unexpected source')
                return {'exists': True, 'content': (vault / path).read_text()}
            raise ValueError('Unexpected capability: ' + name)
        config = RuntimeConfig.from_dict({'provider': 'local', 'model': 'Qwen3.5-2B',
            'local_model_path': str(args.model), 'max_output_tokens': 8192, 'timeout': 600, 'verifier': 'rules'})
        responses = []
        def provider_factory(config):
            backend = create_provider(config); original = backend.complete
            def complete(*a, **kw):
                response = original(*a, **kw)
                responses.append({'text': response.text, 'input_tokens': response.input_tokens, 'output_tokens': response.output_tokens, 'tokens_complete': response.tokens_complete})
                (args.output / 'responses.json').write_text(json.dumps(responses, indent=2))
                return response
            backend.complete = complete
            return backend
        def open_session():
            return Session('acceptance', str(vault), config, host, lambda e: None,
                           capabilities=['vault.read', 'workflow.read', 'workflow.write'], provider_factory=provider_factory)
        def record(kind, **row):
            if kind == 'workflow_progress': print(json.dumps(row), flush=True)
        def save(): (args.output / 'result.json').write_text(json.dumps(evidence, indent=2))
        session = open_session()
        try:
            spec = fixture['definition']; spec['budget'].pop('max_usd', None)
            workorders.create(session, {'workflow_id': 'acceptance', 'definition': spec})
            before = workorders.Runner(session, 'acceptance', threading.Event(), record).run()
            evidence['before_restart'] = before; save()
            if before['state'] != 'budget_exhausted' or before['usage']['requests'] != 1:
                raise AssertionError(before.get('error') or 'The one-request checkpoint did not stop as declared')
            session.close(); session = open_session()
            restored = workorders.Journal(session, 'acceptance').read()
            assert restored['orders'] == before['orders'], 'restart lost completed drafts'
            budget = fixture['resume_budget']; budget.pop('max_usd', None)
            workorders.steer(session, {'workflow_id': 'acceptance', 'action': 'budget',
                'reason': 'Resume within the declared six-request local acceptance limit', 'change': budget})
            after = workorders.Runner(session, 'acceptance', threading.Event(), record).run()
            evidence['after_restart'] = after
            for old in before['orders']:
                if old['state'] == 'completed': assert next(o for o in after['orders'] if o['id'] == old['id']) == old
            assert after['usage']['requests'] <= 6
            assert after['usage']['tokens_complete'] and not after['usage']['in_flight'], 'unknown token usage'
            assert all((vault / p).read_text() == text for p, text in fixture['notes'].items())
            evidence['notes_unchanged'] = True
            drafts = [{'id': o['id'], **o['result']} for o in after['orders'] if (o.get('result') or {}).get('artifact')]
            (args.output / 'drafts.json').write_text(json.dumps(drafts, indent=2))
            memo = next((o['artifact']['content'] for o in drafts if o['id'] == 'draft'), '')
            (args.output / 'memo.md').write_text(memo)
            evidence['memo_words'] = len(memo.split())
            evidence['workflow_completed'] = after['state'] == 'completed'
            if not evidence['workflow_completed']: raise AssertionError(after.get('error') or after['state'])
        except Exception as exc:
            evidence['failure'] = str(exc)
            print('Acceptance failed:', exc, flush=True)
        finally:
            session.close(); local_server.shared().stop(); save()
    return 1 if evidence['failure'] else 0


if __name__ == '__main__': raise SystemExit(main())
