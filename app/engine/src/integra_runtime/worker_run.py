"""Sequential batches use the same admission, cancellation and deadline driver as single workers."""
import hashlib
import json
import math
import time
import uuid
from . import worker_adapter
from .task_context import TaskContext, Refused

USAGE_KEYS = ('input_tokens', 'output_tokens', 'usd')


class RunError(ValueError): pass


def _account(out, about, state, reason=None):
    if about['output'] is None or not str(about['output']).strip(): state = 'unstated'
    row = {'index': about['index'], 'output': about['output'], 'state': state}
    if reason: row['reason'] = reason
    out['outputs'].append(row)
    if state == 'produced':
        if about['output'] not in out['produced']: out['produced'].append(about['output'])
    else:
        out['unproduced'].append(row)
        out['outputs_complete'] = False


class _Adapter:
    def __init__(self, dispatch, deadline, clock, context=None, priced=False):
        self.dispatch, self.deadline, self.clock = dispatch, deadline, clock
        self.context, self.priced = context, priced
        self.empty_output = False

    def run(self, assignment, stop):
        token = uuid.uuid4().hex
        if self.context:
            try: self.context.reserve(token, priced=self.priced)
            except Refused as error:
                try: self.context.finish(error.status if error.status != 'needs_input' else 'incomplete')
                except Refused: pass
                raise
        usage = None
        try:
            value = self.dispatch(assignment, lambda: stop() or (
                self.deadline is not None and self.clock() >= self.deadline))
            usage = value.get('usage') if isinstance(value, dict) else None
            output, usage, revision = worker_adapter._read_result(value)
            self.empty_output = not output.strip()
            if isinstance(value, dict) and value.get('status') == 'failed': raise RunError(value.get('reason') or 'adapter failed')
        except BaseException as error:
            usage = getattr(error, 'usage', None) or usage
            if self.context:
                self.context.receipt(token, usage or {})
                try: self.context.finish('incomplete')
                except Refused: pass
            if isinstance(error, Exception): error.usage = usage
            raise
        if self.context: self.context.receipt(token, usage or {})
        expired = self.deadline is not None and self.clock() >= self.deadline
        if stop() or expired:
            if self.context:
                try: self.context.finish('interrupted')
                except Refused: pass
            if expired:
                error = RunError('Batch deadline reached'); error.usage = usage; error.deadline = True
                raise error
            return {'output': '', 'usage': usage}
        if self.context:
            self.context.check(True)
            self.context.finish('completed', {'output': output, **({'revision': revision} if revision is not None else {})})
        return {'output': output, 'usage': usage, **({'revision': revision} if revision is not None else {})}


def run(registry, assignments, *, owner, adapter, deadline=None, clock=None, depth=0, parent=None,
        task=None, priced=False):
    """Run a bounded batch; optional task context shares its parent's budget and durable receipts.

    Task-bound workers are read-only and their saved results are reused on recovery. A deadline
    bounds coordinator waiting; physical execution keeps its capacity until the adapter exits.
    A request that later finishes still records its usage, including after parent cancellation.
    """
    dispatch = adapter if callable(adapter) else getattr(adapter, 'run', None)
    if not isinstance(owner, str) or not owner.strip() or not callable(dispatch): raise RunError('A batch needs an owner and an adapter')
    if deadline is not None and (type(deadline) not in (int, float) or not math.isfinite(deadline)):
        raise RunError('A deadline is a finite moment on the caller clock')
    if not isinstance(assignments, (list, tuple)) or not assignments:
        raise RunError('a batch needs a non-empty list of assignments')
    for index, item in enumerate(assignments):
        if not isinstance(item, dict): raise RunError(f'assignment {index} is not an object')
        if task and item.get('writes'): raise RunError('Task-bound workers stage private output; direct writes are not supported')
    now = clock or time.time
    out = {'ran': [], 'shared': [], 'refused': [], 'skipped': [], 'stopped': None,
           'usage': {k: 0 for k in USAGE_KEYS}, 'usage_complete': True, 'missing_usage': [],
           'outputs': [], 'produced': [], 'unproduced': [], 'outputs_complete': True}
    for index, item in enumerate(assignments):
        about = {'index': index, 'task': None if item.get('task') is None else str(item['task']),
                 'output': None if item.get('output') is None else str(item['output'])}
        if deadline is not None and now() >= deadline: out['stopped'] = 'deadline'
        if out['stopped']:
            decision = registry.spawn(item, owner=owner, depth=depth, parent=parent)
            if decision['status'] == 'spawned':
                registry.cancel(decision['worker'], owner=owner, reason='The batch ended: ' + out['stopped'])
                out['skipped'].append({'assignment': about, 'worker': decision['worker'], 'reason': out['stopped']})
                _account(out, about, 'skipped', out['stopped'])
            else:
                out['refused'].append(dict(decision, assignment=about))
                _account(out, about, 'refused', decision.get('reason'))
            continue
        context = None
        if task:
            if item.get('writes'): raise RunError('Task-bound workers stage private output; direct writes are not supported')
            digest = hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest()
            context = TaskContext(task.call, task.task_id, prefix=task.prefix)
            try:
                saved = context.begin((task.prefix or 'worker') + ':' + digest[:32], item['task'], digest, kind='worker', spec=item)
                if saved['state'] == 'completed':
                    out['ran'].append({'assignment': about, 'worker': saved['id'], 'state': 'done', 'cached': True, 'output': saved['result']['output']})
                    _account(out, about, 'produced' if str(saved['result']['output']).strip() else 'empty')
                    continue
            except Refused as error:
                out['stopped'] = error.reason
                out['refused'].append({'assignment': about, 'reason': error.reason})
                _account(out, about, 'refused', error.reason)
                continue
        def cancelled():
            if not context: return False
            try: context.check(); return False
            except Refused: return True
        seconds = None if deadline is None else max(0, deadline - now())
        bound = _Adapter(dispatch, deadline, now, context, priced)
        answer = worker_adapter.run(registry, bound, item,
            owner=owner, depth=depth, parent=parent, seconds=seconds, cancel=cancelled)
        if answer['status'] == worker_adapter.NOT_STARTED:
            decision = answer['answer']
            state = 'shared' if decision['status'] == 'deduplicated' else 'refused'
            out[state].append(dict(decision, assignment=about))
            _account(out, about, state, decision.get('reason'))
            continue
        state = registry.get(answer['worker']) or {}
        settled = answer.get('settle') or {}
        row = {'assignment': about, 'worker': answer['worker'], 'state': settled.get('state') or state.get('status', 'unknown')}
        if settled: row['integrated'] = settled.get('integrated')
        if answer['status'] == worker_adapter.CANCELLED:
            row.update(reason='not_live', reason_text='the worker was settled outside this batch')
        elif answer['status'] == worker_adapter.UNRESPONSIVE:
            row.update(reason='deadline', still_running=True); out['stopped'] = 'deadline'
        elif row['state'] == 'failed':
            row.update(reason='adapter_failed' if answer.get('error') else answer.get('reason'),
                       reason_text=answer.get('error') or answer.get('reason_text') or settled.get('reason_text'))
        if 'output' in answer: row['output'] = answer['output']
        out['ran'].append(row)
        produced = row['state'] == 'done' and answer['status'] not in (worker_adapter.CANCELLED, worker_adapter.UNRESPONSIVE)
        empty = bound.empty_output and answer['status'] == worker_adapter.RAN
        _account(out, about, 'empty' if empty else 'produced' if produced else 'failed' if row['state'] == 'failed' else 'unsettled',
                 'no_output' if empty else row.get('reason'))
        usage = settled.get('usage') if settled else state.get('usage')
        complete = not (settled.get('usage_unknown', state.get('usage_unknown', True)))
        if not isinstance(usage, dict): usage = {}; complete = False
        for k in USAGE_KEYS:
            if k in usage: out['usage'][k] += usage[k]
            elif k not in out['missing_usage']: out['missing_usage'].append(k)
        out['usage_complete'] = out['usage_complete'] and complete and all(k in usage for k in USAGE_KEYS)
        if deadline is not None and now() >= deadline: out['stopped'] = 'deadline'
    return out
