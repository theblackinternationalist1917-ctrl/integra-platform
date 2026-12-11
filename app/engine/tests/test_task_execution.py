"""Execution contracts: concurrency, exact recovery, durable steering, and honest completion."""
import json
import threading
from dataclasses import replace
from integra_runtime import tasks
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, ToolCall, StubProvider
from integra_runtime.verifiers import RulesJudgments
from test_runtime_tasks import Host, CAPS, done

ITEM = {'task': 'Analyze evidence', 'instructions': 'Analyze the supplied material.', 'prompt': 'Source excerpt.'}
def call(name, args, ident='call'):
    return Response(tool_calls=[ToolCall(ident, name, args)], input_tokens=10, output_tokens=3)

def make(tmp_path, main, helper=None, **values):
    store = tasks.TaskStore(tmp_path / 'journal.json'); host = Host(tmp_path, store); events = []; models = []
    config = RuntimeConfig.from_dict({'model': 'main', 'research_model': 'helper', 'verifier': 'rules', **values})
    def factory(config, **kw):
        models.append(config.model)
        return helper() if config.model == 'helper' else main
    s = Session('s', 'v', config, host, events.append, provider_factory=factory,
                capabilities=(*CAPS, 'task.children'))
    s.general = True
    return s, store, events, models


def test_helpers_run_in_parallel_on_explicit_model_with_isolated_contexts(tmp_path):
    barrier = threading.Barrier(2); prompts = []
    class Helper:
        def complete(self, messages, tools):
            assert tools == []
            prompts.append(messages)
            barrier.wait(timeout=3)
            return Response(text='Independent finding', input_tokens=12, output_tokens=4)
    main = StubProvider(call('run_workers', {'assignments': [ITEM, {**ITEM, 'task': 'Independent review'}]}), Response(text='Combined result'))
    s, store, events, models = make(tmp_path, main, Helper)
    try:
        s.run('t', 'Compare the evidence', task={'id': 'parent'})
        saved = store.read('parent')
        assert len(prompts) == 2 and prompts[0] is not prompts[1]
        assert models.count('helper') == 2 and models.count('main') >= 1
        assert all(c['state'] == 'completed' for c in saved['children'].values())
        assert all(c['spec']['prompt'] == ITEM['prompt'] for c in saved['children'].values())
        assert saved['usage']['requests'] == 4
        assert done(events)['task_state'] == 'completed'
        assert len([e for e in events if e['type'] == 'task_progress']) == 4
    finally: s.close()


def test_failed_helper_can_resume_with_exact_saved_input_after_restart(tmp_path):
    class Broken:
        def complete(self, messages, tools): raise RuntimeError('Temporary failure')
    main = StubProvider(call('run_workers', {'assignments': [ITEM]}), Response(text='Unfinished'))
    s, store, events, _ = make(tmp_path, main, Broken)
    s.run('one', 'Analyze evidence', task={'id': 'parent'}); s.close()
    assert done(events)['task_state'] == 'incomplete'
    ident = next(iter(store.read('parent')['children']))
    seen = []
    class Recovered:
        def complete(self, messages, tools):
            seen.append(messages)
            return Response(text='Recovered finding', input_tokens=8, output_tokens=4)
    main = StubProvider(call('retry_task_work', {'child_ids': [ident]}), Response(text='Delivered'))
    s, store, events, _ = make(tmp_path, main, Recovered)
    try:
        s.run('two', 'Continue the saved task.', task={'id': 'parent'})
        assert seen[0][-1]['content'] == ITEM['prompt']
        assert store.read('parent')['children'][ident]['result']['output'] == 'Recovered finding'
        assert done(events)['task_state'] == 'completed'
    finally: s.close()


def test_completed_helper_is_not_called_again_on_retry(tmp_path):
    helper_calls = []
    class Helper:
        def complete(self, messages, tools):
            helper_calls.append(messages)
            return Response(text='Saved finding', input_tokens=8, output_tokens=4)
    s, store, _, _ = make(tmp_path, StubProvider(call('run_workers', {'assignments': [ITEM]}), Response(text='Done')), Helper)
    s.run('one', 'Analyze evidence', task={'id': 'parent'}); s.close()
    ident = next(iter(store.read('parent')['children']))
    s, store, events, _ = make(tmp_path, StubProvider(call('retry_task_work', {'child_ids': [ident]}), Response(text='Done')), Helper)
    try:
        s.run('two', 'Continue', task={'id': 'parent'})
        assert len(helper_calls) == 1
        assert done(events)['task_state'] == 'completed'
    finally: s.close()


def test_steering_arriving_during_inference_is_applied_before_final_answer(tmp_path):
    entered, release = threading.Event(), threading.Event()
    class Main:
        def __init__(self): self.calls = 0
        def complete(self, messages, tools, **kwargs):
            self.calls += 1
            if self.calls == 1:
                entered.set(); assert release.wait(3)
                return Response(text='Old answer')
            assert messages[-1] == {'role': 'user', 'content': 'Focus on primary sources.'}
            return Response(text='Revised answer')
    s, store, events, _ = make(tmp_path, Main())
    thread = threading.Thread(target=s.run, args=('t', 'Research the topic'), kwargs={'task': {'id': 'parent'}})
    thread.start(); assert entered.wait(3)
    with s.control_lock:
        s.task.begin()
        store.journal('parent', {'type': 'steer', 'id': 'direction', 'message': 'Focus on primary sources.'})
    release.set(); thread.join(5)
    try:
        assert not thread.is_alive()
        assert [e['text'] for e in events if e['type'] == 'answer'] == ['Revised answer']
        assert store.read('parent')['objective'] == 'Research the topic'
        assert store.read('parent')['steering'][0]['id'] == 'direction'
        assert done(events)['task_state'] == 'completed'
    finally: s.close()


def test_late_unapplied_direction_prevents_false_completed_state(tmp_path):
    store = tasks.TaskStore(tmp_path / 'journal.json')
    store.journal('t', {'type': 'begin', 'assignment': 'a', 'objective': 'Original'})
    store.journal('t', {'type': 'steer', 'id': 'new', 'message': 'One more requirement'})
    store.journal('t', {'type': 'state', 'assignment': 'a', 'state': 'completed', 'steering_seen': []})
    assert store.read('t')['state'] == 'incomplete'


def test_pause_preserves_plan_and_resumes_without_cancelling_task(tmp_path):
    entered, release = threading.Event(), threading.Event()
    class Main:
        def __init__(self): self.calls = 0
        def complete(self, messages, tools, **kw):
            self.calls += 1
            if self.calls == 1: return call('update_task_plan', {'steps': [{'title': 'Prepare report', 'state': 'running'}]})
            entered.set(); assert release.wait(3); return Response(text='Late response')
    s, store, events, _ = make(tmp_path, Main())
    thread = threading.Thread(target=s.run, args=('one', 'Prepare report'), kwargs={'task': {'id': 'parent'}})
    thread.start(); assert entered.wait(3)
    s.pause_requested = True; s.cancel.set(); release.set(); thread.join(5)
    assert done(events)['task_state'] == 'interrupted'
    assert store.read('parent')['desired'] == 'run'; s.close()
    main = StubProvider(call('update_task_plan', {'steps': [{'title': 'Prepare report', 'state': 'completed'}]}), Response(text='Report'))
    s, store, events, _ = make(tmp_path, main)
    try:
        s.run('two', 'Continue', task={'id': 'parent'})
        assert done(events)['task_state'] == 'completed'
        assert store.read('parent')['objective'] == 'Prepare report'
    finally: s.close()


def test_no_classifier_is_called_to_choose_main_or_recovery_model(tmp_path):
    class Judge(RulesJudgments):
        def escalation(self, *args): raise AssertionError('Classifier routing must not run')
    s, _, events, models = make(tmp_path, StubProvider(Response(text='Answer')), escalation_model='recovery')
    s.general = False; s.judge_factory = Judge
    try:
        s.run('t', 'A complicated-looking question', task={'id': 'parent'})
        assert done(events)['status'] == 'completed' and models == ['main']
    finally: s.close()


def test_subscription_helpers_use_the_same_host_adapter_as_the_main_model(tmp_path):
    store = tasks.TaskStore(tmp_path / 'journal.json'); base = Host(tmp_path, store); events = []; seen = []
    def host(name, args, cancel):
        if name == 'subscription.complete':
            seen.append(args['model'])
            if args['model'] == 'helper':
                return {'text': 'Finding from subscription helper', 'input_tokens': 10, 'output_tokens': 5, 'tokens_complete': True}
            if len(seen) == 1:
                return {'text': '', 'tool_calls': [{'id': 'delegate', 'name': 'run_workers', 'arguments': {'assignments': [ITEM]}}], 'input_tokens': 10, 'output_tokens': 5, 'tokens_complete': True}
            return {'text': 'Combined subscription answer', 'input_tokens': 10, 'output_tokens': 5, 'tokens_complete': True}
        return base(name, args, cancel)
    def forbidden(*a, **kw): raise AssertionError('Subscription must not take the API-key path')
    s = Session('s', 'v', RuntimeConfig(provider='chatgpt-plan', model='main', research_model='helper', verifier='rules'),
                host, events.append, provider_factory=forbidden, capabilities=(*CAPS, 'task.children'))
    s.general = True
    try:
        s.run('t', 'Analyze evidence', task={'id': 'parent'})
        assert seen == ['main', 'helper', 'main']
        assert done(events)['task_state'] == 'completed'
    finally: s.close()


def test_duplicate_assignments_are_reused_without_duplicate_paid_requests(tmp_path):
    calls = []
    class Helper:
        def complete(self, messages, tools):
            calls.append(messages)
            return Response(text='One finding', input_tokens=8, output_tokens=4)
    main = StubProvider(call('run_workers', {'assignments': [ITEM, ITEM]}), Response(text='Done'))
    s, store, events, _ = make(tmp_path, main, Helper)
    try:
        s.run('t', 'Analyze', task={'id': 'parent'})
        assert len(calls) == 1 and len(store.read('parent')['children']) == 1
        assert done(events)['task_state'] == 'completed'
    finally: s.close()


def test_token_budget_serializes_helpers_until_usage_is_known(tmp_path):
    import time
    lock = threading.Lock(); active = 0; maximum = 0
    class Helper:
        def complete(self, messages, tools):
            nonlocal active, maximum
            with lock: active += 1; maximum = max(maximum, active)
            time.sleep(.03)
            with lock: active -= 1
            return Response(text='Finding', input_tokens=8, output_tokens=4)
    main = StubProvider(call('run_workers', {'assignments': [ITEM, {**ITEM, 'task': 'Other analysis'}]}), Response(text='Done'))
    s, _, events, _ = make(tmp_path, main, Helper)
    try:
        s.run('t', 'Analyze', task={'id': 'parent', 'budget': {'max_tokens': 1000}})
        assert maximum == 1 and done(events)['task_state'] == 'completed'
    finally: s.close()


def test_unfinished_plan_is_not_reported_as_complete(tmp_path):
    main = StubProvider(call('update_task_plan', {'steps': [{'title': 'Write the report', 'state': 'blocked'}]}), Response(text='Need more information.'))
    s, store, events, _ = make(tmp_path, main)
    try:
        s.run('t', 'Prepare a report', task={'id': 'parent'})
        assert done(events)['task_state'] == 'incomplete'
        assert store.read('parent')['plan'][0]['state'] == 'blocked'
    finally: s.close()
