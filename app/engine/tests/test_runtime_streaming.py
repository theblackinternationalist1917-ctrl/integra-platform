"""Streaming answers and context compaction.

Streaming: the provider's text reaches the host while it is written (`answer_delta`), is withdrawn
when it turns out not to be the answer (`answer_reset`), and the verified `answer` stays the one
authoritative event. Compaction: a long turn shortens its oldest tool results instead of failing
on its context budget.
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.demo import DemoJudgments
from integra_runtime.engine import Session
from integra_runtime.providers import OpenAICompatibleProvider, ProviderError, Response, StubProvider, ToolCall
from test_runtime import Host


def sse(*chunks):
    return b''.join(b'data: ' + json.dumps(c).encode() + b'\n\n' for c in chunks) + b'data: [DONE]\n\n'


STREAM = sse(
    {'model': 'deepseek-flash', 'choices': [{'delta': {'reasoning_content': 'Think'}}]},
    {'choices': [{'delta': {'reasoning_content': 'ing.'}}]},
    {'choices': [{'delta': {'content': 'Let me '}}]},
    {'choices': [{'delta': {'content': 'check.'}}]},
    {'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c1', 'type': 'function',
                                            'function': {'name': 'read_note', 'arguments': '{"pa'}}]}}]},
    {'choices': [{'delta': {'tool_calls': [{'index': 0, 'function': {'arguments': 'th": "n.md"}'}}]}}]},
    {'choices': [{'delta': {'tool_calls': [{'index': 1, 'id': 'c2', 'type': 'function',
                                            'function': {'name': 'search_vault', 'arguments': '{"query": "x"}'}}]}}]},
    {'choices': [], 'usage': {'prompt_tokens': 120, 'completion_tokens': 30, 'prompt_cache_hit_tokens': 64,
                              'completion_tokens_details': {'reasoning_tokens': 4}}},
)
WHOLE = {'model': 'm', 'choices': [{'message': {'content': 'Whole answer.'}}],
         'usage': {'prompt_tokens': 10, 'completion_tokens': 3}}


@pytest.fixture
def endpoint():
    """A local OpenAI-compatible endpoint; `refuse_stream` makes it answer streamed requests 400."""
    state = {'refuse_stream': False, 'bodies': []}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            state['bodies'].append(body)
            if body.get('stream') and state['refuse_stream']:
                reply, status, kind = b'{"error": "stream not supported"}', 400, 'application/json'
            elif body.get('stream'):
                reply, status, kind = STREAM, 200, 'text/event-stream'
            else:
                reply, status, kind = json.dumps(WHOLE).encode(), 200, 'application/json'
            self.send_response(status); self.send_header('Content-Type', kind)
            self.send_header('Content-Length', str(len(reply))); self.end_headers(); self.wfile.write(reply)

        def log_message(self, *a):
            pass

    server = HTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{server.server_port}/v1', state
    server.shutdown()


def test_a_streamed_reply_arrives_in_pieces_and_parses_like_a_whole_one(endpoint):
    url, state = endpoint
    pieces = []
    provider = OpenAICompatibleProvider(model='deepseek-flash', api_key='k', base_url=url)
    r = provider.complete([{'role': 'user', 'content': 'hi'}], on_text=pieces.append)
    assert pieces == ['Let me ', 'check.'] and r.text == 'Let me check.'
    assert [(c.id, c.name, c.arguments) for c in r.tool_calls] == [('c1', 'read_note', {'path': 'n.md'}),
                                                                    ('c2', 'search_vault', {'query': 'x'})]
    assert r.reasoning_content == 'Thinking.'           # echoed back next request (DeepSeek requires it)
    assert (r.input_tokens, r.output_tokens, r.cached_input_tokens, r.reasoning_output_tokens) == (120, 30, 64, 4)
    assert state['bodies'][0]['stream'] is True and state['bodies'][0]['stream_options'] == {'include_usage': True}
    assert provider.complete([{'role': 'user', 'content': 'hi'}]).text == 'Whole answer.'   # no callback: whole


def test_an_endpoint_that_refuses_streaming_is_answered_whole_and_not_asked_again(endpoint):
    url, state = endpoint
    state['refuse_stream'] = True
    provider = OpenAICompatibleProvider(model='m', api_key='k', base_url=url)
    assert provider.complete([{'role': 'user', 'content': 'hi'}], on_text=lambda t: None).text == 'Whole answer.'
    assert provider.streaming is False
    provider.complete([{'role': 'user', 'content': 'again'}], on_text=lambda t: None)
    assert [b.get('stream', False) for b in state['bodies']] == [True, False, False]


def test_a_request_the_endpoint_rejects_either_way_is_still_an_error(endpoint):
    url, state = endpoint
    def bad(*a):
        raise ProviderError(400, 'context too long')
    provider = OpenAICompatibleProvider(model='m', api_key='k', base_url=url,
                                        http_post=lambda *a: (400, b'context too long'), http_stream=bad)
    with pytest.raises(ProviderError, match='context too long'):
        provider.complete([{'role': 'user', 'content': 'hi'}], on_text=lambda t: None)
    assert provider.streaming is True            # it was the request, not the streaming


def session(*responses, judge=DemoJudgments, config=None, host=None):
    events = []
    s = Session('s', 'scratch', config or RuntimeConfig(), host or Host(), events.append,
                provider_factory=lambda config, **kw: StubProvider(*responses), judge_factory=judge, demo=True)
    return s, events


def test_the_answer_streams_as_drafts_and_the_verified_answer_is_final():
    s, events = session(Response(text='The project deadline is Friday.', model='stub'))
    s.run('t', 'when is the deadline?'); s.close()
    kinds = [e['type'] for e in events]
    drafts = ''.join(e['text'] for e in events if e['type'] == 'answer_delta')
    assert drafts == 'The project deadline is Friday.' and len([k for k in kinds if k == 'answer_delta']) > 1
    assert kinds.index('answer') > max(i for i, k in enumerate(kinds) if k == 'answer_delta')
    assert 'answer_reset' not in kinds


def test_text_written_before_tool_calls_is_withdrawn():
    s, events = session(Response(text='Let me look that up.', tool_calls=[ToolCall('r', 'read_note', {'path': 'n.md'})]),
                        Response(text='The deadline is Friday.'))
    s.run('t', 'when?'); s.close()
    kinds = [e['type'] for e in events]
    assert events[kinds.index('answer_reset')]['reason'] == 'tools'
    assert kinds.index('answer_reset') < kinds.index('tool')


def test_a_draft_the_verifier_doubts_stays_on_screen_as_the_answer():
    # The draft is not withdrawn: the verifier's doubt arrives as a note on the published answer.
    class Refuses(DemoJudgments):
        def answer(self, *a): return False
    s, events = session(Response(text='An unsupported claim [e0000000000000000].'), judge=Refuses)
    s.run('t', 'question'); s.close()
    assert not any(e['type'] == 'answer_reset' for e in events)
    published = next(e for e in events if e['type'] == 'answer')
    assert published['text'] == 'An unsupported claim.' and published['check']['supported'] is False


def test_a_host_provider_without_a_text_callback_still_works():
    class Plain:
        def complete(self, messages, tools=None):
            return Response(text='Plain answer.')
    events = []
    s = Session('s', 'scratch', RuntimeConfig(), Host(), events.append,
                provider_factory=lambda config, **kw: Plain(), judge_factory=DemoJudgments, demo=True)
    s.run('t', 'q'); s.close()
    assert [e['text'] for e in events if e['type'] == 'answer'] == ['Plain answer.']
    assert not [e for e in events if e['type'] == 'answer_delta']


# --- compaction ------------------------------------------------------------------------------

LONG = ''.join(f'Line {i}: the budget review covered item {i} in some detail.\n' for i in range(400))


class Recording(StubProvider):
    def __init__(self, *responses):
        super().__init__(*responses); self.sizes = []; self.sent = []
    def complete(self, messages, tools=None, on_text=None):
        self.sizes.append(len(json.dumps(messages))); self.sent.append(json.loads(json.dumps(messages)))
        return super().complete(messages, tools, on_text)


def test_a_long_turn_shortens_old_results_instead_of_running_out_of_room():
    host = Host(); host.text = LONG
    reads = [Response(tool_calls=[ToolCall(f'r{i}', 'read_note', {'path': 'n.md', 'start_line': 1 + 80 * i})]) for i in range(5)]
    reread = Response(tool_calls=[ToolCall('again', 'read_note', {'path': 'n.md', 'start_line': 1})])
    provider = Recording(*reads, reread, Response(text='Done.'))
    events = []
    config = RuntimeConfig.from_dict({'max_input_chars': 30000, 'max_turns': 8})
    s = Session('s', 'scratch', config, host, events.append,
                provider_factory=lambda config, **kw: provider, judge_factory=DemoJudgments, demo=True)
    s.run('t', 'summarise the budget review'); s.close()
    assert not [e for e in events if e['type'] == 'error'], [e for e in events if e['type'] == 'error']
    assert [e for e in events if e.get('action') == 'compact_context']
    assert max(provider.sizes) <= 30000
    stubs = [json.loads(m['content']) for m in provider.sent[-1] if m['role'] == 'tool'
             and json.loads(m['content']).get('compacted')]
    assert stubs and all(st['evidence_ids'] for st in stubs)          # the ids survive for citing
    # A read of something shortened returns its text again, not "you already have this".
    again = json.loads([m for m in provider.sent[-1] if m['role'] == 'tool'][-1]['content'])
    assert again.get('evidence') and not again.get('unchanged')
    assert [m for m in provider.sent[-1] if m['role'] == 'user'][-1]['content'] == 'summarise the budget review'


def test_reads_in_one_step_share_what_room_the_budget_leaves():
    """The step the model is about to see cannot be compacted, so it must fit."""
    host = Host(); host.text = LONG * 3
    reads = [ToolCall(f'r{i}', 'read_note', {'path': 'n.md', 'start_line': 1 + 100 * i}) for i in range(3)]
    provider = Recording(Response(tool_calls=reads), Response(text='Done.'))
    events = []
    s = Session('s', 'scratch', RuntimeConfig.from_dict({'max_input_chars': 30000}), host, events.append,
                provider_factory=lambda config, **kw: provider, judge_factory=DemoJudgments, demo=True)
    s.run('t', 'read three parts'); s.close()
    assert not [e for e in events if e['type'] == 'error'], [e['message'] for e in events if e['type'] == 'error']
    assert len(provider.sizes) == 2 and provider.sizes[-1] <= 30000


@pytest.mark.parametrize('permissions',['sandbox','full-access'])
def test_compacted_reads_can_be_repeated_past_the_attempt_limit(permissions):
    host=Host(); host.text=LONG*3
    reads=[Response(tool_calls=[ToolCall(f'r{i}','read_note',{'path':f'n{i%2}.md'})]) for i in range(8)]
    provider=Recording(*reads,Response(text='Done.'))
    events=[]
    s=Session('s','scratch',RuntimeConfig(max_input_chars=30000,max_turns=12,max_same_retries=0),
        host,events.append,provider_factory=lambda config,**kw:provider,judge_factory=DemoJudgments,demo=True)
    s.permissions=permissions
    try:
        s.run('t','read the outlines and check their references')
        assert not [e for e in events if e['type']=='error']
        assert events[-1]['status']=='completed'
        assert sum(e.get('action')=='compact_context' for e in events)>=3
        assert len(provider.sent)==9 and max(provider.sizes)<=30000
        for sent in provider.sent[1:]:
            result=json.loads(sent[-1]['content'])
            assert result.get('evidence') and not result.get('unchanged')
    finally:
        s.close()


def test_repeated_reads_still_stop_when_the_result_is_in_context():
    provider=Recording(*[Response(tool_calls=[ToolCall(f'r{i}','read_note',{'path':'n.md'})]) for i in range(4)])
    events=[]
    s=Session('s','scratch',RuntimeConfig(max_same_retries=1),Host(),events.append,
        provider_factory=lambda config,**kw:provider,judge_factory=DemoJudgments,demo=True)
    try:
        s.run('t','read a note')
        assert events[-1]['status']=='incomplete'
        assert any(e.get('message')=='Identical tool attempt limit reached' for e in events)
        assert len(provider.sent)==3
    finally:
        s.close()


def test_compaction_does_not_allow_repeating_failures_or_writes():
    s=Session('s','scratch',RuntimeConfig(max_input_chars=10000),Host(),lambda e:None)
    messages=[]
    for i,(name,result) in enumerate([
        ('read_note',{'error':'missing','details':'x'*10000}),
        ('propose_edit',{'written':True,'details':'x'*10000}),
        ('read_note',{'evidence':[{'id':'e123','text':'x'*10000}]}),
    ]):
        messages.append(Response(tool_calls=[ToolCall(str(i),name,{'path':f'n{i}.md'})]).assistant_message())
        messages.append({'role':'tool','tool_call_id':str(i),'content':json.dumps(result)})
    messages.append(Response(tool_calls=[ToolCall('last','list_notes',{})]).assistant_message())
    try:
        assert s.compact(messages)=={json.dumps(['read_note',{'path':'n2.md'}],sort_keys=True)}
    finally:
        s.close()


def test_a_larger_single_read_returns_text_missing_from_the_parallel_window():
    host=Host(); host.text=LONG
    provider=Recording(Response(tool_calls=[ToolCall(f'r{i}','read_note',{'path':f'n{i}.md'}) for i in range(3)]),
        Response(tool_calls=[ToolCall('again','read_note',{'path':'n0.md'})]),Response(text='Done.'))
    events=[]
    s=Session('s','scratch',RuntimeConfig(max_input_chars=60000),host,events.append,
        provider_factory=lambda config,**kw:provider,judge_factory=DemoJudgments,demo=True)
    try:
        s.run('t','read all the outlines')
        assert not [e for e in events if e['type']=='error']
        small=json.loads(next(m['content'] for m in provider.sent[1] if m.get('tool_call_id')=='r0'))
        large=json.loads(provider.sent[2][-1]['content'])
        assert not large.get('unchanged')
        assert large['evidence'][0]['end_line']>small['evidence'][0]['end_line']
    finally:
        s.close()


# --- the model's reasoning ("thinking") -------------------------------------------------------

def reply(*chunks):
    """A provider whose stream is these chunks; returns (response, streamed text, streamed reasoning)."""
    lines = sse(*chunks).split(b'\n')
    provider = OpenAICompatibleProvider(model='m', api_key='k', base_url='http://127.0.0.1:9/v1',
                                        http_stream=lambda *a: iter(lines))
    text, thought = [], []
    r = provider.complete([{'role': 'user', 'content': 'q'}], on_text=text.append, on_thinking=thought.append)
    return r, ''.join(text), ''.join(thought)


def test_reasoning_content_streams_as_thinking_and_still_rides_the_round_trip():
    r, text, thought = reply({'choices': [{'delta': {'reasoning_content': 'Weigh'}}]},
                             {'choices': [{'delta': {'reasoning_content': 'ing.'}}]},
                             {'choices': [{'delta': {'content': 'Four.'}}]})
    assert thought == 'Weighing.' and text == 'Four.' and r.text == 'Four.'
    assert r.thinking == 'Weighing.' and r.assistant_message()['reasoning_content'] == 'Weighing.'


def test_a_reasoning_field_is_shown_but_never_sent_back():
    r, text, thought = reply({'choices': [{'delta': {'reasoning': 'Weighing.'}}]},
                             {'choices': [{'delta': {'content': 'Four.'}}]})
    assert thought == 'Weighing.' and text == 'Four.'
    assert 'reasoning_content' not in r.assistant_message()


def test_think_tags_are_taken_out_of_the_answer_even_split_across_chunks():
    pieces = [' <th', 'ink>Weigh', 'ing it</th', 'ink>\n\nFour', '.']
    r, text, thought = reply(*[{'choices': [{'delta': {'content': p}}]} for p in pieces])
    assert thought == 'Weighing it' and text == 'Four.' and r.text == 'Four.' and r.thinking == 'Weighing it'
    # A reply without tags is untouched, however it is split.
    r, text, thought = reply(*[{'choices': [{'delta': {'content': p}}]} for p in ['<', 'b>Bold</b> text']])
    assert text == '<b>Bold</b> text' and thought == '' and r.thinking is None


def test_a_whole_reply_is_split_the_same_way():
    provider = OpenAICompatibleProvider(model='m', api_key='k', base_url='http://127.0.0.1:9/v1')
    r = provider.parse({'choices': [{'message': {'content': '<think>Weighing.</think>\n\nFour.'}}]})
    assert r.text == 'Four.' and r.thinking == 'Weighing.'


def test_the_engine_shows_thinking_but_keeps_it_out_of_the_answer_and_history():
    s, events = session(Response(text='The project deadline is Friday.', thinking='Weighing the note.', model='stub'))
    s.run('t', 'When is the deadline?'); s.close()
    kinds = [e['type'] for e in events]
    assert [e['text'] for e in events if e['type'] == 'thinking_delta'] == ['Weighing the note.']
    assert kinds.index('thinking_delta') < kinds.index('answer')
    answer = next(e for e in events if e['type'] == 'answer')
    assert 'Weighing' not in answer['text'] and not any('Weighing' in m['content'] for m in s.history)


@pytest.mark.parametrize('streaming',[False,True])
def test_provider_preserves_the_reason_a_thinking_only_completion_stopped(streaming):
    data={'choices':[{'message':{'content':'','reasoning_content':'Still deciding.'},'finish_reason':'length'}],
          'usage':{'completion_tokens':4096}}
    chunks=sse({'choices':[{'delta':{'reasoning_content':'Still deciding.'},'finish_reason':'length'}]},
               {'choices':[],'usage':{'completion_tokens':4096}})
    p=OpenAICompatibleProvider(model='test',api_key='fixture',base_url='http://localhost/v1',max_tokens=4096,
        http_post=lambda *a:(200,json.dumps(data).encode()),http_stream=lambda *a:chunks.splitlines(keepends=True))
    r=p.complete([],on_text=lambda text:None) if streaming else p.complete([])
    assert r.finish_reason=='length' and r.thinking=='Still deciding.' and r.text==''


def test_an_interrupted_stream_without_a_terminal_marker_is_an_error():
    p=OpenAICompatibleProvider(model='test',api_key='fixture',base_url='http://localhost/v1',
        http_stream=lambda *a:[b'data: {"choices":[{"delta":{"reasoning_content":"Thinking"}}]}\n'])
    with pytest.raises(ProviderError,match='completion marker'):
        p.complete([],on_text=lambda text:None)


@pytest.mark.parametrize('general,permissions', [(False,'sandbox'), (False,'full-access'), (True,'sandbox'), (True,'full-access')])
def test_vault_content_is_loaded_only_by_tool_calls_in_every_mode(general,permissions):
    class NoAutomaticReads(Host):
        def __init__(self):
            super().__init__(); self.asked = []
        def __call__(self, name, args, cancel):
            self.asked.append(name)
            if name.startswith('vault.'):
                raise AssertionError('No vault scoping before the model asks')
            return super().__call__(name, args, cancel)
    provider = Recording(Response(text='Hello.'))
    events, host = [], NoAutomaticReads()
    session = Session('s', 'scratch', RuntimeConfig(max_input_chars=16000), host, events.append,
                      provider_factory=lambda config, **kw: provider, judge_factory=DemoJudgments, demo=True,
                      capabilities=('vault.list','vault.grep','permission.request','goals.read','skills.read','memory.read'))
    session.general = general; session.permissions = permissions
    try:
        session.run('t', 'Hello.', active={'path':'huge.md'})
        assert events[-1]['status'] == 'completed', events
        assert len(provider.sizes) == 1 and provider.sizes[0] < 16000
        assert not host.asked and not session.evidence
        assert 'huge.md' in json.dumps(provider.sent[0])
        assert 'Current retained evidence' not in json.dumps(provider.sent[0])
    finally:
        session.close()
