"""Bounded fan-out over the existing durable worker driver, with stable result ordering."""
from concurrent.futures import ThreadPoolExecutor
import json
from . import worker_run


def run(registry, assignments, *, context, adapter, owner, deadline, priced, progress):
    # Token/money ceilings cannot admit another request while its predecessor's usage is
    # unknown. Use the same driver serially under those limits, rather than overspending.
    limits = context.read().get('budget', {})
    duplicate = len({json.dumps(a, sort_keys=True) for a in assignments}) != len(assignments)
    width = 1 if duplicate or any(k in limits for k in ('max_tokens', 'max_usd')) else min(4, len(assignments))

    def one(index, assignment):
        progress(index, assignment['task'], 'running')
        result = worker_run.run(registry, [assignment], owner=owner, adapter=adapter,
            deadline=deadline, task=context, priced=priced)
        for key in ('ran', 'shared', 'refused', 'skipped'):
            for row in result[key]:
                if isinstance(row.get('assignment'), dict): row['assignment']['index'] = index
        for row in result['outputs']: row['index'] = index
        state = 'completed' if result['outputs_complete'] else 'interrupted' if result['stopped'] else 'failed'
        progress(index, assignment['task'], state)
        return result

    if width == 1:
        results = [one(i, a) for i, a in enumerate(assignments)]
    else:
        with ThreadPoolExecutor(max_workers=width, thread_name_prefix='integra-helper') as pool:
            pending = [pool.submit(one, i, a) for i, a in enumerate(assignments)]
            results = [future.result() for future in pending]
    merged = {key: [] for key in ('ran', 'shared', 'refused', 'skipped', 'outputs', 'produced', 'unproduced', 'missing_usage')}
    merged.update(stopped=None, usage={key: 0 for key in worker_run.USAGE_KEYS}, usage_complete=True,
                  outputs_complete=True, concurrency=width)
    for result in results:
        for key in ('ran', 'shared', 'refused', 'skipped', 'outputs', 'produced', 'unproduced'):
            merged[key].extend(result[key])
        merged['missing_usage'] = sorted(set(merged['missing_usage'] + result['missing_usage']))
        for key in merged['usage']: merged['usage'][key] += result['usage'][key]
        merged['usage_complete'] &= result['usage_complete']
        merged['outputs_complete'] &= result['outputs_complete']
        merged['stopped'] = merged['stopped'] or result['stopped']
    return merged
