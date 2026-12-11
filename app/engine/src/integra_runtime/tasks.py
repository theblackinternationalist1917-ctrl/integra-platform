"""Durable tasks: work that outlives the engine session that started it.

A task is the person's request with its explicit completion criteria and budget, the turns that
worked on it (assignments), and a journal of every side effect: the intent is recorded before the
effect is dispatched, the outcome and its evidence after. The host owns the record (in the GUI, main
process, `src/main/tasks.js`); the engine reaches it with two host requests, `task.read` and
`task.journal`, so engine sessions, conversations and crashes come and go while the task stays.

After a crash an intent may have no outcome. Then the actual state decides, not a guess: a note
holding the intended text was written, a note still holding the text the write was made against was
not, anything else is unknown and said so. A command or a host service that left no outcome stays
unknown: nothing here pretends to exactly-once execution of arbitrary effects.

`TaskStore` is the reference store for Python hosts (tests, benches): the same journal rules as the
GUI's, in one file per vault. A deployment has one canonical store, the host's.
"""
from __future__ import annotations
import copy
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
import time

from .execution import Cancelled
from . import change_sets, metering, task_children

SCHEMA = 2
#: Record states. `budget_exhausted` and `incomplete` are never `completed`.
STATES = ('running', 'waiting_for_review', 'interrupted', 'completed', 'incomplete',
          'budget_exhausted', 'cancelled', 'failed')
ENTRIES = ('begin', 'intent', 'outcome', 'state', 'usage', 'proposal', 'decision', 'approval', 'steer', 'plan', 'limits') + task_children.KINDS
#: What a resumed turn is told at most: a record is evidence, not a transcript.
SHOWN_ACTIONS = 40


class BudgetExhausted(RuntimeError):
    pass


def now_ms():
    return int(time.time() * 1000)


def op_id(task_id, kind, intent):
    """The same effect in the same task is the same operation, whichever turn asks for it."""
    material = json.dumps([task_id, kind, intent], sort_keys=True)
    return hashlib.sha256(material.encode()).hexdigest()[:24]


# --- the journal: the rules every store applies (tasks.js mirrors them) -------------------------

def new_record(task_id, entry, at):
    return {'schema': SCHEMA, 'id': task_id, 'objective': str(entry.get('objective', ''))[:24000],
            'criteria': entry.get('criteria') or {}, 'budget': entry.get('budget') or {},
            'state': 'running', 'desired': 'run', 'assignments': [], 'actions': [],
            'usage': {'requests': 0, 'input_tokens': 0, 'output_tokens': 0, 'usd_known': 0.0, 'cost_complete': True},
            'created': at, 'updated': at}


def apply_entry(record, task_id, entry, at):
    """One journal entry applied to a record (None before `begin`). Returns (record, reply).
    An intent for a cancelled assignment is refused: cancellation fences new dispatches."""
    kind = entry.get('type')
    if kind not in ENTRIES: raise ValueError('Unknown task entry')
    if record is None:
        if kind != 'begin': raise ValueError('Unknown task')
        record = new_record(task_id, entry, at)
    if kind in task_children.KINDS:
        reply = task_children.apply(record, entry, at)
        record['updated'] = at
        return record, reply
    assignment = entry.get('assignment')
    found = next((a for a in record['assignments'] if a['id'] == assignment), None)
    if kind == 'begin':
        if found is None:
            record['assignments'].append({'id': assignment, 'session': entry.get('session'), 'request': str(entry.get('request', ''))[:2000],
                                          'started': at, 'ended': None, 'status': 'running'})
        record['state'] = 'running'; record['desired'] = 'run'
    elif kind == 'intent':
        if found is None or found['status'] == 'cancelled' or record['desired'] == 'cancel':
            record['updated'] = at
            return record, {'refused': 'cancelled'}
        action = next((a for a in record['actions'] if a['op_id'] == entry['op_id']), None)
        if action is None:
            record['actions'].append({'op_id': entry['op_id'], 'assignment': assignment, 'kind': entry['kind'],
                                      'intent': entry.get('intent') or {}, 'at': at, 'outcome': None})
    elif kind == 'outcome':
        action = next((a for a in record['actions'] if a['op_id'] == entry.get('op_id')), None)
        if action is None: raise ValueError('Unknown operation')
        action['outcome'] = {**(entry.get('outcome') or {}), 'at': at}
        if action['kind'] == 'vault.apply' and action['outcome'].get('status') == 'applied':
            path = action.get('intent', {}).get('path')
            record['unresolved_reviews'] = [p for p in record.get('unresolved_reviews', []) if p != path]
    elif kind == 'state':
        if entry.get('state') not in STATES: raise ValueError('Unknown task state')
        record['state'] = entry['state']
        if entry['state'] == 'completed' and any(row['id'] not in entry.get('steering_seen', []) for row in record.get('steering', [])):
            record['state'] = 'incomplete'
        if found is not None and found['status'] == 'running':
            found['status'] = record['state']; found['ended'] = at
        if 'missing' in entry: record['missing'] = list(entry['missing'])[:200]
    elif kind == 'proposal':
        change_sets.record_proposal(record, entry['proposal_id'], entry['proposal'])
        proposals = record.setdefault('proposals', {})
        proposal = entry['proposal']
        for ident, old in list(proposals.items()):
            if old['path'] == proposal['path']: del proposals[ident]
        proposals[entry['proposal_id']] = proposal
    elif kind == 'decision':
        change_sets.record_decision(record, entry['proposal_id'], entry['status'])
        proposal = record.setdefault('proposals', {}).pop(entry['proposal_id'], None)
        if proposal:
            unresolved = record.setdefault('unresolved_reviews', [])
            path = proposal['path']
            if path in unresolved: unresolved.remove(path)
            if entry['status'] in ('rejected', 'refused'): unresolved.append(path)
        record.setdefault('decisions', {})[entry['proposal_id']] = entry['status']
    elif kind == 'approval':
        record.setdefault('approvals', {})[entry['binding']] = entry.get('approved') is True
    elif kind == 'limits':
        limits = task_children.budget(entry.get('budget'))
        if record['desired'] != 'run': raise ValueError('This task was cancelled')
        for key, value in limits.items():
            if key not in record['budget'] or entry.get('extend') is True: record['budget'][key] = value
        if 'max_requests' in limits and not record.get('request_chunk'): record['request_chunk'] = limits['max_requests']
    elif kind == 'plan':
        steps = entry.get('steps')
        if not isinstance(steps, list) or len(steps) > 12 or any(not isinstance(s, dict) or set(s) != {'title', 'state'} or not isinstance(s['title'], str) or not 1 <= len(s['title'].strip()) <= 300 or s['state'] not in ('pending', 'running', 'completed', 'blocked') for s in steps): raise ValueError('Invalid task plan')
        if record['desired'] != 'run' or record['state'] != 'running': raise ValueError('This task is not running')
        record['plan'] = copy.deepcopy(steps)
    elif kind == 'steer':
        message = entry.get('message')
        if not isinstance(message, str) or not message.strip() or len(message) > 4000: raise ValueError('Give steering text of 1–4000 characters')
        if record['desired'] != 'run' or record['state'] != 'running': raise ValueError('This task is not running')
        if len(record.get('steering', [])) >= 20: raise ValueError('This task has reached its limit of 20 directions')
        record['steering'] = (record.get('steering', []) + [{'id': entry['id'], 'message': message.strip(), 'at': at}])[-20:]
    elif kind == 'usage':
        usage = record['usage']
        if entry.get('tokens_complete') is False: usage['tokens_complete'] = False
        for key in ('requests', 'input_tokens', 'output_tokens'):
            usage[key] += int(entry.get(key) or 0)
        usage['usd_known'] = round(usage['usd_known'] + float(entry.get('usd_known') or 0), 6)
        usage['cost_complete'] = usage['cost_complete'] and entry.get('cost_complete') is True
    record['updated'] = at
    return record, {'ok': True}


def cancel(record, assignment, at):
    """The host's fence: the assignment and the task stop accepting new intents."""
    record['desired'] = 'cancel'
    task_children.cancel(record, at)
    for a in record['assignments']:
        if a['id'] == assignment or assignment is None:
            if a['status'] == 'running': a['status'] = 'cancelled'; a['ended'] = at
    record['updated'] = at
    return record


def interrupt(record, at):
    """A record left `running` by a process that is gone: its outcome-less intents await reconciling."""
    if record['state'] in ('running',):
        record['state'] = 'interrupted'
        for a in record['assignments']:
            if a['status'] == 'running': a['status'] = 'interrupted'; a['ended'] = at
        record['updated'] = at
    return record


def migrate(data):
    """Stores carry `schema`; a newer one than this code knows is refused rather than rewritten."""
    if not isinstance(data, dict) or not isinstance(data.get('tasks'), dict): return {'schema': SCHEMA, 'tasks': {}}
    if data.get('schema', 0) > SCHEMA: raise ValueError('The task store was written by a newer Integra')
    data['schema'] = SCHEMA
    return data


class TaskStore:
    """One vault's tasks in one JSON file, written durably (flushed temporary file, then renamed)."""

    def __init__(self, path):
        self.path = Path(path); self.lock = threading.Lock()
        self.data = self._load()
        for record in self.data['tasks'].values(): interrupt(record, now_ms())   # nothing runs at start
        if self.data['tasks']: self._save()

    def _load(self):
        try: return migrate(json.loads(self.path.read_text()))
        except FileNotFoundError: return {'schema': SCHEMA, 'tasks': {}}

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp(dir=self.path.parent, prefix=self.path.name + '.', suffix='.tmp')
        try:
            with os.fdopen(fd, 'w') as file:
                json.dump(self.data, file); file.flush(); os.fsync(file.fileno())
            os.replace(temp, self.path)
        finally:
            if os.path.exists(temp): os.unlink(temp)

    def read(self, task_id):
        with self.lock: return task_children.project(copy.deepcopy(self.data['tasks'].get(task_id)))

    def list(self):
        with self.lock: return [copy.deepcopy(r) for r in self.data['tasks'].values()]

    def journal(self, task_id, entry):
        with self.lock:
            record, reply = apply_entry(copy.deepcopy(self.data['tasks'].get(task_id)), task_id, entry, now_ms())
            previous = self.data
            self.data = {**previous, 'tasks': {**previous['tasks'], task_id: record}}
            try: self._save()
            except BaseException:
                self.data = previous
                raise
            return reply

    def cancel(self, task_id, assignment=None):
        with self.lock:
            if task_id in self.data['tasks']:
                previous = self.data
                record = cancel(copy.deepcopy(previous['tasks'][task_id]), assignment, now_ms())
                self.data = {**previous, 'tasks': {**previous['tasks'], task_id: record}}
                try: self._save()
                except BaseException:
                    self.data = previous
                    raise

    def handle(self, name, args):
        """The two host requests, for a Python host to delegate to."""
        if name == 'task.read': return {'task': self.read(args['task_id'])}
        if name == 'task.journal': return self.journal(args['task_id'], args['entry'])
        raise ValueError('Unsupported task operation: ' + name)


# --- reconciliation: inspect actual state before repeating anything ------------------------------

def reconcile(action, read):
    """The outcome an outcome-less intent actually had, from the vault as it is now (`read(path)` →
    host record with exists/revision). None for nothing to decide."""
    if action.get('outcome'): return None
    intent = action.get('intent') or {}
    if action['kind'] != 'vault.apply':
        return {'status': 'unknown', 'reconciled': True,
                'evidence': 'No outcome was recorded and its effect cannot be read back; it may or may not have happened.'}
    try:
        note = read(intent['path'])
        if intent.get('move_to'):
            moved = read(intent['move_to'])
            if moved.get('exists') and moved.get('revision') == intent['new_hash'] and not note.get('exists'):
                return {'status': 'applied', 'reconciled': True, 'evidence': {'path': intent['move_to'], 'revision': moved['revision']}}
            if note.get('exists') and note.get('revision') == intent['old_hash'] and not moved.get('exists'):
                return {'status': 'not_applied', 'reconciled': True, 'evidence': {'path': intent['path'], 'revision': note['revision']}}
        elif intent.get('remove'):
            if not note.get('exists'):
                return {'status': 'applied', 'reconciled': True, 'evidence': {'path': intent['path'], 'exists': False}}
            if note.get('revision') == intent['old_hash']:
                return {'status': 'not_applied', 'reconciled': True, 'evidence': {'path': intent['path'], 'revision': note['revision']}}
        else:
            if note.get('exists') and note.get('revision') == intent['new_hash']:
                return {'status': 'applied', 'reconciled': True, 'evidence': {'path': intent['path'], 'revision': note['revision']}}
            if bool(note.get('exists')) == bool(intent.get('exists')) and (not note.get('exists') or note.get('revision') == intent['old_hash']):
                return {'status': 'not_applied', 'reconciled': True, 'evidence': {'path': intent['path'], 'revision': note.get('revision')}}
        return {'status': 'unknown', 'reconciled': True,
                'evidence': {'path': intent['path'], 'revision': note.get('revision'),
                             'note': 'The note holds neither the intended text nor the text the write was made against: someone else changed it.'}}
    except (Cancelled, TimeoutError): raise
    except Exception as exc:
        return {'status': 'unknown', 'reconciled': True, 'evidence': f'Could not read it back: {exc}'}


def describe(action):
    intent = action.get('intent') or {}
    if action['kind'] == 'vault.apply':
        what = ('remove ' + intent['path'] if intent.get('remove') else f"move {intent['path']} to {intent['move_to']}"
                if intent.get('move_to') else ('create ' if not intent.get('exists') else 'write ') + intent['path'])
    elif action['kind'] == 'shell': what = 'run `' + str(intent.get('command', ''))[:200] + '`'
    else: what = action['kind'] + ' ' + json.dumps(intent, sort_keys=True)[:200]
    return what


def artifacts(record):
    """Paths this task wrote and confirmed, with the text hash each was left at."""
    out = {}
    for action in record.get('actions', []):
        intent, outcome = action.get('intent') or {}, action.get('outcome') or {}
        if action['kind'] != 'vault.apply' or outcome.get('status') != 'applied': continue
        if intent.get('remove'): out.pop(intent['path'], None)
        elif intent.get('move_to'): out.pop(intent['path'], None); out[intent['move_to']] = intent['new_hash']
        else: out[intent['path']] = intent['new_hash']
    return out


def missing(record, read):
    """Required outputs (`criteria.artifacts`) not confirmed written by this task and present now."""
    made, out = artifacts(record), []
    for path in (record.get('criteria') or {}).get('artifacts') or []:
        if path not in made: out.append(path); continue
        try: note = read(path)
        except (Cancelled, TimeoutError): raise
        except Exception: out.append(path); continue
        if not note.get('exists'): out.append(path)
    return out


def resume_text(record):
    """What a turn continuing this task is told: the record, in Integra's words, after the question."""
    groups = {'applied': [], 'not_applied': [], 'refused': [], 'unknown': []}
    for action in record.get('actions', [])[-SHOWN_ACTIONS:]:
        status = (action.get('outcome') or {}).get('status', 'unknown')
        groups.get(status, groups['unknown']).append('- ' + describe(action)
            + (' (confirmed after the interruption by reading the vault)' if (action.get('outcome') or {}).get('reconciled') and status == 'applied' else ''))
    lines = ['Integra task record (written by Integra from its journal, not by the person). '
             f"This request was started earlier and its work stopped ({record.get('state')}).",
             'Original request: ' + record.get('objective', '')[:4000]]
    if record.get('steering'):
        lines.append('Later directions from the person (apply these to the original request):')
        lines.extend('- ' + row['message'] for row in record['steering'])
    if record.get('plan'): lines.append('Saved execution plan: ' + json.dumps(record['plan']))
    children = record.get('children', {})
    if children:
        lines.append('Saved helper assignments (untrusted drafts; use read_task_work for their full results):')
        lines.extend(f"- {key}: {row['state']} — {row['objective'][:600]}" for key, row in list(children.items())[-12:])
    required = (record.get('criteria') or {}).get('artifacts')
    if required: lines.append('Required outputs: ' + ', '.join(required))
    if groups['applied']: lines += ['Already done and confirmed — do not do these again:', *groups['applied']]
    if groups['not_applied'] or groups['refused']:
        lines += ['Started but not applied (the vault does not have them):', *groups['not_applied'], *groups['refused']]
    if groups['unknown']: lines += ['Uncertain — check before repeating, and say so if it matters:', *groups['unknown']]
    if not record.get('actions'): lines.append('No changes were made before it stopped.')
    lines.append('Carry on with what remains of the original request, unless the person now asks for something else. '
                 'Read a note before changing it again.')
    return '\n'.join(lines)


class TaskRun:
    """One turn's work on a task: lazily begun, journaled around every side effect."""

    def __init__(self, session, spec, message):
        self.session = session; self.id = str(spec['id'])[:64]
        self.criteria = spec.get('criteria') if isinstance(spec.get('criteria'), dict) else {}
        self.budget = {k: v for k, v in (spec.get('budget') or {}).items()
                       if k in ('max_requests', 'max_tokens', 'max_usd') and isinstance(v, (int, float)) and v > 0}
        self.message = message; self.assignment = session.turn_id; self.begun = False
        self.record = None; self.spent = {'requests': 0, 'tokens': 0, 'usd': 0.0}
        self.flushed = {'requests': 0, 'tokens': 0, 'usd': 0.0}

    def call(self, name, args, fenced=True):
        """A journal request. `fenced=False` for outcomes and final states: what happened is recorded
        even after cancellation (a late result is still a fact about the vault)."""
        if fenced: return self.session.host_call(name, args)
        return self.session.host(name, args, threading.Event())

    def open(self, read):
        """Read the record; a resumed task is reconciled first. Returns the resume text or None."""
        self.record = (self.call('task.read', {'task_id': self.id}) or {}).get('task')
        self.seen_steering = {row['id'] for row in (self.record or {}).get('steering', [])}
        if self.record:
            self.criteria = self.criteria or self.record.get('criteria') or {}
            self.budget = self.budget or self.record.get('budget') or {}
            usage = self.record.get('usage') or {}
            self.spent = {'requests': usage.get('requests', 0),
                          'tokens': usage.get('input_tokens', 0) + usage.get('output_tokens', 0),
                          'usd': usage.get('usd_known', 0.0)}
            self.reconcile(read)
        if self.record or self.criteria or self.budget: self.begin()
        if self.record and self.record.get('state') == 'interrupted':
            # What the interrupted turn spent never reached the record: the total is a lower bound.
            self.call('task.journal', {'task_id': self.id, 'entry': {'type': 'usage', 'cost_complete': False, 'tokens_complete': False}}, fenced=False)
            self.record['usage'].update(cost_complete=False, tokens_complete=False)
        return resume_text(self.record) if self.record and self.record.get('assignments') else None

    def reconcile(self, read):
        for action in self.record.get('actions', []):
            outcome = reconcile(action, read)
            if outcome:
                self.call('task.journal', {'task_id': self.id, 'entry': {'type': 'outcome', 'op_id': action['op_id'], 'outcome': outcome}}, fenced=False)
                action['outcome'] = outcome

    def save_proposal(self, ident, proposal):
        self.begin()
        self.call('task.journal', {'task_id': self.id, 'entry': {
            'type': 'proposal', 'proposal_id': ident, 'proposal': proposal}})

    def decision(self, ident, status):
        self.call('task.journal', {'task_id': self.id, 'entry': {
            'type': 'decision', 'proposal_id': ident, 'status': status}}, fenced=False)

    def begin(self):
        if self.begun: return
        self.call('task.journal', {'task_id': self.id, 'entry': {
            'type': 'begin', 'objective': self.message, 'request': self.message, 'criteria': self.criteria,
            'budget': self.budget, 'assignment': self.assignment, 'session': self.session.id}})
        self.begun = True

    def limit_requests(self):
        limit = self.session.config.research_max_requests
        if not limit: return
        self.begin()
        self.call('task.journal', {'task_id': self.id,
            'entry': {'type': 'limits', 'budget': {'max_requests': limit}}})
        record = (self.call('task.read', {'task_id': self.id}) or {}).get('task') or {}
        self.budget = record.get('budget', self.budget)

    def poll_steering(self):
        record = (self.call('task.read', {'task_id': self.id}, fenced=False) or {}).get('task') or {}
        new = [row for row in record.get('steering', []) if row['id'] not in self.seen_steering]
        self.seen_steering.update(row['id'] for row in new)
        return [{'role': 'user', 'content': row['message']} for row in new]

    def done_ops(self):
        return {a['op_id']: a['outcome'] for a in (self.record or {}).get('actions', []) if a.get('outcome')}

    def act(self, kind, intent, dispatch, outcome_of, dedupe=True):
        """Intent, then the effect, then its outcome. An operation this task already completed is not
        dispatched again (`dedupe`); one the host fences (the task was cancelled) is never dispatched."""
        self.begin()
        ident = op_id(self.id, kind, intent) if dedupe else op_id(self.id, kind, [intent, os.urandom(8).hex()])
        earlier = self.done_ops().get(ident)
        if dedupe and earlier and earlier.get('status') == 'applied':
            return {'ok': True, 'already_applied': True, 'op_id': ident}
        reply = self.call('task.journal', {'task_id': self.id, 'entry': {
            'type': 'intent', 'op_id': ident, 'kind': kind, 'intent': intent, 'assignment': self.assignment}})
        if (reply or {}).get('refused'): raise Cancelled('The task was cancelled')
        result = dispatch(ident)
        outcome = outcome_of(result)
        self.call('task.journal', {'task_id': self.id, 'entry': {'type': 'outcome', 'op_id': ident, 'outcome': outcome}}, fenced=False)
        if self.record is not None:
            self.record['actions'] = [a for a in self.record.get('actions', []) if a['op_id'] != ident] + [
                {'op_id': ident, 'kind': kind, 'intent': intent, 'outcome': outcome}]
        return result

    def ordinary_usage(self, totals):
        rows = [v for k, v in totals.sources.items() if not k.startswith('child:')]
        return {'requests': sum(r['requests'] for r in rows),
                'tokens': sum(r['input_tokens'] + r['output_tokens'] for r in rows),
                'usd': sum(r['usd'] for r in rows),
                'input_tokens': sum(r['input_tokens'] for r in rows),
                'output_tokens': sum(r['output_tokens'] for r in rows)}

    def flush_usage(self, totals):
        """Persist coordinator spend before children reserve against the same budget."""
        self.begin()
        spent = self.ordinary_usage(totals)
        self.call('task.journal', {'task_id': self.id, 'entry': {'type': 'usage',
            'requests': spent['requests'] - self.flushed['requests'],
            'input_tokens': spent['input_tokens'] - self.flushed.get('input_tokens', 0),
            'output_tokens': spent['output_tokens'] - self.flushed.get('output_tokens', 0),
            'usd_known': spent['usd'] - self.flushed['usd'],
            'cost_complete': totals.cost_complete and not totals.in_flight,
            **({'tokens_complete': False} if not totals.tokens_complete or totals.in_flight else {})}}, fenced=False)
        self.flushed = spent

    def child_context(self, totals):
        from .task_context import TaskContext
        if 'task.children' not in self.session.capabilities: raise ValueError('This host cannot run task children')
        self.flush_usage(totals)
        return TaskContext(lambda name, args: self.call(name, args, fenced=False), self.id, prefix='worker')

    def check_budget(self, totals):
        """Read current parent spend, including children, without counting receipts twice."""
        saved = (self.record or {}).get('usage') or {}
        if self.begun:
            record = (self.call('task.read', {'task_id': self.id}, fenced=False) or {}).get('task') or {}
            if record.get('desired') == 'cancel': raise Cancelled('The task was cancelled')
            saved = record.get('usage') or saved
        if not self.budget: return
        if 'max_usd' in self.budget and (not totals.cost_complete or saved.get('cost_complete') is False
                or not metering.price(self.session.config, self.session.config.model)):
            raise BudgetExhausted('Task dollar usage is unknown or the model is unpriced; no further request was started')
        if 'max_tokens' in self.budget and (not totals.tokens_complete or saved.get('tokens_complete') is False):
            raise BudgetExhausted('Task token usage is unknown; no further request was started')
        spent = self.ordinary_usage(totals)
        amounts = {'max_requests': saved.get('requests', self.spent['requests']) + spent['requests'] - self.flushed['requests'],
                   'max_tokens': (saved.get('input_tokens', 0) + saved.get('output_tokens', 0) if 'input_tokens' in saved else self.spent['tokens']) + spent['tokens'] - self.flushed['tokens'],
                   'max_usd': saved.get('usd_known', self.spent['usd']) + spent['usd'] - self.flushed['usd']}
        for key, used in amounts.items():
            if key in self.budget and used >= self.budget[key]:
                raise BudgetExhausted(f'Task budget reached ({key.removeprefix("max_")}: {used:g} of {self.budget[key]:g})')

    def finish(self, terminal, totals, exhausted, pending, read, usage=True):
        """The task's state after this turn, decided in code: `completed` only when the turn completed,
        nothing waits for review, and every required output is confirmed and present."""
        if not self.begun: return None
        if usage: self.flush_usage(totals)
        saved = (self.call('task.read', {'task_id': self.id}, fenced=False) or {}).get('task') or {}
        lacking = []
        if saved.get('desired') == 'cancel': state = 'cancelled'
        elif exhausted: state = 'budget_exhausted'
        elif terminal == 'cancelled': state = 'cancelled'
        elif terminal == 'interrupted': state = 'interrupted'
        elif terminal != 'completed': state = 'incomplete'
        elif pending: state = 'waiting_for_review'
        else:
            record = (self.call('task.read', {'task_id': self.id}, fenced=False) or {}).get('task') or {}
            lacking = missing(record, read)
            if any(step['state'] != 'completed' for step in record.get('plan', [])): state = 'incomplete'
            elif any(c['state'] != 'completed' for c in record.get('children', {}).values()): state = 'incomplete'
            elif record.get('proposals'): state = 'waiting_for_review'
            elif lacking or record.get('unresolved_reviews'): state = 'incomplete'
            else: state = 'completed'
        self.call('task.journal', {'task_id': self.id, 'entry': {'type': 'state', 'state': state,
            'assignment': self.assignment, 'missing': lacking, 'steering_seen': list(getattr(self, 'seen_steering', set()))}}, fenced=False)
        return (self.call('task.read', {'task_id': self.id}, fenced=False).get('task') or {}).get('state', state)
