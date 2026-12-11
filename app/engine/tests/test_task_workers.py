import threading
import time
import pytest
from integra_runtime import tasks, worker_run, task_workers
from integra_runtime.task_context import TaskContext
from integra_runtime.workers import Registry
from integra_runtime.providers import Response, ToolCall
from test_runtime_tasks import Host, session, done

ITEM={'task':'Analyze text','instructions':'Analyze the supplied text','prompt':'Supplied text.'}


def test_chat_helper_requests_share_canonical_budget_and_are_counted_once(tmp_path):
    store=tasks.TaskStore(tmp_path/'tasks.json');host=Host(tmp_path,store)
    calls=Response(tool_calls=[ToolCall('helpers','run_workers',{'assignments':[ITEM, {**ITEM,'task':'Other analysis'}]})],input_tokens=10,output_tokens=5)
    first=Response(text='First helper draft',input_tokens=11,output_tokens=5)
    second=Response(text='Second helper draft',input_tokens=12,output_tokens=5)
    s,events,provider=session(host,calls,first,second,Response(text='Final answer',input_tokens=13,output_tokens=5))
    s.capabilities.add('task.children')
    try:
        s.run('t1','Analyze the supplied text',task={'id':'parent','budget':{'max_requests':3}})
        record=store.read('parent')
        assert record['usage']['requests']==3
        assert record['usage']['input_tokens']==33
        assert len(record['children'])==2
        assert all(c['result']['output'].endswith('draft') for c in record['children'].values())
        assert done(events)['task_state']=='budget_exhausted'
        assert 'Parent request:' in provider.calls[1]['messages'][0]['content']
        assert 'Analyze the supplied text' in provider.calls[1]['messages'][0]['content']
        assert not host.writes
    finally:s.close()


def test_saved_helper_is_reused_after_restart(tmp_path):
    store=tasks.TaskStore(tmp_path/'tasks.json');store.journal('parent',{'type':'begin','assignment':'a','objective':'Analysis'})
    context=TaskContext(store.handle,'parent',prefix='worker');calls=[]
    def adapter(*args):calls.append(1);return {'output':'saved','usage':{'input_tokens':1,'output_tokens':2,'usd':0}}
    one=worker_run.run(Registry(),[{**ITEM,'scope':[],'output':'helper'}],owner='parent',adapter=adapter,task=context)
    store=tasks.TaskStore(tmp_path/'tasks.json');context=TaskContext(store.handle,'parent',prefix='worker')
    two=worker_run.run(Registry(),[{**ITEM,'scope':[],'output':'helper'}],owner='parent',adapter=adapter,task=context)
    assert calls==[1] and two['ran'][0]['cached'] and two['ran'][0]['output']=='saved'
    assert store.read('parent')['usage']['requests']==1


def test_parent_cancel_returns_while_backend_is_running_then_records_late_usage(tmp_path):
    store=tasks.TaskStore(tmp_path/'tasks.json');store.journal('parent',{'type':'begin','assignment':'a','objective':'Analysis'})
    context=TaskContext(store.handle,'parent',prefix='worker');registry=Registry(limit=1)
    entered,release,finished=threading.Event(),threading.Event(),threading.Event();box={}
    def adapter(item,stop):entered.set();release.wait(3);return {'output':'late','usage':{'input_tokens':11,'output_tokens':5,'usd':.1}}
    def run():box['result']=worker_run.run(registry,[{**ITEM,'scope':[],'output':'helper'}],owner='parent',adapter=adapter,task=context);finished.set()
    thread=threading.Thread(target=run);thread.start()
    try:
        assert entered.wait(1)
        store.cancel('parent')
        assert finished.wait(1)
        assert registry.summary()['executing']
        assert not next(iter(store.read('parent')['children'].values())).get('result')
        release.set();thread.join(2)
        for _ in range(50):
            if store.read('parent')['usage']['input_tokens']==11 and not registry.summary()['executing']:break
            time.sleep(.02)
        assert store.read('parent')['usage']['input_tokens']==11
        assert not registry.summary()['executing']
    finally:release.set();thread.join(3)
