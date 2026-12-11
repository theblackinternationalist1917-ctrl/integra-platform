import copy
import json
import subprocess
from pathlib import Path
import pytest
from integra_runtime import tasks
from integra_runtime.task_context import TaskContext, Refused

ROOT=Path(__file__).resolve().parents[1]
GUI=ROOT.parent if (ROOT.parent/'src/main/tasks.js').is_file() else ROOT.parent/'Integra GUI'
BEGIN={'type':'begin','assignment':'root','objective':'Research','budget':{'max_requests':2}}
CHILD={'type':'child.begin','child_id':'w:one:v1','binding':'abc','kind':'research','objective':'Read sources','capabilities':['private_draft'],'budget':{}}
REQ={'type':'child.request','child_id':'w:one:v1','request_id':'r1'}
RECEIPT={'type':'child.receipt','child_id':'w:one:v1','request_id':'r1','usage':{'input_tokens':11,'output_tokens':5,'usd':.1}}


def apply(entries):
    record=None; replies=[]
    for at,entry in enumerate(entries):record,reply=tasks.apply_entry(record,'root',entry,at);replies.append(reply)
    return record,replies


def test_request_receipt_and_result_are_durable_idempotent_and_mirrored_by_gui():
    entries=[BEGIN,CHILD,REQ,RECEIPT,RECEIPT,{'type':'child.state','child_id':'w:one:v1','state':'completed','result':{'artifact':{'content':'Draft'}}},CHILD]
    record,replies=apply(entries)
    assert record['usage']['requests']==1 and record['usage']['input_tokens']==11
    assert replies[-1]['child']['result']['artifact']['content']=='Draft'
    script="const {applyEntry}=require(process.argv[1]);const fs=require('node:fs');let r=null;let replies=[];for(const [i,e] of JSON.parse(fs.readFileSync(0,'utf8')).entries()){const v=applyEntry(r,'root',e,i);r=v[0];replies.push(v[1]);}console.log(JSON.stringify([r,replies]));"
    got=json.loads(subprocess.check_output(['node','-e',script,str(GUI/'src/main/tasks.js')],input=json.dumps(entries).encode()))
    assert got==[record,replies]


def test_siblings_share_parent_budget_and_parent_cancellation_fences_results():
    record,_=apply([BEGIN,CHILD,REQ,RECEIPT])
    second={**CHILD,'child_id':'w:two:v1'}
    for entry in [second,{**REQ,'child_id':'w:two:v1','request_id':'r2'}]:record,reply=tasks.apply_entry(record,'root',entry,1)
    assert reply['ok']
    tasks.cancel(record,None,2)
    record,reply=tasks.apply_entry(record,'root',{**RECEIPT,'child_id':'w:two:v1','request_id':'r2'},3)
    assert record['usage']['input_tokens']==22
    record,reply=tasks.apply_entry(record,'root',{'type':'child.state','child_id':'w:two:v1','state':'completed','result':{}},4)
    assert reply=={'refused':'cancelled'}
    assert record['children']['w:two:v1']['state']=='cancelled'


def test_budget_counts_reservations_and_unknown_usage_stays_unknown():
    record,_=apply([BEGIN,CHILD,REQ,{**RECEIPT,'usage':{}}])
    record,_=tasks.apply_entry(record,'root',{**REQ,'request_id':'r2'},1)
    record,reply=tasks.apply_entry(record,'root',{**REQ,'request_id':'r3'},2)
    assert reply=={'refused':'budget_exhausted'}
    assert record['usage']['cost_complete'] is False


def test_pending_token_usage_serializes_capped_child_requests():
    entries=[{**BEGIN,'budget':{'max_tokens':100}},CHILD,REQ,{**REQ,'request_id':'r2'}]
    record,replies=apply(entries)
    assert replies[-1]=={'refused':'pending_usage'}
    assert record['usage']['requests']==1


def test_known_non_dispatch_refunds_but_process_loss_does_not():
    record,replies=apply([BEGIN,CHILD,REQ,{'type':'child.abandon','child_id':'w:one:v1','request_id':'r1','not_dispatched':True}])
    assert record['usage']['requests']==0 and record['usage']['cost_complete']
    record,replies=apply([BEGIN,CHILD,REQ,{'type':'child.abandon','child_id':'w:one:v1','request_id':'r1'}])
    assert record['usage']['requests']==1 and not record['usage']['cost_complete']


def test_read_only_child_cannot_gain_write_capabilities():
    with pytest.raises(ValueError,match='capability'):
        apply([BEGIN,{**CHILD,'capabilities':['vault.apply']}])


def test_root_cannot_finish_with_unfinished_children():
    record,replies=apply([BEGIN,CHILD,{'type':'child.root_state','state':'completed'}])
    assert replies[-1]=={'refused':'unfinished_children'}


def test_context_restores_completed_result_and_keeps_unknown_crash_receipt(tmp_path):
    store=tasks.TaskStore(tmp_path/'tasks.json')
    store.journal('root',BEGIN)
    context=TaskContext(store.handle,'root',prefix='w')
    context.begin('w:one:v1','Read','abc')
    context.reserve('r1');context.receipt('r1',RECEIPT['usage'])
    context.finish('completed',{'output':'saved'})
    reopened=tasks.TaskStore(tmp_path/'tasks.json')
    context=TaskContext(reopened.handle,'root',prefix='w')
    assert context.begin('w:one:v1','Read','abc')['result']=={'output':'saved'}


def test_failed_durable_write_does_not_publish_child_result_in_memory(tmp_path,monkeypatch):
    store=tasks.TaskStore(tmp_path/'tasks.json');store.journal('root',BEGIN);store.journal('root',CHILD)
    before=store.path.read_bytes()
    def fail():raise OSError('Disk write failed')
    monkeypatch.setattr(store,'_save',fail)
    with pytest.raises(OSError):store.journal('root',{'type':'child.state','child_id':'w:one:v1','state':'completed','result':{'output':'unsaved'}})
    assert not store.read('root')['children']['w:one:v1'].get('result')
    assert store.path.read_bytes()==before
