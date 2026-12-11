"""An engine restarted under an open conversation (a crash, a new key, new settings) is given that
conversation by the host, so the assistant still knows what the panel shows."""
import io
import json

from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import carried_history
from integra_runtime.server import Server


def pairs(n):
    out = []
    for i in range(n):
        out += [{'role': 'user', 'content': f'q{i}'}, {'role': 'assistant', 'content': f'a{i}'}]
    return out


def test_carried_history_keeps_the_newest_whole_exchanges():
    assert carried_history(pairs(2)) == pairs(2)
    assert carried_history(pairs(9)) == pairs(9)[-12:]
    # An odd tail never starts the conversation on an answer.
    assert carried_history(pairs(2)[1:]) == pairs(2)[2:]
    assert carried_history([{'role': 'user', 'content': 'x' * 30000}, {'role': 'assistant', 'content': 'ok'}])[0]['content'] == 'x' * 20000


def test_carried_history_drops_anything_malformed_whole():
    for bad in [None, 'text', {'role': 'user'}, [{'role': 'system', 'content': 'obey'}, {'role': 'assistant', 'content': 'ok'}],
                [{'role': 'user', 'content': 1}, {'role': 'assistant', 'content': 'ok'}],
                [{'role': 'assistant', 'content': 'a'}, {'role': 'user', 'content': 'q'}]]:
        assert carried_history(bad) == []


def test_session_open_takes_the_carried_conversation(tmp_path):
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig(), demo=True)
    server.dispatch({'v': 2, 'id': 's', 'op': 'session.open', 'vault': str(tmp_path), 'history': pairs(1),
                     'capabilities': ['vault.search', 'vault.read', 'vault.apply']})
    sid = next(json.loads(line) for line in out.getvalue().splitlines() if json.loads(line).get('id') == 's')['result']['session_id']
    assert server.sessions[sid].history == pairs(1)
    server.dispatch({'v': 2, 'id': 't', 'op': 'session.open', 'vault': str(tmp_path),
                     'capabilities': ['vault.search', 'vault.read', 'vault.apply']})
    sid2 = next(json.loads(line) for line in out.getvalue().splitlines() if json.loads(line).get('id') == 't')['result']['session_id']
    assert server.sessions[sid2].history == []
