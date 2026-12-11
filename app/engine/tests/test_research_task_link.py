"""Research executes as canonical task children, with a recoverable draft projection."""
import copy
import threading
import pytest
from integra_runtime import tasks, workorders as work
from test_workorders import Host, Provider, session, definition, execute


class LinkedHost(Host):
    def __init__(self,directory):
        super().__init__(directory/'workflows');self.tasks=tasks.TaskStore(directory/'tasks.json');self.fail_projection=False
    def __call__(self,name,args,cancel):
        if name.startswith('task.'):return self.tasks.handle(name,args)
        if self.fail_projection and name=='workflow.write' and any(o.get('result') for o in args['state']['orders']):
            self.fail_projection=False;raise RuntimeError('Lost workflow projection')
        return super().__call__(name,args,cancel)


def linked(tmp_path,provider=None):
    host=LinkedHost(tmp_path);s=session(host,provider or Provider())
    s.capabilities.update(['task.read','task.journal','task.children'])
    return host,s


def test_research_root_children_usage_and_private_artifacts_share_one_task(tmp_path):
    host,s=linked(tmp_path)
    try:
        created=work.create(s,{'workflow_id':'research','definition':definition(2)})
        assert created['task_id']=='research'
        result=execute(s);parent=host.tasks.read('research')
        assert result['state']==parent['state']=='completed'
        assert len(parent['children'])==2
        assert parent['usage']['requests']==result['usage']['requests']==2
        assert parent['usage']['input_tokens']==result['usage']['input_tokens']==20
        assert all(c['state']=='completed' and c['result']['artifact'] for c in parent['children'].values())
        assert not any(name=='vault.apply' for name,_ in host.calls)
    finally:s.close()


def test_existing_parent_budget_stops_second_child_dispatch(tmp_path):
    provider=Provider();host,s=linked(tmp_path,provider)
    host.tasks.journal('parent',{'type':'begin','assignment':'root','objective':'Parent','budget':{'max_requests':1}})
    try:
        work.create(s,{'workflow_id':'research','task_id':'parent','definition':definition(2)})
        result=execute(s)
        assert result['state']=='budget_exhausted'
        assert len(provider.calls)==1
        assert host.tasks.read('parent')['usage']['requests']==1
        assert host.tasks.read('parent')['objective']=='Parent'
    finally:s.close()


def test_parent_cancel_fences_late_result_but_retains_actual_usage(tmp_path):
    host,s=linked(tmp_path)
    provider=Provider(lambda context,result:(host.tasks.cancel('research'),result)[1]);s.provider_factory=lambda *a,**k:provider
    try:
        work.create(s,{'workflow_id':'research','definition':definition(1)})
        result=execute(s);parent=host.tasks.read('research')
        assert result['state']=='cancelled' and result['orders'][0]['result'] is None
        assert parent['usage']['input_tokens']==10
        assert all(c['state']=='cancelled' and not c.get('result') for c in parent['children'].values())
    finally:s.close()


def test_lost_projection_recovers_canonical_result_without_another_model_call(tmp_path):
    provider=Provider();host,s=linked(tmp_path,provider)
    try:
        work.create(s,{'workflow_id':'research','definition':definition(1)})
        host.fail_projection=True
        first=execute(s)
        assert first['state']=='interrupted'
        assert next(iter(host.tasks.read('research')['children'].values()))['result']['artifact']
        assert len(provider.calls)==1
        second=execute(s)
        assert second['state']=='completed'
        assert second['orders'][0]['result']['artifact']
        assert len(provider.calls)==1 and second['usage']['requests']==1
    finally:s.close()
