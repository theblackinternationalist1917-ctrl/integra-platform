"""Resumable use of the existing outline/branch pipeline; private state belongs to the host.

`planning.read/write` are revision-checked host operations. Store is a reference disk host, like
TaskStore, not a second vault or a model-editable context file. The GUI implements the same contract.
No plan is installed into Goals here: completed output still needs the host's normal checked save.
"""
from __future__ import annotations
import copy
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import time

from . import goals, goals_apple, planning

SCHEMA = 1
LIMIT = 4000000
ID = re.compile(r'[a-zA-Z0-9_-]{4,80}')


def identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError('Give a checkpoint id containing 4–80 letters, digits, underscores or hyphens')
    return value


def inputs(msg):
    return {'request': goals.text_of(msg.get('request'), 'request', goals.MAX_REQUEST_CHARS),
            'horizon_days': goals.bounded_int(msg.get('horizon_days', 90), 1, 3650),
            'today': str(msg.get('today') or time.strftime('%Y-%m-%d'))[:20],
            'problem_sets': bool(msg.get('problem_sets')), 'sources': goals.source_list(msg.get('sources'))}


class Store:
    """Single-owner reference host with atomic replacement and compare-and-swap revisions."""
    def __init__(self, directory):
        self.directory = Path(directory)
        self.lock = threading.Lock()

    def handle(self, name, args):
        key = identifier(args.get('checkpoint_id'))
        file = self.directory / (key + '.json')
        with self.lock:
            state = json.loads(file.read_text()) if file.exists() else None
            if state is not None and (state.get('schema') != SCHEMA or state.get('id') != key):
                raise ValueError('Unsupported planning checkpoint')
            if name == 'planning.read': return {'state': state}
            if name != 'planning.write': raise ValueError('Unknown planning checkpoint operation')
            revision = state['revision'] if state else 0
            if type(args.get('expected_revision')) is not int or args['expected_revision'] != revision:
                raise ValueError('Planning checkpoint changed; reload it before resuming')
            updated = copy.deepcopy(args.get('state'))
            if not isinstance(updated, dict) or updated.get('schema') != SCHEMA or updated.get('id') != key:
                raise ValueError('Invalid planning checkpoint')
            updated['revision'] = revision + 1
            raw = json.dumps(updated)
            if len(raw) > LIMIT: raise ValueError('Planning checkpoint is too large')
            self.directory.mkdir(parents=True, exist_ok=True)
            fd, temp = tempfile.mkstemp(dir=self.directory, prefix=key + '.', suffix='.tmp')
            try:
                with os.fdopen(fd, 'w') as stream:
                    stream.write(raw); stream.flush(); os.fsync(stream.fileno())
                os.replace(temp, file)
            finally:
                if os.path.exists(temp): os.unlink(temp)
            return {'revision': updated['revision']}


class Checkpoint:
    def __init__(self, host, key, state):
        self.host, self.key, self.state = host, key, state

    @property
    def pipeline(self): return copy.deepcopy(self.state.get('pipeline') or {})

    def persist(self):
        reply = self.host('planning.write', {'checkpoint_id': self.key,
            'expected_revision': self.state['revision'], 'state': self.state})
        self.state['revision'] = reply['revision']

    def save(self, pipeline):
        self.state.update(pipeline=copy.deepcopy(pipeline), status='running', error=None)
        self.persist()


def inspect(state):
    if state is None: return None
    pipe = state.get('pipeline') or {}
    return {k: copy.deepcopy(state[k]) for k in ('id', 'revision', 'status', 'error') if k in state} | {
        'next_branch': pipe.get('next_branch', 0), 'branches': len((pipe.get('outline') or {}).get('branches', [])),
        'completed_branches': len(pipe.get('done', [])), 'result': copy.deepcopy(state.get('result'))}


def run(session, op, msg, model_factory, progress):
    """Run or resume saved inputs; a completed checkpoint never calls its model again."""
    if not {'planning.read', 'planning.write'} <= session.capabilities:
        raise ValueError('This host cannot persist planning checkpoints')
    key = identifier(msg.get('checkpoint_id'))
    cancel = session.closing  # lifetime cancellation, independent of a concurrent assistant turn
    def host(name, args):
        if session.closed: raise RuntimeError('Planning session closed')
        return session.host(name, args, cancel)
    state = host('planning.read', {'checkpoint_id': key}).get('state')
    if state is not None and (state.get('schema') != SCHEMA or state.get('id') != key):
        raise ValueError('Unsupported planning checkpoint')
    if op == 'goals.checkpoint': return {'checkpoint': inspect(state)}
    if op == 'goals.resume':
        if state is None: raise ValueError('Planning checkpoint not found')
        if set(msg) & {'request', 'sources', 'today', 'horizon_days', 'problem_sets'}:
            raise ValueError('Resume uses saved inputs; start a new checkpoint to change them')
    elif op == 'goals.staged':
        initial = inputs(msg)
        if state and state['inputs'] != initial:
            raise ValueError('Checkpoint inputs changed; start a new checkpoint')
        if state is None:
            state = {'schema': SCHEMA, 'id': key, 'revision': 0, 'status': 'running',
                     'inputs': initial, 'pipeline': {}, 'result': None, 'error': None}
    else: raise ValueError('Unknown checkpoint operation')
    checkpoint = Checkpoint(host, key, state)
    if state['status'] != 'completed':
        state.update(status='running', error=None)
        checkpoint.persist()  # accepted input is durable before the first model request
        try:
            result = goals_apple.run('goals.plan', state['inputs'], model_factory(), progress, checkpoint=checkpoint)
            result['coverage'] = planning.coverage(result['plan'], state['inputs']['request'], state['inputs']['horizon_days'])
            state.update(status='completed', result=result, error=None)
            checkpoint.persist()
        except Exception as exc:
            state.update(status='interrupted', error=str(exc)[:1000])
            try: checkpoint.persist()
            except Exception: pass  # a dead host must leave its last confirmed stage intact
            raise
    return {'checkpoint': inspect(state), **copy.deepcopy(state['result'])}


def check_shape(value, schema):
    """Validate the pipeline's small schema for a hosted completion without guided decoding."""
    kind = schema['type']
    if kind == 'object':
        if not isinstance(value, dict): raise ValueError('Expected an object')
        for prop in schema.get('properties', []):
            if prop['name'] not in value:
                if prop.get('optional'): continue
                raise ValueError('Missing ' + prop['name'])
            check_shape(value[prop['name']], prop['schema'])
    elif kind == 'array':
        if not isinstance(value, list) or not schema.get('min', 0) <= len(value) <= schema.get('max', 500):
            raise ValueError('Wrong number of items')
        for item in value: check_shape(item, schema['items'])
    elif kind == 'string':
        if not isinstance(value, str) or (schema.get('enum') and value not in schema['enum']):
            raise ValueError('Expected a permitted string')
    else: raise ValueError('Unsupported planning schema type')
    return value


class CompletionModel:
    """Use the existing staged pipeline with any hosted provider; whole-plan calls stay available."""
    label = 'The selected model'
    on_device = False
    def __init__(self, provider, progress): self.provider, self.progress = provider, progress
    def status(self): return {'available': True}
    def fit(self, instructions, build, material, reply_tokens, schema=None):
        from .apple import join_passages
        return build(join_passages(material, 120000))
    def respond(self, instructions, prompt, schema=None, cancel_check=lambda: None, **unused):
        from .small_local import json_schema
        shape = '\nReply with one JSON object matching this JSON Schema: ' + json.dumps(json_schema(schema))
        return goals.ask(self.provider, instructions + shape, prompt,
                         lambda value: check_shape(value, schema), self.progress, 'Writing plan stage', cancel_check=cancel_check)
