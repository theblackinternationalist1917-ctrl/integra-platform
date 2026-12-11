"""Durable tasks: a multi-note compilation interrupted at each boundary of a write, then resumed.

A crash is simulated at the store and vault: from the boundary on, the host answers nothing, so
nothing the dying engine does afterwards reaches either — as when the process is gone. The app
restarting is a new TaskStore over the same file (which marks what was running interrupted) and a
new Session over the same vault.
"""
import hashlib
import json

import pytest

from integra_runtime import tasks
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall

NOTES = {'Compiled/Alpha.md': '# Alpha\n\nFirst source, summarised.\n',
         'Compiled/Beta.md': '# Beta\n\nSecond source, summarised.\n',
         'Compiled/Gamma.md': '# Gamma\n\nThird source, summarised.\n',
         'Compiled/Index.md': '# Index\n\n- [[Alpha]]\n- [[Beta]]\n- [[Gamma]]\n'}
ORDER = list(NOTES)
REQUEST = 'Compile the three sources into Alpha, Beta and Gamma notes in Compiled/, then an Index linking them.'
CRITERIA = {'artifacts': ORDER}
sha = lambda text: hashlib.sha256(text.encode()).hexdigest()


class Crash(Exception):
    pass


class Host:
    """A disk vault and a task store, as the GUI's main process keeps them. `crash_at` is
    (boundary, path): 'before_write', 'after_write' or 'after_receipt' of that note's write."""

    def __init__(self, root, store, crash_at=None):
        self.root, self.store, self.crash_at, self.dead = root, store, crash_at, False
        self.writes, self.calls = [], []

    def note(self, path):
        f = self.root / path
        return f.read_text() if f.exists() else None

    def die(self):
        self.dead = True; raise Crash('engine gone')

    def __call__(self, name, args, cancel):
        if self.dead: raise Crash('engine gone')
        self.calls.append(name)
        boundary, target = self.crash_at or (None, None)
        if name.startswith('task.'):
            reply = self.store.handle(name, args)
            entry = args.get('entry') or {}
            if boundary == 'after_receipt' and entry.get('type') == 'outcome' and self._path(entry['op_id']) == target:
                self.dead = True                              # the receipt is on disk; nothing after it is
            return reply
        if name == 'vault.search': return []
        if name == 'vault.read':
            text = self.note(args['path'])
            if text is None:
                if not args.get('allow_missing'): raise FileNotFoundError(args['path'])
                return {'path': args['path'], 'content': '', 'exists': False, 'revision': sha(''), 'editor_revision': None, 'author': 'unknown'}
            return {'path': args['path'], 'content': text, 'exists': True, 'revision': sha(text), 'editor_revision': None, 'author': 'unknown'}
        if name == 'vault.apply':
            if boundary == 'before_write' and args['path'] == target: self.die()
            current = self.note(args['path'])
            if sha(current or '') != args['old_hash'] or (current is not None) != args['exists']:
                return {'ok': False, 'conflict': True, 'message': 'changed'}
            (self.root / args['path']).parent.mkdir(parents=True, exist_ok=True)
            (self.root / args['path']).write_text(args['new_text'])
            self.writes.append(args['path'])
            if boundary == 'after_write' and args['path'] == target: self.die()
            return {'ok': True, 'path': args['path']}
        if name == 'permission.request': return {'approved': True}
        raise AssertionError(name)

    def _path(self, op):
        for record in self.store.list():
            for action in record['actions']:
                if action['op_id'] == op: return action['intent'].get('path')


CAPS = ('vault.search', 'vault.read', 'vault.apply', 'task.read', 'task.journal')


def session(host, *responses, permissions='full-access'):
    events, provider = [], StubProvider(*responses)
    s = Session('s', 'v', RuntimeConfig.from_dict({'verifier': 'rules'}), host, events.append,
                provider_factory=lambda config, **kw: provider, capabilities=CAPS)
    s.permissions = permissions
    return s, events, provider


def write(path, i=0):
    return Response(tool_calls=[ToolCall(f'w{i}', 'propose_edit', {'path': path, 'new_text': NOTES[path], 'reason': 'Compile'})])


def compile_script():
    return [write(p, i) for i, p in enumerate(ORDER)] + [Response(text='Compiled all four notes.')]


def redo_everything():
    """The worst model on resume: it reads every note and writes every one again, as if nothing had happened."""
    reads = Response(tool_calls=[ToolCall(f'r{i}', 'read_note', {'path': p}) for i, p in enumerate(ORDER)])
    writes = Response(tool_calls=[ToolCall(f'x{i}', 'propose_edit', {'path': p, 'new_text': NOTES[p], 'reason': 'Compile'})
                                  for i, p in enumerate(ORDER)])
    return [reads, writes, Response(text='Compiled all four notes.')]


def done(events):
    return next(e for e in events if e['type'] == 'done')


def vault_files(root):
    return sorted(p.relative_to(root).as_posix() for p in root.rglob('*.md'))


@pytest.mark.parametrize('boundary', ['before_write', 'after_write', 'after_receipt'])
@pytest.mark.parametrize('at', [0, 2, 3])
def test_a_compilation_interrupted_at_any_boundary_resumes_without_duplicates_losses_or_false_completion(tmp_path, boundary, at):
    root, file = tmp_path / 'vault', tmp_path / 'store' / 'tasks.json'
    root.mkdir()
    target = ORDER[at]
    first = Host(root, tasks.TaskStore(file), crash_at=(boundary, target))
    s, events, _ = session(first, *compile_script())
    s.run('t1', REQUEST, task={'id': 'task-1', 'criteria': CRITERIA})
    s.close()
    written_before = set(first.writes)
    assert first.dead and done(events).get('task_state') is None          # the dying engine recorded no state

    # Restart: the app reads its store again (running → interrupted), a new engine session opens.
    store = tasks.TaskStore(file)
    assert store.read('task-1')['state'] == 'interrupted'
    second = Host(root, store)
    s, events, provider = session(second, *redo_everything())
    s.run('t2', 'Please continue.', task={'id': 'task-1'})
    s.close()

    # No duplicates: every note exactly once, with its text; nothing written twice.
    assert vault_files(root) == sorted(ORDER)
    assert all(second.note(p) == NOTES[p] for p in ORDER)
    assert not written_before & set(second.writes), (written_before, second.writes)
    assert sorted(written_before | set(second.writes)) == sorted(ORDER)
    # The resumed turn was told what is confirmed, including a write confirmed only by reading the vault.
    told = next(m['content'] for m in provider.calls[0]['messages'] if m['role'] == 'system' and 'Integra task record' in m['content'])
    for path in written_before: assert 'write ' + path in told.split('do not do these again:')[1] or 'create ' + path in told
    if boundary == 'after_write':
        assert 'confirmed after the interruption' in told
    record = store.read('task-1')
    assert done(events)['task_state'] == record['state'] == 'completed'
    assert all((a['outcome'] or {}).get('status') == 'applied' for a in record['actions'])
    assert len({a['op_id'] for a in record['actions']}) == len(ORDER)            # one operation per note, ever


def test_a_resumed_turn_that_stops_early_is_not_completed(tmp_path):
    root, file = tmp_path / 'vault', tmp_path / 'tasks.json'
    root.mkdir()
    host = Host(root, tasks.TaskStore(file), crash_at=('before_write', ORDER[2]))
    s, _, _ = session(host, *compile_script())
    s.run('t1', REQUEST, task={'id': 'task-1', 'criteria': CRITERIA}); s.close()
    store = tasks.TaskStore(file)
    s, events, _ = session(Host(root, store), Response(text='All done — every note is compiled.'))
    s.run('t2', 'Continue.', task={'id': 'task-1'}); s.close()
    assert done(events)['status'] == 'completed'                 # the turn finished…
    record = store.read('task-1')
    assert done(events)['task_state'] == record['state'] == 'incomplete'     # …the task did not
    assert record['missing'] == ORDER[2:]


def test_a_write_whose_note_changed_after_the_crash_is_unknown_and_not_redone(tmp_path):
    root, file = tmp_path / 'vault', tmp_path / 'tasks.json'
    root.mkdir()
    host = Host(root, tasks.TaskStore(file), crash_at=('after_write', ORDER[0]))
    s, _, _ = session(host, *compile_script())
    s.run('t1', REQUEST, task={'id': 'task-1', 'criteria': CRITERIA}); s.close()
    (root / ORDER[0]).write_text('# Alpha\n\nThe person rewrote this meanwhile.\n')
    store = tasks.TaskStore(file)
    s = session(Host(root, store))[0]
    reopened = s.inspect_task('task-1'); s.close()
    action = reopened['task']['actions'][0]
    assert action['outcome']['status'] == 'unknown' and action['outcome']['reconciled']
    assert 'Uncertain' in reopened['summary']
    assert (root / ORDER[0]).read_text().endswith('meanwhile.\n')


def test_a_task_reopens_without_running_anything(tmp_path):
    root, file = tmp_path / 'vault', tmp_path / 'tasks.json'
    root.mkdir()
    host = Host(root, tasks.TaskStore(file), crash_at=('after_write', ORDER[1]))
    s, _, _ = session(host, *compile_script())
    s.run('t1', REQUEST, task={'id': 'task-1', 'criteria': CRITERIA}); s.close()
    store = tasks.TaskStore(file)
    host = Host(root, store)
    s, events, provider = session(host)
    reopened = s.inspect_task('task-1'); s.close()
    assert not provider.calls and not host.writes and not [e for e in events if e['type'] == 'done']
    assert [a['outcome']['status'] for a in reopened['task']['actions']] == ['applied', 'applied']
    assert reopened['missing'] == ORDER[2:] and reopened['task']['state'] == 'interrupted'
    assert reopened['task']['schema'] == tasks.SCHEMA and reopened['task']['objective'] == REQUEST
    assert session(Host(root, store))[0].inspect_task('nope') == {'task': None}


def test_cancellation_fences_dispatch_and_a_late_write_is_recorded_not_claimed(tmp_path):
    root, file = tmp_path / 'vault', tmp_path / 'tasks.json'
    root.mkdir()
    store = tasks.TaskStore(file)

    class Cancelling(Host):
        def __call__(self, name, args, cancel):
            if name == 'vault.apply' and args['path'] == ORDER[1]:
                store.cancel('task-1', 't1')                         # the person pressed stop meanwhile
            return super().__call__(name, args, cancel)

    host = Cancelling(root, store)
    s, events, _ = session(host, *compile_script())
    s.run('t1', REQUEST, task={'id': 'task-1', 'criteria': CRITERIA}); s.close()
    # Beta's write was already dispatched when the stop came: it lands and is recorded as what happened.
    # Gamma's intent comes after the fence and is refused, so Gamma is never written.
    assert host.writes == ORDER[:2]
    record = store.read('task-1')
    assert [a['intent']['path'] for a in record['actions']] == ORDER[:2]
    assert done(events)['status'] == 'cancelled' and record['state'] == 'cancelled'


def test_an_explicit_task_budget_stops_the_task_and_says_so(tmp_path):
    root = tmp_path / 'vault'; root.mkdir()
    store = tasks.TaskStore(tmp_path / 'tasks.json')
    rows = [Response(tool_calls=r.tool_calls, text=r.text, input_tokens=100, output_tokens=10) for r in compile_script()]
    s, events, _ = session(Host(root, store), *rows)
    s.run('t1', REQUEST, task={'id': 'task-1', 'criteria': CRITERIA, 'budget': {'max_requests': 2}}); s.close()
    record = store.read('task-1')
    assert record['state'] == done(events)['task_state'] == 'budget_exhausted'
    assert record['usage']['requests'] == 2 and len(vault_files(root)) == 2


def test_without_a_task_the_turn_and_its_host_traffic_are_as_before(tmp_path):
    root = tmp_path / 'vault'; root.mkdir()
    host = Host(root, tasks.TaskStore(tmp_path / 'tasks.json'))
    s, events, _ = session(host, *compile_script())
    s.run('t1', REQUEST); s.close()
    assert not [c for c in host.calls if c.startswith('task.')] and 'task_state' not in done(events)
    assert vault_files(root) == sorted(ORDER)


def test_a_question_leaves_no_task_record(tmp_path):
    root = tmp_path / 'vault'; root.mkdir()
    store = tasks.TaskStore(tmp_path / 'tasks.json')
    s, events, _ = session(Host(root, store), Response(text='Nothing to change.'))
    s.run('t1', 'What is in Compiled?', task={'id': 'task-1'}); s.close()
    assert store.read('task-1') is None and 'task_state' not in done(events)


def test_a_reviewed_proposal_keeps_the_task_waiting_until_it_is_accepted(tmp_path):
    root = tmp_path / 'vault'; root.mkdir()
    store = tasks.TaskStore(tmp_path / 'tasks.json')
    host = Host(root, store)
    s, events, _ = session(host, write(ORDER[0]), Response(text='Proposed.'), permissions='sandbox')
    s.run('t1', 'Write Alpha.', task={'id': 'task-1', 'criteria': {'artifacts': [ORDER[0]]}})
    assert store.read('task-1')['state'] == 'waiting_for_review' and not host.writes
    s.accept(next(e['proposal_id'] for e in events if e['type'] == 'proposal')); s.close()
    record = store.read('task-1')
    assert record['state'] == 'completed' and record['actions'][0]['outcome']['status'] == 'applied'


def test_the_store_survives_a_reload_and_refuses_a_newer_schema(tmp_path):
    file = tmp_path / 'tasks.json'
    store = tasks.TaskStore(file)
    store.journal('a', {'type': 'begin', 'objective': 'x', 'assignment': 't'})
    assert tasks.TaskStore(file).read('a')['state'] == 'interrupted'
    file.write_text(json.dumps({'schema': tasks.SCHEMA + 1, 'tasks': {}}))
    with pytest.raises(ValueError): tasks.TaskStore(file)


def test_pending_review_survives_restart_and_stale_content_is_refused(tmp_path):
    root = tmp_path / 'vault'; root.mkdir()
    file = tmp_path / 'tasks.json'
    s, events, _ = session(Host(root, tasks.TaskStore(file)), write(ORDER[0]), Response(text='Proposed.'), permissions='sandbox')
    s.run('t1', 'Write Alpha.', task={'id':'review', 'criteria':{'artifacts':[ORDER[0]]}})
    ident = next(e['proposal_id'] for e in events if e['type']=='proposal'); s.close()
    store = tasks.TaskStore(file); host = Host(root, store)
    s, events, provider = session(host, permissions='sandbox')
    result = s.inspect_task('review')
    assert ident in result['task']['proposals'] and not provider.calls and not host.writes
    assert any(e['type']=='proposal' and e['proposal_id']==ident for e in events)
    (root / ORDER[0]).parent.mkdir(parents=True, exist_ok=True)
    (root / ORDER[0]).write_text('User wrote this meanwhile.')
    assert not s.accept(ident)['ok']
    assert (root / ORDER[0]).read_text() == 'User wrote this meanwhile.'
    assert store.read('review')['state']=='incomplete'
    s.close()


def test_restored_proposal_is_accepted_without_inference(tmp_path):
    root = tmp_path / 'vault'; root.mkdir(); file = tmp_path / 'tasks.json'
    s, events, _ = session(Host(root, tasks.TaskStore(file)), write(ORDER[0]), Response(text='Proposed.'), permissions='sandbox')
    s.run('t1', 'Write Alpha.', task={'id':'review', 'criteria':{'artifacts':[ORDER[0]]}})
    ident = next(e['proposal_id'] for e in events if e['type']=='proposal'); s.close()
    store = tasks.TaskStore(file); host = Host(root, store)
    s, _, provider = session(host, permissions='sandbox'); s.inspect_task('review')
    assert s.accept(ident)['ok'] and not provider.calls
    assert store.read('review')['state']=='completed' and not store.read('review')['proposals']
    s.close()


def test_permission_reuse_is_bound_to_task_action_and_location(tmp_path):
    root = tmp_path / 'vault'; root.mkdir(); file = tmp_path / 'tasks.json'
    asked = []

    def open_session(task_id='permissions', location=None):
        # A fresh host/store/session, as after an application and engine restart.
        host = Host(root, tasks.TaskStore(file))
        s, _, _ = session(host)
        s.vault = str(location or root)
        s.task = tasks.TaskRun(s, {'id': task_id}, 'Work'); s.task.open(s.note_state)
        original = s.host

        def approve(name, args, cancel):
            if name == 'permission.request': asked.append(args); return {'approved': True}
            return original(name, args, cancel)
        s.host = approve
        return s

    request = {'command': 'echo hello', 'cwd': str(root), 'reason': 'Read'}
    s = open_session()
    assert s.permitted('shell_broader', request) and len(asked) == 1
    s.close()
    s = open_session()
    assert s.permitted('shell_broader', request) and len(asked) == 1
    assert s.permitted('shell_broader', {**request, 'command': 'echo changed'}) and len(asked) == 2
    s.close()
    s = open_session(location=tmp_path / 'moved')
    assert s.permitted('shell_broader', request) and len(asked) == 3
    s.close()
    s = open_session(task_id='different-task')
    assert s.permitted('shell_broader', request) and len(asked) == 4
    s.close()


def test_a_rejected_proposal_can_be_repaired_in_the_same_task(tmp_path):
    root=tmp_path/'vault'; root.mkdir(); store=tasks.TaskStore(tmp_path/'tasks.json')
    corrected=Response(tool_calls=[ToolCall('repair','propose_edit', {
        'path':ORDER[0], 'new_text':'# Alpha\n\nA corrected summary.\n', 'reason':'Correct the summary'})])
    s, events, _=session(Host(root,store),write(ORDER[0]),Response(text='Review.'),corrected,Response(text='Review correction.'),permissions='sandbox')
    s.run('first','Write Alpha.',task={'id':'repair'})
    s.reject(next(e['proposal_id'] for e in events if e['type']=='proposal'))
    assert store.read('repair')['state']=='incomplete'
    s.run('second','Correct the summary.',task={'id':'repair'})
    s.accept([e['proposal_id'] for e in events if e['type']=='proposal'][-1])
    assert store.read('repair')['state']=='completed'
    assert len(store.read('repair')['decisions'])==2  # retain the rejected version as history
    s.close()
