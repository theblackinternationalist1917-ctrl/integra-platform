"""Real worker-driver comparisons, persistence and use after explicit owner decisions."""
import threading
from dataclasses import replace

import pytest

from integra_runtime import procedures_protocol as store, approved_procedures as approved
from integra_runtime.config import RuntimeConfig
from integra_runtime.procedure_evaluation import evaluate, validate_cases
from integra_runtime.provider_worker import ProviderWorker
from integra_runtime.providers import Response, ToolCall
from integra_runtime import worker_adapter
from integra_runtime.workers import Registry

DECISION = {'by': 'Alex', 'why': 'Reviewed the isolated test outputs'}
CONFIG = RuntimeConfig(model='fixture', timeout=1, prices={'fixture': {'input': 1, 'cached_input': 1, 'output': 2}})


@pytest.fixture(autouse=True)
def private_store(tmp_path, monkeypatch):
    monkeypatch.setenv('INTEGRA_PROCEDURES_DIR', str(tmp_path / 'procedures'))


def propose(body, trust='trusted'):
    return store.run('procedures.propose', {'procedure': 'Example', 'body': body,
                     'provenance': {'source': 'Alex', 'trust': trust}})['candidate']


def cases(word='OK'):
    return [{'case': f'c{i}', 'prompt': f'Request {i}', 'contains': [word], 'excludes': ['forbidden']} for i in range(5)]


class Fixture:
    calls = []
    lock = threading.Lock()

    def __init__(self, config):
        self.config = config

    def complete(self, messages, tools=None):
        with self.lock:
            self.calls.append((self, messages, tools))
        instructions = messages[0]['content']
        output = 'OK extra' if instructions == 'second' else 'OK' if instructions == 'first' else 'baseline'
        return Response(text=output, model='fixture', input_tokens=2, output_tokens=1, finish_reason='stop')


def adopt(candidate, evidence):
    return store.run('procedures.adopt', {'candidate': candidate, 'evidence_id': evidence['evidence'], 'decision': DECISION})


def test_runs_fresh_isolated_workers_and_preserves_reproducible_measurements():
    Fixture.calls = []
    candidate = propose('first')
    result = evaluate(candidate, cases(), CONFIG, provider_factory=Fixture)
    evidence = result['evidence']
    assert evidence['verdict'] == 'passes'
    assert evidence['isolated'] == 5 and evidence['unisolated'] == []
    assert len(Fixture.calls) == len({id(c[0]) for c in Fixture.calls}) == 10
    assert all(c[2] == [] and len(c[1]) == 2 for c in Fixture.calls)
    measured = evidence['measurement']
    assert measured['runs'][0]['baseline']['outcome'] == 'fail'
    assert measured['runs'][0]['candidate']['output'] == 'OK'
    assert measured['usage']['usage']['input_tokens'] == 20
    assert measured['usage']['usage_complete'] is True
    assert store.load().candidate(candidate)['evidence']['measurement'] == measured
    assert store.load().evidence('Example')[0]['measurement'] == measured
    assert approved.listing()['count'] == 0, 'a comparison never automatically adopts'
    assert adopt(candidate, evidence)['status'] == 'adopted'
    assert approved.listing()['procedures'][0]['candidate'] == candidate
    assert approved.use('Example')['instructions'] == 'first'


def test_second_version_adoption_and_guarded_rollback_change_the_next_read():
    first = propose('first')
    adopt(first, evaluate(first, cases(), CONFIG, provider_factory=Fixture)['evidence'])
    second = propose('second')
    result = evaluate(second, cases('extra'), CONFIG, provider_factory=Fixture)
    assert result['evidence']['baseline'] == first
    assert result['evidence']['wins'] == 5
    assert adopt(second, result['evidence'])['status'] == 'adopted'
    assert approved.use('Example')['instructions'] == 'second'
    stale = store.run('procedures.rollback', {'procedure': 'Example', 'expected_candidate': first, 'decision': DECISION})
    assert stale == {'status': 'refused', 'reason': 'stale_baseline'}
    assert approved.use('Example')['instructions'] == 'second'
    assert store.run('procedures.rollback', {'procedure': 'Example', 'expected_candidate': second, 'decision': DECISION})['status'] == 'rolled_back'
    assert approved.use('Example')['instructions'] == 'first'


def test_a_candidate_error_is_a_regression_when_the_baseline_passed():
    class Errors(Fixture):
        def complete(self, messages, tools=None):
            if messages[-1]['content'] == 'Request 4':
                if messages[0]['content'] == 'first':
                    raise RuntimeError('provider failed this candidate')
                return Response(text='OK', input_tokens=2, output_tokens=1)
            return super().complete(messages, tools)
    candidate = propose('first')
    evidence = evaluate(candidate, cases(), CONFIG, provider_factory=Errors)['evidence']
    assert evidence['errors'] == ['c4']
    assert evidence['regressions'] == ['c4']
    assert evidence['verdict'] == 'insufficient'
    assert adopt(candidate, evidence)['status'] == 'refused'


def test_an_imported_variant_is_measured_but_never_adopted_or_exposed_as_instructions():
    candidate = propose('first', trust='external')
    evidence = evaluate(candidate, cases(), CONFIG, provider_factory=Fixture)['evidence']
    assert evidence['verdict'] == 'passes'
    assert adopt(candidate, evidence)['reason'] == 'external_source'
    assert approved.listing()['count'] == 0
    assert 'error' in approved.use('Example')


@pytest.mark.parametrize('value', [[], cases()[:4], cases() * 3,
    [{**c, 'contains': [], 'excludes': []} for c in cases()],
    [{**c, 'prompt': ''} for c in cases()],
    [{**c, 'contains': 'OK'} for c in cases()]])
def test_unmeasurable_or_unbounded_tests_are_refused_before_any_provider_call(value):
    with pytest.raises(ValueError):
        validate_cases(value)


def test_a_baseline_changed_during_inference_does_not_receive_false_evidence():
    first = propose('first')
    adopt(first, evaluate(first, cases(), CONFIG, provider_factory=Fixture)['evidence'])
    second = propose('second')
    adopt(second, evaluate(second, cases('extra'), CONFIG, provider_factory=Fixture)['evidence'])
    third = propose('third')
    changed = threading.Event()
    lock = threading.Lock()
    class Changes(Fixture):
        def complete(self, messages, tools=None):
            with lock:
                if not changed.is_set():
                    store.run('procedures.rollback', {'procedure': 'Example', 'decision': DECISION})
                    changed.set()
            return super().complete(messages, tools)
    result = evaluate(third, cases(), CONFIG, provider_factory=Changes)
    assert result['reason'] == 'stale_baseline'
    assert store.load().candidate(third)['evidence'] is None


def test_unpriced_usage_is_reported_as_unknown_billing():
    candidate = propose('first')
    cfg = replace(CONFIG, prices={})
    evidence = evaluate(candidate, cases(), cfg, provider_factory=Fixture)['evidence']
    assert evidence['measurement']['usage']['usage']['input_tokens'] == 20
    assert evidence['measurement']['usage']['usage_complete'] is False


def test_truncated_model_output_fails_and_keeps_known_attempt_cost():
    class Truncated(Fixture):
        def complete(self, messages, tools=None):
            return Response(text='OK', input_tokens=2, output_tokens=1, model='fixture', finish_reason='length')
    registry = Registry()
    answer = worker_adapter.run(registry, ProviderWorker(CONFIG, Truncated),
                                {'task': 'test', 'instructions': 'first'}, owner='test')
    assert answer['settle']['state'] == 'failed'
    assert answer['settle']['usage_unknown'] is False
    assert 'cut off' in answer['error']
    assert 'output' not in answer


def test_provider_workers_refuse_direct_file_write_claims():
    with pytest.raises(ValueError, match='direct writes'):
        ProviderWorker(CONFIG, Fixture).run({'task': 'write', 'writes': ['secret.md']}, lambda: False)
