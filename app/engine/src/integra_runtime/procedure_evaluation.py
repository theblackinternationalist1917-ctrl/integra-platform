"""Run reproducible, isolated text tests before recording procedure evidence.

Each test states its request and literal inclusion/exclusion checks. These checks are
not a claim of general model quality. Baseline and candidate get fresh contexts, no
vault tools, a bounded response, and independent worker records. Nothing is adopted.
"""
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from uuid import uuid4

from . import procedures_protocol as store
from . import worker_adapter
from .provider_worker import ProviderWorker
from .workers import Registry
from .providers import create_provider

MAX_CASES = 10


def validate_cases(cases):
    if not isinstance(cases, list) or not 5 <= len(cases) <= MAX_CASES:
        raise ValueError('provide between 5 and 10 test cases')
    clean, names = [], set()
    for index, raw in enumerate(cases):
        if not isinstance(raw, dict):
            raise ValueError('each test must be a record')
        name = raw.get('case', 'Test %d' % (index + 1))
        prompt = raw.get('prompt')
        if not isinstance(name, str) or not name.strip() or len(name) > 100 or name in names:
            raise ValueError('test names must be non-empty and distinct')
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 4096:
            raise ValueError('each test needs a request of at most 4096 characters')
        checks = {}
        for key in ('contains', 'excludes'):
            values = raw.get(key, [])
            if (not isinstance(values, list) or len(values) > 20
                    or any(not isinstance(v, str) or not v.strip() or len(v) > 200 for v in values)):
                raise ValueError('test checks must be lists of up to 20 non-empty phrases')
            checks[key] = [v.strip() for v in values]
        if not any(checks.values()):
            raise ValueError('each test needs at least one required or forbidden phrase')
        names.add(name)
        clean.append({'case': name, 'prompt': prompt, **checks})
    return clean


def evaluate(candidate, cases, config, *, provider_factory=None, cancelled=None):
    cases = validate_cases(cases)
    snapshot = store.load()
    version = snapshot.candidate(candidate)
    if version is None:
        return {'status': 'refused', 'reason': 'unknown_candidate'}
    baseline = snapshot.adopted(version['procedure'])
    baseline_id = baseline['candidate'] if baseline else None
    if baseline_id == candidate:
        return {'status': 'refused', 'reason': 'compared_to_itself'}
    if version['status'] == 'rejected':
        return {'status': 'refused', 'reason': 'not_comparable'}
    scope = (version.get('applicability') or {}).get('scope')
    # The comparison is bounded independently of the assistant's ordinary turn limits.
    config = replace(config, max_output_tokens=min(config.max_output_tokens, 1024),
                     timeout=min(config.timeout, 60))
    adapter = ProviderWorker(config, provider_factory or create_provider)
    registry = Registry(limit=2)
    run_id = uuid4().hex
    owner = 'comparison:' + run_id
    runs, matched = [], []

    def instructions(record):
        if record is None:
            return "Answer the user's request accurately and concisely."
        body = record['body']
        text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
        if len(text) > 16000:
            raise ValueError('procedure instructions exceed the 16000-character test limit')
        return text

    baseline_text, candidate_text = instructions(baseline), instructions(version)

    def arm(case, side, text):
        ident = run_id + ':' + case['case'] + ':' + side
        answer = worker_adapter.run(registry, adapter, {
            'task': ident, 'output': ident, 'scope': [],
            'instructions': text, 'prompt': case['prompt'],
        }, owner=owner, seconds=config.timeout + 1)
        settled = answer.get('settle') or {}
        output = answer.get('output', '')
        ok = (answer.get('reason') == 'done' and settled.get('state') == 'done')
        passed = (ok and all(v.casefold() in output.casefold() for v in case['contains'])
                  and all(v.casefold() not in output.casefold() for v in case['excludes']))
        return {'run': ident, 'outcome': ('pass' if passed else 'fail') if ok else 'error',
                'output': output, 'error': answer.get('error') or (None if ok else answer.get('reason')),
                'usage': settled.get('usage', {}), 'usage_unknown': settled.get('usage_unknown', True)}

    with ThreadPoolExecutor(max_workers=2) as pool:
        for case in cases:
            if cancelled and cancelled():
                return {'status': 'cancelled'}
            left = pool.submit(arm, case, 'baseline', baseline_text)
            right = pool.submit(arm, case, 'candidate', candidate_text)
            a, b = left.result(), right.result()
            runs.append({**case, 'baseline': a, 'candidate': b})
            matched.append({'case': case['case'], 'scope': scope,
                            'baseline': {'run': a['run'], 'outcome': a['outcome']},
                            'candidate': {'run': b['run'], 'outcome': b['outcome']}})
            # A timed-out provider can remain in a daemon thread. Never admit more work over it.
            if registry.summary()['executing']:
                return {'status': 'refused', 'reason': 'worker_still_running', 'runs': runs,
                        'usage': registry.summary()}
    if cancelled and cancelled():
        return {'status': 'cancelled'}
    with store.transaction() as held:
        current = held.adopted(version['procedure'])
        if (current['candidate'] if current else None) != baseline_id:
            return {'status': 'refused', 'reason': 'stale_baseline', 'runs': runs}
        result = held.compare(candidate, matched)
        if result.get('status') == 'compared':
            # Preserve the inputs, outputs, rubric, model and worker usage beside the verdict.
            ident = result['evidence']['evidence']
            measurement = {'model': config.model, 'provider': config.provider,
                           'baseline_instructions': baseline_text, 'candidate_instructions': candidate_text,
                           'runs': runs, 'usage': registry.summary()}
            held._find(candidate)['evidence']['measurement'] = measurement
            result['evidence']['measurement'] = measurement
    return result
