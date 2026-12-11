"""Child assignments and exactly-once request receipts in the host's canonical task journal."""
import copy
import json
import math

KINDS = ('child.begin', 'child.state', 'child.request', 'child.receipt', 'child.abandon', 'child.root_state')
STATES = ('running', 'completed', 'failed', 'interrupted', 'cancelled', 'budget_exhausted', 'incomplete')
CAPABILITIES = {'vault.read', 'search_web', 'fetch_url', 'private_draft'}


def usage():
    return {'requests': 0, 'input_tokens': 0, 'output_tokens': 0, 'usd_known': 0.0,
            'cost_complete': True, 'tokens_complete': True}


def text(value, limit=200):
    if not isinstance(value, str) or not value.strip() or len(value) > limit: raise ValueError('Invalid child assignment field')
    return value


def budget(value):
    if not isinstance(value, dict): raise ValueError('Invalid child budget')
    for k, v in value.items():
        if k not in ('max_requests', 'max_tokens', 'max_usd') or type(v) not in (int, float) or not math.isfinite(v) or v <= 0:
            raise ValueError('Invalid child budget')
    return dict(value)


def limit(record, limits):
    spent = record['usage']
    if 'max_usd' in limits and not spent.get('cost_complete', True): return 'unknown_cost'
    if 'max_tokens' in limits and not spent.get('tokens_complete', True): return 'unknown_tokens'
    amounts = {'max_requests': spent['requests'], 'max_tokens': spent['input_tokens'] + spent['output_tokens'], 'max_usd': spent['usd_known']}
    if any(amounts[k] >= v for k, v in limits.items()): return 'budget_exhausted'
    return None


def apply(record, entry, at):
    kind = entry['type']
    if kind not in KINDS: raise ValueError('Unknown child entry')
    if kind == 'child.root_state':
        state = entry.get('state')
        if state not in STATES: raise ValueError('Invalid child root state')
        if 'budget' in entry: record['budget'] = budget(entry['budget'])
        if state == 'cancelled':
            record['desired'] = 'cancel'; cancel(record, at)
        required = entry.get('required_children', list(record.get('children', {})))
        if not isinstance(required, list) or any(k not in record.get('children', {}) for k in required): raise ValueError('Invalid required children')
        if state == 'completed' and any(record['children'][k]['state'] != 'completed' for k in required):
            return {'refused': 'unfinished_children'}
        record['state'] = 'cancelled' if record['desired'] == 'cancel' else state
        for assignment in record['assignments']:
            if assignment['id'] == entry.get('assignment'):
                assignment['status'] = record['state']
                assignment['ended'] = None if record['state'] == 'running' else at
        return {'ok': True}
    ident = text(entry.get('child_id'))
    children = record.setdefault('children', {})
    child = children.get(ident)
    if kind == 'child.begin':
        if record['desired'] == 'cancel' or record['state'] == 'cancelled': return {'refused': 'cancelled'}
        scope = entry.get('capabilities', [])
        if not isinstance(scope, list) or any(k not in CAPABILITIES for k in scope): raise ValueError('Child capability exceeds read-only scope')
        spec = entry.get('spec')
        if spec is not None and (not isinstance(spec, dict) or len(json.dumps(spec).encode()) > 128000): raise ValueError('Invalid helper input')
        binding = text(entry.get('binding'), 256)
        limits = budget(entry.get('budget', {}))
        if child:
            if child['binding'] != binding or child['capabilities'] != scope: raise ValueError('Child assignment identity changed')
            if child['state'] == 'completed': return {'ok': True, 'child': copy.deepcopy(child)}
            if any(r['state'] == 'reserved' for r in child['requests'].values()): return {'refused': 'in_flight'}
            child.update(state='running', budget=limits, updated=at)
        else:
            if len(children) >= 200: raise ValueError('Too many child assignments')
            child = {'id': ident, 'binding': binding, 'kind': text(entry.get('kind'), 50),
                     'objective': text(entry.get('objective'), 4000), 'capabilities': scope,
                     'state': 'running', 'budget': limits, 'requests': {}, 'usage': usage(), 'created': at, 'updated': at}
            if spec is not None: child['spec'] = copy.deepcopy(spec)
            children[ident] = child
        return {'ok': True, 'child': copy.deepcopy(child)}
    if not child: raise ValueError('Unknown child assignment')
    if kind == 'child.state':
        state = entry.get('state')
        if state not in STATES: raise ValueError('Invalid child state')
        if record['desired'] == 'cancel' or child['state'] == 'cancelled': return {'refused': 'cancelled'}
        if child['state'] == 'completed': return {'ok': True, 'child': copy.deepcopy(child)}
        if state == 'completed':
            result = entry.get('result')
            if not isinstance(result, dict) or len(json.dumps(result).encode()) > 64000: raise ValueError('Invalid child result')
            if any(r['state'] == 'reserved' for r in child['requests'].values()): return {'refused': 'in_flight'}
            child['result'] = copy.deepcopy(result)
        child.update(state=state, updated=at)
        return {'ok': True, 'child': copy.deepcopy(child)}
    token = text(entry.get('request_id'))
    requests = child['requests']; found = requests.get(token)
    if kind == 'child.request':
        if record['desired'] == 'cancel' or child['state'] != 'running': return {'refused': 'cancelled'}
        if found: return {'refused': 'already_reserved'}
        for subject, limits in ((record, record.get('budget', {})), (child, child['budget'])):
            if 'max_usd' in limits and entry.get('priced_model') is not True: return {'refused': 'unknown_cost'}
            reason = limit(subject, limits)
            if reason: return {'refused': reason}
            if ('max_usd' in limits or 'max_tokens' in limits) and any(r['state'] == 'reserved' for c in children.values() for r in c['requests'].values()):
                return {'refused': 'pending_usage'}
        if len(requests) >= 2048: raise ValueError('Too many child requests')
        requests[token] = {'state': 'reserved', 'at': at}
        for subject in (record, child): subject['usage']['requests'] += 1
        return {'ok': True}
    if not found: raise ValueError('Unknown child request')
    if found['state'] == 'received': return {'ok': True, 'duplicate': True}
    if kind == 'child.abandon':
        if found['state'] != 'reserved': return {'ok': True}
        known = entry.get('not_dispatched') is True
        found.update(state='not_started' if known else 'unknown', ended=at)
        for subject in (record, child):
            if known: subject['usage']['requests'] -= 1
            else: subject['usage'].update(cost_complete=False, tokens_complete=False)
        return {'ok': True}
    if kind != 'child.receipt': raise ValueError('Unknown child entry')
    if found['state'] == 'not_started': raise ValueError('A non-dispatched request cannot have a receipt')
    row = entry.get('usage')
    if not isinstance(row, dict): raise ValueError('Invalid child request receipt')
    def number(k):
        v = row.get(k)
        return v if type(v) in (int, float) and math.isfinite(v) and v >= 0 else None
    measured = {k: number(k) for k in ('input_tokens', 'output_tokens', 'usd')}
    found.update(state='received', ended=at, usage=measured)
    for subject in (record, child):
        spent = subject['usage']
        for k in ('input_tokens', 'output_tokens'): spent[k] += int(measured[k] or 0)
        spent['usd_known'] = round(spent['usd_known'] + (measured['usd'] or 0), 6)
        spent['cost_complete'] = spent.get('cost_complete', True) and measured['usd'] is not None
        spent['tokens_complete'] = spent.get('tokens_complete', True) and all(measured[k] is not None for k in ('input_tokens', 'output_tokens'))
    return {'ok': True}


def cancel(record, at):
    for child in record.get('children', {}).values():
        if child['state'] not in ('completed', 'failed', 'cancelled'):
            child.update(state='cancelled', updated=at)


def project(record):
    if record is None: return None
    pending = sum(r['state'] == 'reserved' for c in record.get('children', {}).values() for r in c['requests'].values())
    if pending:
        record['usage'].update(in_flight=pending, cost_complete=False, tokens_complete=False)
    return record
