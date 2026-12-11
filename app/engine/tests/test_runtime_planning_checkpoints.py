"""Kill the staged planner at a model boundary; a fresh Session resumes confirmed stages only."""
import copy
import io
import json
import threading
import time

import pytest

from integra_runtime import planning_checkpoints as cp
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider
from integra_runtime.server import Server

OUTLINE = {'title': 'Move home', 'summary': 'Prepare then move.', 'branches': [
    {'title': 'Packing', 'summary': 'Protect possessions.'},
    {'title': 'Transport', 'summary': 'Move safely.'}]}
PACKING = {'goals': [{'title': 'Collect cartons', 'detail': 'Enough for each room.', 'kind': 'task'},
                     {'title': 'Wrap glassware', 'detail': 'Protected.', 'kind': 'milestone'}]}
TRANSPORT = {'goals': [{'title': 'Hire van', 'detail': 'Confirmed booking.', 'kind': 'task'},
                       {'title': 'Book loading bay', 'detail': 'Reserved.', 'kind': 'milestone'}]}
INPUT = {'checkpoint_id': 'move-home', 'request': 'Move house', 'today': '2026-10-16', 'horizon_days': 30}


class Crash(BaseException): pass


class Model:
    label = 'Fixture model'
    def __init__(self, replies): self.replies, self.calls = iter(replies), []
    def status(self): return {'available': True}
    def fit(self, instructions, build, material, reply_tokens, schema=None): return build('')
    def respond(self, instructions, prompt, schema=None, **kwargs):
        self.calls.append(prompt)
        reply = next(self.replies)
        if isinstance(reply, BaseException): raise reply
        return copy.deepcopy(reply)


def session(directory, **kwargs):
    store = cp.Store(directory)
    return Session('fresh', '/fixture', RuntimeConfig.from_dict({'verifier': 'rules'}),
                   lambda name, args, cancel: store.handle(name, args), lambda event: None,
                   capabilities=('planning.read', 'planning.write'), **kwargs)


def run(s, op, model=None, **msg):
    return cp.run(s, op, {'checkpoint_id': 'move-home', **msg}, lambda: model, lambda text: None)


@pytest.mark.parametrize('boundary', [0, 1, 2])
def test_resume_after_each_unfinished_model_boundary_uses_a_fresh_session(tmp_path, boundary):
    replies = [OUTLINE, PACKING, TRANSPORT]
    s = session(tmp_path)
    model = Model(replies[:boundary] + [Crash()])
    with pytest.raises(Crash): run(s, 'goals.staged', model, **INPUT)
    saved = cp.Store(tmp_path).handle('planning.read', {'checkpoint_id': 'move-home'})['state']
    done = copy.deepcopy(saved['pipeline'].get('done', []))
    assert len(done) == max(0, boundary - 1)
    s.close()
    fresh = session(tmp_path)
    remaining = Model(replies[boundary:])
    result = run(fresh, 'goals.resume', remaining)
    assert len(remaining.calls) == 3 - boundary
    assert result['checkpoint']['status'] == 'completed'
    assert [b['title'] for b in result['plan']['branches']] == ['Packing', 'Transport']
    for old, branch in zip(done, result['plan']['branches']):
        assert branch['id'] == old['id']
        assert [g['id'] for g in branch['goals']] == [g['id'] for g in old['goals']]
        assert [g['title'] for g in branch['goals']] == [g['title'] for g in old['goals']]
    assert result['plan']['branches'][-1]['goals'][-1]['offset_days'] == 30
    fresh.close()


def test_completed_checkpoint_returns_identical_output_without_constructing_model(tmp_path):
    s = session(tmp_path)
    first = run(s, 'goals.staged', Model([OUTLINE, PACKING, TRANSPORT]), **INPUT)
    s.close(); fresh = session(tmp_path)
    def forbidden(): raise AssertionError('completed plan must not call a provider')
    again = cp.run(fresh, 'goals.resume', {'checkpoint_id': 'move-home'}, forbidden, lambda text: None)
    assert again == first
    fresh.close()


def test_changed_inputs_and_stale_writes_are_refused(tmp_path):
    s = session(tmp_path)
    run(s, 'goals.staged', Model([OUTLINE, PACKING, TRANSPORT]), **INPUT)
    with pytest.raises(ValueError, match='inputs changed'):
        run(s, 'goals.staged', None, **(INPUT | {'request': 'Different objective'}))
    with pytest.raises(ValueError, match='saved inputs'):
        run(s, 'goals.resume', None, request='Different objective')
    store = cp.Store(tmp_path)
    state = store.handle('planning.read', {'checkpoint_id': 'move-home'})['state']
    with pytest.raises(ValueError, match='changed'):
        store.handle('planning.write', {'checkpoint_id': 'move-home', 'expected_revision': state['revision'] - 1, 'state': state})
    assert store.handle('planning.read', {'checkpoint_id': 'move-home'})['state'] == state
    s.close()


def test_hosted_provider_reuses_staged_pipeline_and_reports_missing_milestones(tmp_path):
    provider = StubProvider(*[Response(text=json.dumps(x)) for x in (OUTLINE, PACKING, TRANSPORT)])
    model = cp.CompletionModel(provider, lambda text: None)
    s = session(tmp_path)
    objective = 'Move house with weekly milestones. ' + 'Protect everything. ' * 30 + 'Use a ramp at unloading.'
    result = run(s, 'goals.staged', model, **(INPUT | {'request': objective}))
    assert len(provider.calls) == 3
    assert 'What I want: ' + objective in provider.calls[1]['messages'][-1]['content']
    assert result['coverage']['missing_milestone_weeks'] == [1, 2, 4]
    assert result['checkpoint']['result']['plan'] == result['plan']
    s.close()


def test_failure_retains_completed_branches_and_invalid_provider_shape_retries(tmp_path):
    s = session(tmp_path)
    with pytest.raises(RuntimeError, match='provider down'):
        run(s, 'goals.staged', Model([OUTLINE, PACKING, RuntimeError('provider down')]), **INPUT)
    state = run(s, 'goals.checkpoint')['checkpoint']
    assert state['status'] == 'interrupted' and state['completed_branches'] == 1
    provider = StubProvider(Response(text='{"goals": []}'), Response(text=json.dumps(TRANSPORT)))
    result = run(s, 'goals.resume', cp.CompletionModel(provider, lambda text: None))
    assert len(provider.calls) == 2 and result['checkpoint']['status'] == 'completed'
    s.close()


def test_store_rejects_path_ids_and_corruption_without_replacing_bytes(tmp_path):
    store = cp.Store(tmp_path)
    with pytest.raises(ValueError, match='checkpoint id'):
        store.handle('planning.read', {'checkpoint_id': '../escape'})
    file = tmp_path / 'move-home.json'; file.write_text('{damaged')
    with pytest.raises(ValueError): store.handle('planning.read', {'checkpoint_id': 'move-home'})
    assert file.read_text() == '{damaged'


def test_server_routes_checkpoints_and_refuses_duplicate_inflight_job(tmp_path, monkeypatch):
    output = io.StringIO(); server = Server(io.StringIO(), output, RuntimeConfig.from_dict({'verifier': 'rules'}))
    provider = StubProvider(*[Response(text=json.dumps(x)) for x in (OUTLINE, PACKING, TRANSPORT)])
    s = session(tmp_path, provider_factory=lambda *args, **kwargs: provider); server.sessions[s.id] = s
    entered, release = threading.Event(), threading.Event()
    actual = cp.run
    def held(session, op, *args):
        if op == 'goals.staged': entered.set(); release.wait(5)
        return actual(session, op, *args)
    monkeypatch.setattr(cp, 'run', held)
    server.dispatch({'v': 2, 'id': 'one', 'session_id': s.id, 'op': 'goals.staged', **INPUT})
    assert entered.wait(2)
    server.dispatch({'v': 2, 'id': 'two', 'session_id': s.id, 'op': 'goals.staged', **INPUT})
    server.dispatch({'v': 2, 'id': 'inspect', 'session_id': s.id, 'op': 'goals.checkpoint', 'checkpoint_id': 'move-home'})
    release.set()
    for _ in range(200):
        if not server.workers: break
        time.sleep(.01)
    responses = {row['id']: row for row in map(json.loads, output.getvalue().splitlines()) if row['type'] == 'response'}
    assert not responses['two']['ok'] and 'already running' in responses['two']['error']['message']
    assert responses['one']['result']['checkpoint']['status'] == 'completed'
    assert responses['inspect']['ok']
    assert len(provider.calls) == 3 and not server.planning_active
    server.shutdown()


def test_completed_result_with_lost_receipt_is_reused_after_restart(tmp_path):
    s = session(tmp_path)
    actual = s.host
    def host(name, args, cancel):
        result = actual(name, args, cancel)
        if name == 'planning.write' and args['state']['status'] == 'completed': raise Crash()
        return result
    s.host = host
    with pytest.raises(Crash): run(s, 'goals.staged', Model([OUTLINE, PACKING, TRANSPORT]), **INPUT)
    committed = cp.Store(tmp_path).handle('planning.read', {'checkpoint_id': 'move-home'})['state']
    s.close(); fresh = session(tmp_path)
    def forbidden(): raise AssertionError('receipt loss must not regenerate committed output')
    resumed = cp.run(fresh, 'goals.resume', {'checkpoint_id': 'move-home'}, forbidden, lambda text: None)
    assert resumed['plan'] == committed['result']['plan']
    assert resumed['checkpoint']['revision'] == committed['revision']
    fresh.close()


@pytest.mark.parametrize('fault', ['blank', 'filtered'])
def test_invalid_branch_is_not_committed_and_corrected_reply_can_resume(tmp_path, fault):
    bad = copy.deepcopy(PACKING)
    if fault == 'blank': bad['goals'][0]['title'] = ''
    else:
        for goal in bad['goals']: goal['title'] = 'Check yourself: duplicate output'
    s = session(tmp_path)
    with pytest.raises(ValueError, match='every goal needs a title|did not write usable goals'):
        run(s, 'goals.staged', Model([OUTLINE, bad, TRANSPORT]), **INPUT)
    state = run(s, 'goals.checkpoint')['checkpoint']
    assert state['next_branch'] == 0 and state['completed_branches'] == 0
    s.close(); fresh = session(tmp_path)
    model = Model([PACKING, TRANSPORT])
    resumed = run(fresh, 'goals.resume', model)
    assert len(model.calls) == 2 and resumed['checkpoint']['status'] == 'completed'
    assert resumed['plan']['branches'][0]['goals'][0]['title'] == 'Collect cartons'
    fresh.close()


def test_session_close_cancels_checkpoint_callback_but_turn_cancel_does_not(tmp_path):
    server = Server(io.StringIO(), io.StringIO(), RuntimeConfig.from_dict({'verifier': 'rules'}))
    s = session(tmp_path)
    s.host = lambda name, args, cancel: server.callback(s.id, name, args, cancel)
    errors = []
    def worker():
        try: run(s, 'goals.checkpoint')
        except Exception as exc: errors.append(type(exc).__name__)
    thread = threading.Thread(target=worker, daemon=True); thread.start()
    for _ in range(100):
        if server.pending: break
        time.sleep(.01)
    assert server.pending
    s.cancel.set(); thread.join(.1)
    assert thread.is_alive() and not s.closing.is_set()
    s.close(); thread.join(1)
    assert not thread.is_alive() and not server.pending and errors == ['Cancelled']
