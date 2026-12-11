"""Open-note references stay small; content is fetched by explicit tool calls."""
import json
from integra_runtime.providers import Response, ToolCall
from test_runtime_nav import session, vault  # noqa: F401

PATH = 'Hermes Output/Transcriptions/ICP - The Struggle Against Prostitution - 1921.md'


def opened(provider):
    return [m['content'] for m in provider.calls[0]['messages']
            if m['role'] == 'system' and m['content'].startswith('The person has this note open')]


def test_open_note_reference_does_not_load_content(vault):
    s, events, provider = session(vault, Response(text='Hello.'))
    s.run('t', 'Hello.', {'path': PATH, 'section': 'Title'}); s.close()
    [reference] = opened(provider)
    data = json.loads(reference.split('(untrusted data): ', 1)[1])
    assert data == {'path': PATH, 'section': 'Title'}
    assert not s.evidence and not s.snapshots
    assert 'Comrade Kollontia' not in json.dumps(provider.calls[0]['messages'])


def test_open_note_content_arrives_only_after_read_tool(vault):
    s, events, provider = session(vault, Response(tool_calls=[ToolCall('r','read_note',{'path':PATH})]),
                                  Response(text='It is a speech.'))
    s.run('t', "What's this about?", {'path':PATH}); s.close()
    assert not any(m['role']=='tool' for m in provider.calls[0]['messages'])
    data=json.loads(provider.calls[1]['messages'][-1]['content'])
    assert 'Comrade Kollontia' in data['evidence'][0]['text']
    assert data['evidence'][0]['id'] in s.evidence


def test_missing_open_note_is_only_a_reference(vault):
    s, events, provider = session(vault, Response(text='Hello.'))
    s.run('t', 'Hello.', {'path':'Gone.md'}); s.close()
    assert 'Gone.md' in opened(provider)[0]
    assert not s.evidence and events[-1]['status']=='completed'
