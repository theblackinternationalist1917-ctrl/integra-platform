"""Sequential workers retain observable state, not a shared transcript or hidden reasoning."""
import copy
import json
import threading
from types import SimpleNamespace

import pytest

from integra_runtime import workorders as work, workorders_state as state
from integra_runtime.workorders_store import Store
from integra_runtime.workorders_protocol import dispatch
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response


def definition(count=3, budget=None):
    return {'objective': 'Produce a source-grounded research draft', 'budget': budget or {}, 'orders': [
        {'id': f'order{i}', 'question': f'Question {i}', 'rationale': f'Resolve requirement {i}',
         'inputs': ['a.md'], 'depends_on': [f'order{i-1}'] if i else [],
         'criteria': {'artifact': f'Draft {i}'}, 'max_repairs': 1} for i in range(count)]}


class Provider:
    model = 'fixture'
    def __init__(self, callback=None): self.calls = []; self.callback = callback
    def complete(self, messages, **kwargs):
        self.calls.append(copy.deepcopy(messages))
        context = json.loads(messages[-1]['content']); order = context['assignment']
        result = {'decision': 'complete', 'reason': 'Required draft and source evidence are present',
                  'artifact': {'name': order['criteria']['artifact'], 'content': 'A useful draft for ' + order['question']},
                  'evidence': [{'path': p, 'revision': s['revision'], 'quote': s['content'][:40]}
                               for p, s in context['sources'].items()], 'uncertainties': []}
        if self.callback: result = self.callback(context, result)
        return Response(text=json.dumps(result), model='fixture', input_tokens=10, output_tokens=5)


class Host:
    def __init__(self, directory): self.store = Store(directory); self.notes = {'a.md': 'Source A: the launch is in November.'}; self.calls = []
    def __call__(self, name, args, cancel):
        self.calls.append((name, copy.deepcopy(args)))
        if name.startswith('workflow.'): return self.store.handle(name, args)
        assert name == 'vault.read', 'research workers must never request writes, permissions or arbitrary tools'
        return {'exists': args['path'] in self.notes, 'content': self.notes.get(args['path'], '')}


def session(host, provider):
    return Session('session', '/fixture', RuntimeConfig(model='fixture', prices={
        'fixture': {'input': 1, 'cached_input': 0, 'output': 1}}), host, lambda event: None,
        provider_factory=lambda *args, **kwargs: provider,
        capabilities=('vault.read', 'workflow.read', 'workflow.write'))


def execute(s, events=None):
    return work.Runner(s, 'research', threading.Event(), lambda kind, **row: events.append(row) if events is not None else None).run()


def test_sequential_scoped_context_handoffs_durable_artifacts_and_idempotent_completion(tmp_path):
    host, provider = Host(tmp_path), Provider()
    s = session(host, provider); s.history = [{'role': 'user', 'content': 'Unrelated private conversation'}]
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition()})
        result = execute(s)
        assert result['state'] == 'completed' and len(provider.calls) == 3
        assert result['usage']['requests'] == 3 and result['usage']['input_tokens'] == 30
        assert result['usage']['in_flight'] == [] and result['usage']['cost_complete']
        for index, call in enumerate(provider.calls):
            assert len(call) == 2 and 'Unrelated private conversation' not in json.dumps(call)
            prompt = json.loads(call[-1]['content'])
            assert set(prompt['sources']) == {'a.md'}
            assert prompt['handoffs'] == ({f'order{index-1}': result['orders'][index-1]['result']} if index else {})
        assert all(o['result']['checks']['source_quotes_match'] and not o['result']['checks']['semantic_support_verified']
                   for o in result['orders'])
        assert execute(s)['state'] == 'completed' and len(provider.calls) == 3
        assert list(tmp_path.glob('*.json')) == [tmp_path / 'research.json']
    finally: s.close()


def test_process_loss_resumes_only_unfinished_orders_from_new_context(tmp_path):
    class Crash(BaseException): pass
    host, first = Host(tmp_path), Provider()
    s = session(host, first)
    work.create(s, {'workflow_id': 'research', 'definition': definition()})
    def stop(kind, **event): raise Crash()
    try:
        with pytest.raises(Crash): work.Runner(s, 'research', threading.Event(), stop).run()
    finally: s.close()
    assert len(first.calls) == 1
    provider = Provider(); reopened = session(Host(tmp_path), provider)
    try:
        result = execute(reopened)
        assert result['state'] == 'completed' and len(provider.calls) == 2
        assert result['orders'][0]['attempts'] == 1 and result['usage']['requests'] == 3
    finally: reopened.close()


def test_invalid_evidence_has_one_bounded_repair_and_never_completes(tmp_path):
    host = Host(tmp_path)
    def corrupt(context, result): result['evidence'][0]['quote'] = 'Invented quote'; return result
    provider = Provider(corrupt); s = session(host, provider)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition()})
        result = execute(s)
        assert result['state'] == 'needs_input' and len(provider.calls) == 2
        assert result['orders'][0]['result'] is None and result['orders'][1]['attempts'] == 0
        assert 'quote' in result['orders'][0]['errors'][0]
        assert json.loads(provider.calls[1][-1]['content'])['assignment']['errors']
    finally: s.close()


@pytest.mark.parametrize('count,expected', [(1, 'completed'), (2, 'budget_exhausted')])
def test_request_limit_is_aggregate_and_completion_at_the_limit_is_not_exhaustion(tmp_path, count, expected):
    host, provider = Host(tmp_path), Provider(); s = session(host, provider)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(count, {'max_requests': 1})})
        assert execute(s)['state'] == expected and len(provider.calls) == 1
        assert execute(s)['state'] == expected and len(provider.calls) == 1
    finally: s.close()


def test_pause_steering_and_cancel_fence_late_artifacts_and_successors(tmp_path):
    host = Host(tmp_path); s = None
    def pause(context, result):
        work.steer(s, {'workflow_id': 'research', 'action': 'pause', 'reason': 'Inspect the current findings'})
        return result
    provider = Provider(pause); s = session(host, provider)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition()})
        result = execute(s)
        assert result['state'] == 'paused' and len(provider.calls) == 1 and result['orders'][0]['result'] is None
        work.steer(s, {'workflow_id': 'research', 'action': 'revise', 'reason': 'Focus on the timeline',
                      'change': {'order_id': 'order0', 'question': 'Extract only dated evidence'}})
        provider.callback = None
        result = execute(s)
        assert result['state'] == 'completed' and 'Extract only dated evidence' in result['orders'][0]['result']['artifact']['content']
        work.steer(s, {'workflow_id': 'research', 'action': 'cancel', 'reason': 'Do not rerun this workflow'})
        with pytest.raises(work.Stopped): execute(s)
        assert len(provider.calls) == 4
    finally: s.close()


def test_source_revision_changes_preserve_finished_work_and_block_new_inference(tmp_path):
    host, provider = Host(tmp_path), Provider(); s = session(host, provider)
    work.create(s, {'workflow_id': 'research', 'definition': definition()})
    def edit_source(kind, **event): host.notes['a.md'] += ' Updated date.'
    try:
        result = work.Runner(s, 'research', threading.Event(), edit_source).run()
        assert result['state'] == 'interrupted' and len(provider.calls) == 1
        assert result['orders'][0]['state'] == 'completed' and 'Source changed' in result['error']
    finally: s.close()


def test_stopped_uncancellable_request_is_accounted_but_cannot_publish_or_overlap_resume(tmp_path):
    host, started, release, done = Host(tmp_path), threading.Event(), threading.Event(), threading.Event()
    def slow(context, result): started.set(); assert release.wait(5); return result
    provider = Provider(slow); s = session(host, provider); cancel = threading.Event()
    work.create(s, {'workflow_id': 'research', 'definition': definition()})
    def run():
        try: work.Runner(s, 'research', cancel, lambda *a, **k: None).run()
        finally: done.set()
    worker = threading.Thread(target=run); worker.start()
    try:
        assert started.wait(5)
        work.steer(s, {'workflow_id': 'research', 'action': 'pause', 'reason': 'Stop at this boundary'})
        cancel.set(); assert done.wait(5)
        with pytest.raises(work.Stopped, match='still finishing'): execute(s)
        release.set()
        worker.join(5)
        # The callback commits accounting before it removes its live reservation.
        for _ in range(200):
            if not work.Journal(s, 'research').read()['usage']['in_flight']: break
            threading.Event().wait(.01)
        record = work.Journal(s, 'research').read()
        assert record['orders'][0]['result'] is None and record['usage']['input_tokens'] == 10
        assert len(provider.calls) == 1
    finally: release.set(); s.close(); worker.join(5)


def test_a_second_workflow_cannot_start_while_a_stopped_request_is_still_finishing(tmp_path):
    """A reviewer's probe: pausing stops the runner, not the request already in flight, so the next
    workflow must be refused while that request is alive rather than run beside it."""
    host, started, release = Host(tmp_path), threading.Event(), threading.Event()
    def slow(context, result): started.set(); assert release.wait(5); return result
    provider = Provider(slow); s = session(host, provider)
    work.create(s, {'workflow_id': 'first', 'definition': definition(1)})
    work.create(s, {'workflow_id': 'second', 'definition': definition(1)})
    threads = []
    server = SimpleNamespace(workers_lock=threading.Lock(), reply=lambda *a, **k: None,
        send=lambda *a, **k: None, error=lambda *a, **k: None,
        start_worker=lambda fn: threads.append(threading.Thread(target=fn, daemon=True)) or threads[-1].start())
    try:
        assert dispatch(server, s, 'workflow.run', {'workflow_id': 'first'}, 1)
        assert started.wait(5)
        dispatch(server, s, 'workflow.control',
                 {'workflow_id': 'first', 'action': 'pause', 'reason': 'Stop at this boundary'}, 2)
        for worker in threads: worker.join(5)
        assert work.Journal(s, 'first').read()['desired'] == 'pause'
        with pytest.raises(ValueError, match='still finishing'):
            dispatch(server, s, 'workflow.run', {'workflow_id': 'second'}, 3)
        assert len(provider.calls) == 1
        release.set()
        for _ in range(400):
            if not work.in_flight(): break
            threading.Event().wait(.01)
        assert not work.in_flight()
        dispatch(server, s, 'workflow.run', {'workflow_id': 'second'}, 4)
        for worker in threads: worker.join(5)
        assert work.Journal(s, 'second').read()['state'] == 'completed'
        assert len(provider.calls) == 2
    finally:
        release.set(); s.close()


def test_run_ack_waits_for_durable_resume_but_not_model_completion(tmp_path):
    host, started, release, finished = Host(tmp_path), threading.Event(), threading.Event(), threading.Event()
    def hold(context, result):
        started.set()
        assert release.wait(5)
        finished.set()
        return result
    provider = Provider(); s = session(host, provider)
    work.create(s, {'workflow_id': 'research', 'definition': definition(2, {'max_requests': 1})})
    try:
        stopped = execute(s)
        assert stopped['state'] == 'budget_exhausted'
        work.steer(s, {'workflow_id': 'research', 'action': 'budget', 'reason': 'Resume the remaining assignment',
                       'change': {'max_requests': 3}})
        before = work.Journal(s, 'research').read()
        provider = Provider(hold)
        s.provider_factory = lambda *args, **kwargs: provider

        scheduled, replies, errors, events = [], [], [], []
        ack = threading.Event()
        def reply(ident, result):
            persisted = host.store.handle('workflow.read', {'workflow_id': 'research'})['state']
            replies.append((ident, result, persisted))
            ack.set()
        server = SimpleNamespace(workers_lock=threading.Lock(), reply=reply,
            error=lambda ident, error: errors.append((ident, error)), send=lambda event: events.append(event),
            start_worker=lambda fn: scheduled.append(fn))

        assert dispatch(server, s, 'workflow.run', {'workflow_id': 'research'}, 41)
        assert len(scheduled) == 1
        assert replies == [], 'run must not acknowledge merely because its worker was scheduled'

        worker = threading.Thread(target=scheduled[0], daemon=True)
        worker.start()
        assert ack.wait(5), 'run did not acknowledge after its durable resume transition'
        assert started.wait(5), 'worker did not reach the controlled provider boundary'
        assert len(replies) == 1 and not errors
        ident, result, persisted = replies[0]
        assert ident == 41 and result == {'started': True, 'workflow_id': 'research',
                                          'revision': persisted['revision'], 'state': 'running'}
        assert before['state'] == 'budget_exhausted'
        assert persisted['state'] == 'running' and persisted['desired'] == 'run'
        assert persisted['revision'] > before['revision']
        assert not finished.is_set(), 'acknowledgement must not wait for model completion'

        release.set(); worker.join(5)
        assert not worker.is_alive()
        final = work.Journal(s, 'research').read()
        assert final['state'] == 'completed' and final['usage']['in_flight'] == []
        assert not server.workflow_jobs and not s.lock.locked()
    finally:
        release.set(); s.close()


@pytest.mark.parametrize('preparation', ['missing', 'cancelled'])
def test_run_preparation_failure_errors_once_and_releases_admission(tmp_path, preparation):
    host, provider = Host(tmp_path), Provider(); s = session(host, provider)
    if preparation == 'cancelled':
        work.create(s, {'workflow_id': 'research', 'definition': definition(1)})
        work.steer(s, {'workflow_id': 'research', 'action': 'cancel', 'reason': 'Do not run this workflow'})

    scheduled, replies, errors = [], [], []
    error_seen = threading.Event()
    def error(ident, exc):
        errors.append((ident, exc)); error_seen.set()
    server = SimpleNamespace(workers_lock=threading.Lock(), reply=lambda ident, result: replies.append((ident, result)),
        error=error, send=lambda event: None,
        start_worker=lambda fn: scheduled.append(threading.Thread(target=fn, daemon=True)))
    try:
        assert dispatch(server, s, 'workflow.run', {'workflow_id': 'research'}, 42)
        assert len(scheduled) == 1
        scheduled[0].start()
        assert error_seen.wait(5), f'{preparation} workflow did not report its preparation failure'
        scheduled[0].join(5)
        assert not scheduled[0].is_alive()
        assert len(errors) == 1 and errors[0][0] == 42
        assert replies == [], 'a failed preparation must not also send a success acknowledgement'
        assert not server.workflow_jobs and not s.lock.locked()
    finally:
        s.close()


@pytest.mark.parametrize('bad', ['cycle', 'unknown', 'path', 'empty'])
def test_invalid_assignment_graph_and_source_scope_are_rejected(bad):
    spec = definition()
    if bad == 'cycle': spec['orders'][0]['depends_on'] = ['order2']
    elif bad == 'unknown': spec['orders'][1]['depends_on'] = ['missing']
    elif bad == 'path': spec['orders'][0]['inputs'] = ['../private.md']
    else: spec['orders'] = []
    with pytest.raises(ValueError): state.definition(spec)


def test_a_token_or_dollar_cap_bounds_starting_requests_rather_than_failing_finished_work(tmp_path):
    """The owner's decision, 2026-10-17: a token or dollar cap is a pre-flight limit, so one request may
    overshoot it and a run whose assignments all completed still reports completion — the true usage
    stays on the record beside the budget. `max_requests` has no such slack, because it is counted as
    the request begins (the case above)."""
    for key, budget in [('tokens', {'max_tokens': 1}), ('dollars', {'max_usd': 1e-6})]:
        directory = tmp_path / key; directory.mkdir()
        host, provider = Host(directory), Provider(); s = session(host, provider)
        try:
            work.create(s, {'workflow_id': 'research', 'definition': definition(1, budget)})
            result = execute(s)
            assert result['state'] == 'completed' and len(provider.calls) == 1
            used = result['usage']['input_tokens'] + result['usage']['output_tokens']
            assert used == 15
            if 'max_tokens' in budget: assert used > budget['max_tokens']
            else: assert result['usage']['usd_known'] > budget['max_usd'] > 0
            assert result['orders'][0]['result']['artifact']['content']
        finally: s.close()


def followup(decision='validate', inputs=None):
    return {'decision': decision, 'reason': 'The source claim needs a targeted check before drafting',
            'uncertainties': ['The launch date has not been corroborated'],
            'followup': {'question': 'Check the launch date against the assigned source',
                         'rationale': 'Resolve the uncertainty before completing the original draft',
                         'inputs': inputs or ['a.md'], 'criteria': {'artifact': 'Launch date check'}}}


def test_adaptive_prerequisite_preserves_original_work_and_delivers_its_actual_handoff(tmp_path):
    host = Host(tmp_path)
    def adapt(context, result):
        order = context['assignment']
        if order['id'] == 'order1' and not any(k.startswith('followup_') for k in context['handoffs']):
            return followup()
        return result
    provider = Provider(adapt); s = session(host, provider)
    spec = definition()
    try:
        work.create(s, {'workflow_id': 'research', 'definition': spec})
        result = execute(s)
        by_id = {o['id']: o for o in result['orders']}
        calls = [json.loads(c[-1]['content']) for c in provider.calls]
        assert result['state'] == 'completed' and result['adaptations'] == 1
        assert [c['assignment']['id'] for c in calls] == ['order0', 'order1', 'followup_4', 'order1', 'order2']
        assert by_id['order0']['attempts'] == 1
        assert by_id['order1']['question'] == spec['orders'][1]['question']
        assert by_id['order1']['criteria']['artifact'] == spec['orders'][1]['criteria']['artifact']
        assert by_id['order1']['depends_on'] == ['order0', 'followup_4']
        assert calls[3]['handoffs']['followup_4'] == by_id['followup_4']['result']
        assert set(calls[2]['handoffs']) == {'order0'}
        assert calls[3]['limits']['adaptations_remaining'] == 2
        assert all(c['objective'] == spec['objective'] for c in calls)
        decision = next(d for d in result['decisions'] if d['action'] == 'validate')
        assert decision['followup_id'] == 'followup_4' and decision['uncertainties']
        assert result['usage']['requests'] == 5 and result['usage']['input_tokens'] == 50
        assert not any(name != 'vault.read' and not name.startswith('workflow.') for name, _ in host.calls)
    finally: s.close()


def test_adaptation_budget_pause_and_process_loss_keep_completed_work_and_pending_plan(tmp_path):
    host = Host(tmp_path)
    provider = Provider(lambda context, result: followup('gather') if context['assignment']['id'] == 'order1' else result)
    s = session(host, provider)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(2, {'max_requests': 2})})
        result = execute(s)
        assert result['state'] == 'budget_exhausted' and result['adaptations'] == 1
        assert result['orders'][0]['state'] == 'completed'
        assert next(o for o in result['orders'] if o['id'] == 'order1')['state'] == 'queued'
        assert result['orders'][1]['id'] == 'followup_3' and result['orders'][1]['attempts'] == 0
    finally: s.close()
    fresh = session(Host(tmp_path), Provider())
    try:
        work.steer(fresh, {'workflow_id': 'research', 'action': 'budget', 'reason': 'Finish the inserted check and original draft',
                           'change': {'max_requests': 4}})
        resumed = execute(fresh)
        assert resumed['state'] == 'completed' and resumed['usage']['requests'] == 4
        assert resumed['orders'][0]['attempts'] == 1
        assert [json.loads(c[-1]['content'])['assignment']['id'] for c in fresh.provider_factory(fresh.config).calls] == ['followup_3', 'order1']
    finally: fresh.close()


def test_repeated_followup_requests_are_bounded_and_never_claim_completion(tmp_path):
    host, provider = Host(tmp_path), Provider(lambda context, result: followup())
    s = session(host, provider)
    try:
        spec = definition(1); spec['max_adaptations'] = 2
        work.create(s, {'workflow_id': 'research', 'definition': spec})
        result = execute(s)
        assert result['state'] == 'needs_input' and result['adaptations'] == 2
        assert len(provider.calls) == 3 and len(result['orders']) == 3
        assert not any(o['state'] == 'completed' for o in result['orders'])
        assert result['decisions'][-1]['outcome'] == 'limit_reached'
        assert 'limit reached' in result['error']
    finally: s.close()


def test_cancellation_fences_an_adaptive_proposal_before_it_changes_remaining_work(tmp_path):
    assert state.check_result(followup(), state.definition(definition(1))['orders'][0], {})['decision'] == 'validate'
    host = Host(tmp_path); s = None
    def cancel_before_result(context, result):
        if context['assignment']['id'] == 'order1':
            work.steer(s, {'workflow_id': 'research', 'action': 'cancel', 'reason': 'Stop the remaining research'})
            return followup()
        return result
    provider = Provider(cancel_before_result); s = session(host, provider)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(2)})
        result = execute(s)
        assert result['state'] == 'cancelled' and result['adaptations'] == 0
        assert len(result['orders']) == 2 and len(provider.calls) == 2
        assert result['orders'][0]['state'] == 'completed'
        assert result['orders'][1]['result'] is None
    finally: s.close()


@pytest.mark.parametrize('change', [{'inputs': ['private.md']}, {'skills': ['shell']}, {'depends_on': ['order0']}])
def test_model_followups_cannot_expand_source_authority_or_choose_dependencies(change):
    order = state.definition(definition(1))['orders'][0]
    assert state.check_result(followup(), order, {})['followup']['inputs'] == ['a.md']
    result = followup(); result['followup'].update(change)
    with pytest.raises(ValueError): state.check_result(result, order, {})


def test_research_settings_choose_the_model_and_the_default_request_limit(tmp_path):
    host, provider, configs = Host(tmp_path), Provider(), []
    config = RuntimeConfig(model='fixture', research_model='worker-model', research_max_requests=7,
                           prices={'worker-model': {'input': 1, 'cached_input': 0, 'output': 1}})
    s = Session('session', '/fixture', config, host, lambda event: None,
                provider_factory=lambda cfg, **kwargs: configs.append(cfg) or provider,
                capabilities=('vault.read', 'workflow.read', 'workflow.write'))
    try:
        record = work.create(s, {'workflow_id': 'research', 'definition': definition(1)})
        assert record['budget'] == {'max_requests': 7}
        assert work.create(s, {'workflow_id': 'named', 'definition': definition(1, {'max_requests': 2})})['budget'] == {'max_requests': 2}
        assert execute(s)['state'] == 'completed'
        assert configs and all(c.model == 'worker-model' for c in configs)
    finally: s.close()
    unlimited = Session('session', '/fixture', RuntimeConfig(model='fixture', research_max_requests=0), Host(tmp_path / 'other'),
                        lambda event: None, provider_factory=lambda *a, **k: provider, capabilities=('vault.read', 'workflow.read', 'workflow.write'))
    try: assert work.create(unlimited, {'workflow_id': 'research', 'definition': definition(1)})['budget'] == {}
    finally: unlimited.close()
