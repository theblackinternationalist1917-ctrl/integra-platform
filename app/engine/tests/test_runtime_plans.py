"""Assistant-created plans use the Goals planner and persist only checked results."""
import json
import threading
import pytest
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall
from integra_runtime.demo import DemoJudgments

PLAN = {'title':'Move house','summary':'Prepare and move','branches':[
    {'title':'Prepare','summary':'Get ready','goals':[{'title':'Pack','detail':'Label boxes',
      'kind':'task','offset_days':3,'sources':['n.md'],'children':[]}]}]}

def without_identity(value):
    """The plan a model wrote, with the host-assigned ids, revision and dependency edges removed."""
    if isinstance(value, dict):
        return {k: without_identity(v) for k, v in value.items() if k not in ('id', 'revision', 'depends_on')}
    if isinstance(value, list): return [without_identity(v) for v in value]
    return value

def setup(planner=None, capabilities=('goals.create',)):
    saved, events = [], []
    assistant = StubProvider(Response(tool_calls=[ToolCall('r','read_note',{'path':'n.md'})]),
                             Response(tool_calls=[ToolCall('p','create_plan',
        {'request':'Move house in a week','horizon_days':7})]), Response(text='Your plan is saved in Goals.'))
    planner = planner or StubProvider(Response(text=json.dumps(PLAN)))
    providers = iter((assistant, planner))
    def host(name, args, cancel):
        if name == 'vault.search': return []
        if name == 'vault.read': return {'path':'n.md','content':'Keep books in labelled boxes.'}
        if name == 'goals.create': saved.append(args); return {'id':'p1','title':args['plan']['title']}
        raise AssertionError(name)
    session = Session('s','/nowhere',RuntimeConfig.from_dict({'verifier':'rules'}),host,events.append,
                      provider_factory=lambda *a,**kw: next(providers),judge_factory=DemoJudgments,
                      capabilities=capabilities)
    return session, saved, events, assistant, planner

def test_assistant_plan_uses_checked_planner_retained_material_and_host_storage():
    s, saved, events, assistant, planner = setup()
    try: s.run('t','Create an Integra plan to move house',{'path':'n.md'})
    finally: s.close()
    assert events[-1]['status'] == 'completed'
    saved_plan = saved[0]['plan']
    assert saved[0]['request'] == 'Move house in a week'
    assert without_identity(saved_plan) == PLAN
    assert saved_plan['revision'] == 0
    assert saved_plan['branches'][0]['id'] and saved_plan['branches'][0]['goals'][0]['id']
    assert saved[0]['sources'][0]['name'] == 'n.md'
    assert 'Keep books' in planner.calls[0]['messages'][-1]['content']
    result=json.loads(assistant.calls[2]['messages'][-1]['content'])
    assert result['ok'] and result['plan']['id'] == 'p1'
    assert any(e['type']=='plan_created' and e['plan_id']=='p1' for e in events)
    s, saved, _, _, _ = setup()
    try:
        s.prepare('large'); s.provider_factory(s.config)  # consume the assistant; the next provider is the planner
        s.evidence={str(i):{'path':f'{i}.md','text':'x'*6000} for i in range(45)}
        s.tool_create_plan({'request':'Make a reading plan'},'Create a plan from these notes')
        assert sum(len(source['text']) for source in saved[0]['sources']) <= 120000
    finally: s.close()

def test_plan_tool_is_unavailable_without_host_capability():
    s, saved, events, assistant, _ = setup(capabilities=())
    try: s.run('t','Create a plan')
    finally: s.close()
    names=[t['function']['name'] for t in assistant.calls[0]['tools']]
    assert not any(name in names for name in ('create_plan','list_plans','read_plan'))
    assert saved == []

def test_the_assistant_can_see_the_plans_a_person_already_has():
    """A plan lives in the host's Goals store, not in the vault, so no vault tool reaches it: with
    the host's `goals.list`/`goals.read` the assistant gets `list_plans` and `read_plan`, and what it
    sees is what the host returns — not a second copy of the plans kept in the engine."""
    rows={'plans':[{'plan':'p1','title':'Move house','goals':3,'done':1,'next_due':'2026-10-10'}]}
    detail={'plan':{'title':'Move house','plan':'p1','branches':[{'title':'Prepare','goals':[]}]}}
    asked=[]
    assistant=StubProvider(
        Response(tool_calls=[ToolCall('l','list_plans',{})]),
        Response(tool_calls=[ToolCall('r','read_plan',{'plan':'Move house'})]),
        Response(text='You have one plan, Move house.'))
    planner=StubProvider(Response(text=json.dumps(PLAN)))
    providers=iter((assistant,planner))
    def host(name,args,cancel):
        if name=='vault.search': return []
        if name=='vault.read': return {'path':'n.md','content':'Keep books in labelled boxes.'}
        if name=='goals.list': asked.append(('list',args)); return rows
        if name=='goals.read': asked.append(('read',args)); return detail
        raise AssertionError(name)
    events=[]
    s=Session('s','/nowhere',RuntimeConfig.from_dict({'verifier':'rules'}),host,events.append,
              provider_factory=lambda *a,**kw: next(providers),judge_factory=DemoJudgments,
              capabilities=('goals.list','goals.read'))
    try: s.run('t','what plans do I have?')
    finally: s.close()
    assert events[-1]['status']=='completed'
    names=[t['function']['name'] for t in assistant.calls[0]['tools']]
    assert 'list_plans' in names and 'read_plan' in names and 'create_plan' not in names
    assert asked==[('list',{}),('read',{'plan':'Move house'})]
    seen=json.loads(assistant.calls[1]['messages'][-1]['content'])
    assert seen['plans'][0]['next_due']=='2026-10-10' and seen['note']
    assert json.loads(assistant.calls[2]['messages'][-1]['content'])['plan']['title']=='Move house'

def test_malformed_planner_reply_cannot_create_a_plan():
    s, saved, events, _, _ = setup(StubProvider(Response(text='{}'),Response(text='{}')))
    try: s.run('t','Create a plan')
    finally: s.close()
    assert saved == [] and not any(e['type']=='plan_created' for e in events)

def test_cancelling_plan_generation_never_sends_a_save_to_the_host():
    entered, release = threading.Event(), threading.Event()
    class Slow:
        def complete(self,*args,**kwargs):
            entered.set(); release.wait(5); return Response(text=json.dumps(PLAN))
    s, saved, events, _, _ = setup(Slow())
    worker = threading.Thread(target=s.run,args=('t','Create a plan'))
    worker.start(); assert entered.wait(3); s.cancel.set(); worker.join(3); release.set(); s.close()
    assert not worker.is_alive() and saved == [] and events[-1]['status']=='cancelled'

def test_planner_rejects_a_tree_that_exceeds_the_total_goal_limit():
    from integra_runtime.goals import check_plan
    goal=PLAN['branches'][0]['goals'][0]
    huge={**goal,'children':[{**goal,'children':[goal]*12}]*12}
    with pytest.raises(ValueError,match='500 goals'):
        check_plan({**PLAN,'branches':[{'title':'B','goals':[huge]*4}]},[],('task','milestone'),90)

def test_planner_preserves_deliberate_canvas_positions_and_rejects_invalid_coordinates():
    from integra_runtime.goals import check_plan
    made=json.loads(json.dumps(PLAN))
    made['branches'][0]['position']={'x':70,'y':128}
    goal=made['branches'][0]['goals'][0]
    goal['position']={'x':310,'y':128}
    checked=check_plan(made,['n.md'],('task','milestone'),90)
    assert checked['branches'][0]['position']=={'x':70,'y':128}
    assert checked['branches'][0]['goals'][0]['position']=={'x':310,'y':128}
    for invalid in ({'x':float('inf'),'y':0},{'x':True,'y':0},{'x':100001,'y':0},{'x':0}):
        goal['position']=invalid
        with pytest.raises(ValueError,match='position needs finite'):
            check_plan(made,['n.md'],('task','milestone'),90)

def test_assistant_canvas_tool_reads_positions_and_routes_presentation_edits_to_the_host():
    detail={'plan':{'plan':'p1','title':'Move house','canvas_revision':123456,
                   'canvas':{'positions':{'pack':{'x':310,'y':128}},'connections':[]}}}
    edit={'plan':'p1','revision':123456,'positions':{'pack':{'x':-250,'y':400}},
          'connections':[{'from':'pack','to':'move','fromSide':'bottom','toSide':'top','style':'straight',
                          'waypoints':[{'x':-250,'y':550}]}],
          'routes':[{'from':'branch','to':'pack','style':'freehand','hidden':True,
                     'fromAnchor':{'x':0,'y':1},'toAnchor':{'x':0,'y':-1},
                     'points':[{'x':0,'y':34},{'x':30,'y':100},{'x':0,'y':171}],'color':'blue','width':4}],
          'drawings':[{'id':'outline','points':[{'x':10,'y':20},{'x':30,'y':40}], 'color':'muted','width':3}]}
    assistant=StubProvider(Response(tool_calls=[ToolCall('r','read_plan',{'plan':'p1'})]),
                           Response(tool_calls=[ToolCall('c','update_plan_canvas',edit)]),
                           Response(text='Arranged your plan.'))
    asked=[]
    def host(name,args,cancel):
        if name=='vault.search': return []
        if name=='goals.read': asked.append((name,args)); return detail
        if name=='goals.canvas': asked.append((name,args)); return {'ok':True,'plan':'p1'}
        raise AssertionError(name)
    events=[]
    s=Session('s','/nowhere',RuntimeConfig.from_dict({'verifier':'rules'}),host,events.append,
              provider_factory=lambda *a,**kw:assistant,judge_factory=DemoJudgments,
              capabilities=('goals.list','goals.read','goals.canvas'))
    try: s.run('t','Move Pack lower and connect it to Move',{'goal_plan':{'plan':'p1','selected':'pack'}})
    finally: s.close()
    assert events[-1]['status']=='completed'
    tools={t['function']['name']:t['function'] for t in assistant.calls[0]['tools']}
    assert 'update_plan_canvas' in tools
    assert 'visual' in tools['update_plan_canvas']['description']
    assert asked==[('goals.read',{'plan':'p1'}),('goals.canvas',edit)]
    context=next(m['content'] for m in assistant.calls[0]['messages'] if 'goal canvas open' in m.get('content',''))
    assert 'pack' in context and '310' not in context and '123456' not in context
    assert 'read_plan' in context
    assert json.loads(assistant.calls[2]['messages'][-1]['content'])['ok']

def test_canvas_tool_requires_both_edit_and_read_capabilities():
    from integra_runtime.tools import validate_call
    for capabilities in ((), ('goals.canvas',), ('goals.list','goals.read')):
        s,_,_,_,_=setup(capabilities=capabilities)
        try:
            with pytest.raises(ValueError,match='unavailable'):
                validate_call('update_plan_canvas',{'plan':'p1','revision':1},False,s.plans)
        finally: s.close()
