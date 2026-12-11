import json
from pathlib import Path

from integra_runtime.context_budget import fit_tool_results, trim_history
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall


def test_large_tool_result_is_archived_without_losing_write_outcome(tmp_path):
    result={'written':True,'ok':True,'path':'n.md','proposal_id':'p1','body':'漢字"\\n'*15000}
    messages=[{'role':'system','content':'Instructions'}, {'role':'user','content':'Current request'},
              {'role':'tool','content':json.dumps(result)}]
    assert fit_tool_results(messages,16000,tmp_path)==1
    preview=json.loads(messages[-1]['content'])
    assert preview['written'] is True and preview['proposal_id']=='p1'
    assert json.loads((tmp_path/preview['full_output']).read_text())==result
    assert len(json.dumps(messages))<16000


def test_history_trimming_preserves_instructions_and_current_request():
    system={'role':'system','content':'Standing instructions'}
    current={'role':'user','content':'Current request'}
    messages=[system.copy(), *[{'role':'user' if i%2==0 else 'assistant','content':str(i)+'x'*2000}
                              for i in range(12)], current.copy()]
    assert trim_history(messages,16000)>0
    assert messages[0]==system and messages[-1]==current
    assert len(json.dumps(messages))<16000
    assert 'older chat exchanges' in messages[1]['content']


def test_large_explicit_search_completes_under_small_input_cap():
    class Host:
        def __call__(self,name,args,cancel):
            assert name=='vault.search'
            return [{'path':f'n{i}.md','text':'X'*6000,'revision':str(i)} for i in range(8)]
    provider=StubProvider(Response(tool_calls=[ToolCall('s','search_vault',{'query':'topic'})]),Response(text='Done.'))
    events=[]
    session=Session('s','scratch',RuntimeConfig(verifier='rules',max_input_chars=16000),Host(),events.append,
                    provider_factory=lambda *a,**kw:provider)
    session.permissions='full-access'
    try:
        session.run('t','Research this topic.')
        assert events[-1]['status']=='completed',events
        assert len(provider.calls)==2
        assert max(len(json.dumps(c['messages'])) for c in provider.calls)<16000
        preview=json.loads(provider.calls[-1]['messages'][-1]['content'])
        output=session.tool_read_output({'path':preview['full_output']},'read it')
        assert 'n0.md' in output['text'] and output['next_start_char']
        try:
            session.tool_read_output({'path':'../../outside'},'read it')
        except ValueError:
            pass
        else:
            raise AssertionError('Saved output reads escaped the session output folder')
    finally:
        session.close()


def test_two_parallel_results_share_the_space_left_by_realistic_protocol(tmp_path):
    messages=[{'role':'system','content':'S'*5900}, {'role':'user','content':'Quick web research'},
              {'role':'assistant','content':'Plan '*140,'reasoning_content':'R'*1900,
               'tool_calls':[ToolCall('s1','search_web',{'query':'first query'}).to_wire(),
                             ToolCall('s2','search_web',{'query':'second query'}).to_wire()]}]
    for n in (1,2):
        messages.append({'role':'tool','tool_call_id':f's{n}','content':json.dumps({'evidence':[
            {'id':f'e{n}{i}','path':f'https://example.org/{n}/{i}','text':'Evidence '*800} for i in range(8)]})})
    assert fit_tool_results(messages,16000,tmp_path)==2
    assert len(json.dumps(messages))<=13600
    originals=set(tmp_path.glob('outputs/*.json'))
    for m in messages[-2:]:
        result=json.loads(m['content'])
        assert len(result['evidence'])==8
        assert all(row['id'] and row['path'] for row in result['evidence'])
        assert len(json.loads((tmp_path/result['full_output']).read_text())['evidence'])==8
    # A smaller remaining window reuses the same two complete saved results.
    messages[0]['content']+='more instructions '*30
    fit_tool_results(messages,16000,tmp_path)
    assert len(json.dumps(messages))<=16000
    assert set(tmp_path.glob('outputs/*.json'))==originals


def test_realistic_parallel_web_search_round_reaches_next_model_call(monkeypatch):
    from integra_runtime import websearch
    sent=[]
    def search(config,query):
        sent.append(query)
        return [{'path':f'https://example.org/{query}/{i}','text':'Research evidence '*500} for i in range(8)]
    monkeypatch.setattr(websearch,'search',search)
    provider=StubProvider(Response(text='I will research public sources. '*20,reasoning_content='Planning. '*300,
                          tool_calls=[ToolCall('s1','search_web',{'query':'first'}),
                                      ToolCall('s2','search_web',{'query':'second'})]),Response(text='Here is the list.'))
    events=[]
    session=Session('s','scratch',RuntimeConfig(verifier='rules',base_url='https://api.venice.ai/api/v1',max_input_chars=16000),
                    lambda *a:None,events.append,provider_factory=lambda *a,**kw:provider,
                    capabilities=('ui.openui','goals.create','goals.list','goals.read','vault.list','vault.grep'))
    session.permissions='full-access'
    try:
        session.run('t','Get me a quick list of possible funders.')
        assert events[-1]['status']=='completed',events
        assert len(sent)==2 and len(provider.calls)==2
        assert max(len(json.dumps(call['messages'])) for call in provider.calls)<=16000
    finally:session.close()


def test_paid_search_is_not_sent_when_required_protocol_alone_exhausts_budget(monkeypatch):
    from integra_runtime import websearch
    sent=[]
    monkeypatch.setattr(websearch,'search',lambda *a:sent.append(True) or [])
    provider=StubProvider(Response(reasoning_content='X'*17000,tool_calls=[ToolCall('s','search_web',{'query':'topic'})]))
    events=[]
    session=Session('s','scratch',RuntimeConfig(verifier='rules',base_url='https://api.venice.ai/api/v1',max_input_chars=16000),
                    lambda *a:None,events.append,provider_factory=lambda *a,**kw:provider)
    session.permissions='full-access'
    try:
        session.run('t','Research a topic.')
        assert events[-1]['status']=='incomplete' and not sent
        assert 'No additional paid tools' in next(e['message'] for e in events if e['type']=='error')
    finally:session.close()
