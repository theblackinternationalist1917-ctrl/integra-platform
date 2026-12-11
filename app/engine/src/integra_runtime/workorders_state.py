"""Bounded sequential research assignments. Private drafts are separate from canonical notes."""
import copy
import hashlib
import json
import re

ID = re.compile(r'^[a-zA-Z0-9_-]{1,64}$')
MAX_ORDERS = 20
MAX_SOURCE = 8000


def text(value, label, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f'{label} must contain 1–{limit} characters')
    return value.strip()


def identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value): raise ValueError('Invalid workflow or assignment id')
    return value


def path_of(value):
    value = text(value, 'Source path', 400)
    if value.startswith('/') or '\\' in value or ':' in value or any(p in ('', '.', '..') for p in value.split('/')):
        raise ValueError('Sources must be relative vault paths')
    return value


def digest(value): return hashlib.sha256(value.encode()).hexdigest()


def budget_of(value):
    if not isinstance(value, dict): raise ValueError('Budget must be an object')
    out = {}
    for key, amount in value.items():
        if key not in ('max_requests', 'max_tokens', 'max_usd') or type(amount) not in (int, float) or not 0 < amount < 1e9:
            raise ValueError('Use positive finite explicit request, token or dollar limits')
        if key != 'max_usd' and int(amount) != amount: raise ValueError('Request and token limits must be integers')
        out[key] = amount
    return out


def definition(value):
    if not isinstance(value, dict): raise ValueError('Give a workflow definition')
    objective = text(value.get('objective'), 'Objective', 8000)
    adaptations = value.get('max_adaptations', 3)
    if type(adaptations) is not int or not 0 <= adaptations <= 5:
        raise ValueError('Adaptation limit must be 0–5')
    raw = value.get('orders')
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_ORDERS: raise ValueError('Give 1–20 work orders')
    orders, seen = [], set()
    for order in raw:
        if not isinstance(order, dict): raise ValueError('Invalid work order')
        key = identifier(order.get('id'))
        if key in seen: raise ValueError('Duplicate work order id')
        seen.add(key)
        inputs, deps = order.get('inputs'), order.get('depends_on', [])
        if not isinstance(inputs, list) or not 0 <= len(inputs) <= 12: raise ValueError('Each order supports 0–12 optional vault source paths')
        inputs = [path_of(p) for p in inputs]
        if len(set(inputs)) != len(inputs): raise ValueError('Duplicate source path')
        if not isinstance(deps, list) or len(deps) > MAX_ORDERS: raise ValueError('Invalid dependencies')
        deps = list(dict.fromkeys(identifier(d) for d in deps))
        repairs = order.get('max_repairs', 1)
        if type(repairs) is not int or not 0 <= repairs <= 3: raise ValueError('Repair limit must be 0–3')
        if order.get('skills'): raise ValueError('This research backend cannot load skills; use the checked assistant skill path')
        if not isinstance(order.get('criteria'), dict): raise ValueError('Give observable draft completion criteria')
        orders.append({'id': key, 'question': text(order.get('question'), 'Assignment question', 4000),
            'rationale': text(order.get('rationale'), 'Assignment rationale', 2000), 'inputs': inputs,
            'depends_on': deps, 'criteria': {'artifact': text((order.get('criteria') or {}).get('artifact'), 'Required draft name', 120),
                'source_coverage': 'all'}, 'capabilities': ['vault.read', 'search_web', 'fetch_url', 'private_draft'], 'skills': [],
            'max_repairs': repairs, 'repairs': 0, 'attempts': 0, 'version': 1, 'state': 'queued', 'result': None, 'errors': []})
    edges = {o['id']: o['depends_on'] for o in orders}
    visited = set()
    def visit(key, trail):
        if key not in edges: raise ValueError('Unknown assignment dependency')
        if key in trail: raise ValueError('Assignment dependency cycle')
        if key in visited: return
        for dep in edges[key]: visit(dep, trail | {key})
        visited.add(key)
    for key in edges: visit(key, set())
    if len({p for o in orders for p in o['inputs']}) > 12: raise ValueError('A workflow supports at most 12 distinct sources')
    return {'objective': objective, 'orders': orders, 'budget': budget_of(value.get('budget', {})),
            'max_adaptations': adaptations}


def new_record(key, spec, sources):
    return {'schema': 1, 'id': identifier(key), 'revision': 0, **definition(spec), 'sources': sources,
        'state': 'queued', 'desired': 'run', 'active': None, 'decisions': [], 'adaptations': 0,
        'usage': {'requests': 0, 'input_tokens': 0, 'output_tokens': 0, 'usd_known': 0.0,
                  'cost_complete': True, 'tokens_complete': True, 'in_flight': []}, 'error': None}


def check_result(value, order, sources, web_versions=None):
    if not isinstance(value, dict): raise ValueError('Worker must return a JSON object')
    disposition = value.get('decision')
    if disposition not in ('complete', 'ask', 'stop', 'escalate', 'gather', 'validate'): raise ValueError('Unknown worker decision')
    reason = text(value.get('reason'), 'Decision basis', 2000)
    uncertainties = value.get('uncertainties', [])
    if not isinstance(uncertainties, list) or len(uncertainties) > 12: raise ValueError('Invalid uncertainty list')
    uncertainties = [text(u, 'Uncertainty', 1000) for u in uncertainties]
    if disposition in ('gather', 'validate'):
        followup = value.get('followup')
        allowed = {'question', 'rationale', 'inputs', 'criteria'}
        if not isinstance(followup, dict) or set(followup) - allowed:
            raise ValueError('Follow-up needs a question, rationale, assigned sources and draft criteria only')
        shaped = definition({'objective': order['question'], 'orders': [{'id': 'followup', **followup}]})['orders'][0]
        if not set(shaped['inputs']) <= set(order['inputs']):
            raise ValueError('Follow-up sources exceed assigned scope')
        return {'decision': disposition, 'reason': reason, 'uncertainties': uncertainties,
                'artifact': None, 'followup': shaped}
    if disposition != 'complete':
        return {'decision': disposition, 'reason': reason, 'uncertainties': uncertainties, 'artifact': None}
    artifact = value.get('artifact')
    if not isinstance(artifact, dict) or artifact.get('name') != order['criteria']['artifact']:
        raise ValueError('The required draft was not returned')
    content = text(artifact.get('content'), 'Draft content', 16000)
    evidence, covered = [], set()
    rows = value.get('evidence')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 24: raise ValueError('Give source evidence for the draft')
    for row in rows:
        if not isinstance(row, dict) or (row.get('path') not in order['inputs'] and sources.get(row.get('path'), {}).get('kind') != 'web'): raise ValueError('Evidence is outside this assignment')
        source = sources[row['path']]
        if source.get('kind') == 'web' and row.get('revision') != source['revision']:
            source = (web_versions or {}).get(row['path'], {}).get(row.get('revision'), source)
        quote = text(row.get('quote'), 'Source quote', 1000)
        if row.get('revision') != source['revision'] or quote not in source['content']:
            raise ValueError('Evidence quote or source revision does not match')
        covered.add(row['path']); evidence.append({'path': row['path'], 'revision': source['revision'], 'quote': quote})
    if not set(order['inputs']) <= covered: raise ValueError('Evidence must cover every assigned source')
    return {'decision': disposition, 'reason': reason, 'uncertainties': uncertainties,
        'artifact': {'name': artifact['name'], 'content': content}, 'evidence': evidence,
        'checks': {'artifact_present': True, 'source_quotes_match': True, 'semantic_support_verified': False},
        'confirmed_actions': []}


def control(record, action, reason, change=None):
    result = copy.deepcopy(record)
    reason = text(reason, 'Steering reason', 2000)
    if action in ('pause', 'cancel'):
        result['desired'] = action; result['state'] = 'paused' if action == 'pause' else 'cancelled'
    elif action == 'revise':
        if record['desired'] == 'cancel': raise ValueError('Start a new workflow after cancellation')
        order = next((o for o in result['orders'] if o['id'] == (change or {}).get('order_id')), None)
        if not order or order['state'] == 'completed': raise ValueError('Revise an unfinished assignment')
        order.update(question=text(change.get('question'), 'Assignment question', 4000), version=order['version'] + 1,
                     state='queued', result=None, repairs=0)
        result.update(desired='pause', state='paused', active=None)
    elif action == 'budget': result['budget'] = budget_of(change or {})
    else: raise ValueError('Unknown workflow control')
    result['decisions'] = (result['decisions'] + [{'action': action, 'reason': reason}])[-100:]
    return result
