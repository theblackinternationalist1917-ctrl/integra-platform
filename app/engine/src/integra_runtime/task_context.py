"""Execution context backed by the host task journal; no second task store."""
import hashlib
import json
import threading
import time
from . import task_children as children

LIVE = set()
LOCK = threading.RLock()


class Refused(RuntimeError):
    def __init__(self, reason):
        super().__init__('Task assignment refused: ' + reason.replace('_', ' '))
        self.reason = reason
        self.status = ('cancelled' if reason == 'cancelled' else 'budget_exhausted' if reason == 'budget_exhausted'
                       else 'needs_input' if reason in ('unknown_cost', 'unknown_tokens') else 'interrupted')


class TaskContext:
    def __init__(self, call, task_id, *, prefix='', owns_task=False):
        self.call, self.task_id, self.prefix, self.owns_task = call, task_id, prefix, owns_task
        self.child_id = None
        self.last_check = 0

    def read(self):
        record = self.call('task.read', {'task_id': self.task_id}).get('task')
        if not record: raise ValueError('Parent task not found')
        return record

    def journal(self, event_type, **fields):
        reply = self.call('task.journal', {'task_id': self.task_id, 'entry': {'type': event_type,
            **({'child_id': self.child_id} if self.child_id else {}), **fields}})
        if reply.get('refused'): raise Refused(reply['refused'])
        return reply

    def check(self, force=False):
        if not force and time.monotonic() - self.last_check < .2: return
        record = self.read(); self.last_check = time.monotonic()
        child = record.get('children', {}).get(self.child_id)
        if record['desired'] == 'cancel' or record['state'] == 'cancelled' or child and child['state'] == 'cancelled':
            raise Refused('cancelled')

    def begin(self, ident, objective, binding, *, kind='research', capabilities=None, budget=None, spec=None):
        self.child_id = ident
        self.check(True)
        old = self.read().get('children', {}).get(ident, {})
        for token, request in old.get('requests', {}).items():
            if request['state'] == 'reserved':
                with LOCK: active = (self.task_id, token) in LIVE
                if active: raise Refused('in_flight')
                self.journal('child.abandon', request_id=token)
        return self.journal('child.begin', kind=kind, objective=objective, binding=binding,
            capabilities=capabilities or ['private_draft'], budget=budget or {},
            **({'spec': spec} if spec is not None else {}))['child']

    def reserve(self, token, *, priced=False):
        self.check(True)
        self.journal('child.request', request_id=token, priced_model=priced)
        with LOCK: LIVE.add((self.task_id, token))

    def receipt(self, token, row):
        values = {k: row.get(k) for k in ('input_tokens', 'output_tokens', 'usd')}
        if row.get('ok') is False or row.get('tokens_complete') is False:
            values['input_tokens'] = values['output_tokens'] = None
        try: self.journal('child.receipt', request_id=token, usage=values)
        finally:
            with LOCK: LIVE.discard((self.task_id, token))

    def abandon(self, token, *, not_dispatched=False):
        try: self.journal('child.abandon', request_id=token, not_dispatched=not_dispatched)
        finally:
            with LOCK: LIVE.discard((self.task_id, token))

    def finish(self, state, result=None):
        return self.journal('child.state', state=state, **({'result': result} if result is not None else {}))

    def root_state(self, state, budget=None, required=None):
        if self.owns_task:
            return self.journal('child.root_state', state=state, assignment=self.prefix,
                                **({'budget': budget} if budget is not None else {}),
                                **({'required_children': required} if required is not None else {}))

    def projection(self):
        out = {**children.usage(), 'in_flight': []}
        for child in self.read().get('children', {}).values():
            if not child['id'].startswith(self.prefix + ':'): continue
            for k in ('requests', 'input_tokens', 'output_tokens', 'usd_known'): out[k] += child['usage'][k]
            for k in ('cost_complete', 'tokens_complete'): out[k] = out[k] and child['usage'].get(k, True)
            out['in_flight'] += [k for k, r in child['requests'].items() if r['state'] == 'reserved']
        return out


def research(journal, record):
    if not record.get('task_id'): return None
    if 'task.children' not in journal.session.capabilities: raise ValueError('This host cannot resume task-linked research')
    task_id = record['task_id']
    if not isinstance(task_id, str) or not 1 <= len(task_id) <= 64: raise ValueError('Invalid parent task identity')
    root = journal.call('task.read', {'task_id': task_id}).get('task')
    own = record.get('owns_task') is True
    if not root:
        if not own: raise ValueError('Parent task not found')
        journal.call('task.journal', {'task_id': task_id, 'entry': {'type': 'begin',
            'objective': record['objective'], 'request': record['objective'], 'assignment': record['id'],
            'session': journal.session.id, 'budget': record['budget'], 'criteria': {'workflow_id': record['id']}}})
    elif own and (root.get('criteria') or {}).get('workflow_id') != record['id']:
        raise ValueError('Research task identity belongs to another request')
    return TaskContext(journal.call, task_id, prefix=record['id'], owns_task=own)


def binding(order):
    return hashlib.sha256(json.dumps({k: order[k] for k in ('id', 'version', 'question', 'inputs', 'criteria')}, sort_keys=True).encode()).hexdigest()
