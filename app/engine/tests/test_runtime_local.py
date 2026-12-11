"""A downloaded model on this Mac as the provider (`local`): started on demand by local_server.py,
reused, switched, stopped; its messages shaped for small models' chat templates."""
import io
import json
import time
from pathlib import Path

import pytest

import waiting

from integra_runtime import local_server
from integra_runtime.config import RuntimeConfig
from integra_runtime.providers import LocalProvider, create_provider, provider_capabilities
from integra_runtime.server import Server

FAKE = Path(__file__).parent / 'fixtures' / 'fake_llama_server.py'


@pytest.fixture
def local(tmp_path, monkeypatch):
    monkeypatch.setenv('INTEGRA_LLAMA_SERVER', str(FAKE))
    log = tmp_path / 'llama.jsonl'
    monkeypatch.setenv('FAKE_LLAMA_LOG', str(log))
    reading = {'level': 1, 'free': 60}          # what "macOS" reports; tests change it
    server = local_server.LocalServer(probe=lambda: (reading['level'], reading['free']), total=8 * 2**30)
    server.reading = reading
    monkeypatch.setattr(local_server, '_shared', server)
    models = []
    for name in ('small.gguf', 'other.gguf'):
        (tmp_path / name).write_bytes(b'GGUF')
        models.append(str(tmp_path / name))
    server.entries = lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    yield server, models
    server.stop()


def test_a_local_model_is_started_on_demand_reused_and_switched(local):
    server, (small, other) = local
    config = RuntimeConfig(provider='local', local_model_path=small)
    reply = create_provider(config).complete([{'role': 'user', 'content': 'Hello'}])
    assert reply.text == 'Local answer from small.'
    create_provider(config).complete([{'role': 'user', 'content': 'Again'}])
    starts = [e for e in server.entries() if 'start' in e]
    assert len(starts) == 1, 'the same model is reused'
    assert '--jinja' in starts[0]['argv'] and '127.0.0.1' in starts[0]['argv']
    create_provider(RuntimeConfig(provider='local', local_model_path=other)).complete([{'role': 'user', 'content': 'Hi'}])
    assert [e['start'] for e in server.entries() if 'start' in e] == [small, other], 'a different model restarts the server'


def test_a_request_that_waits_for_a_model_to_load_says_so(local):
    server, (small, _) = local
    loads = []
    hook = local_server.on_load.set(lambda: loads.append(1))
    try:
        create_provider(RuntimeConfig(provider='local', local_model_path=small))
        create_provider(RuntimeConfig(provider='local', local_model_path=small))
    finally: local_server.on_load.reset(hook)
    assert loads == [1], 'only a real load shows the loading animation, not a model already running'


def test_a_second_system_message_becomes_a_user_turn(local):
    server, (small, _) = local
    create_provider(RuntimeConfig(provider='local', local_model_path=small)).complete([
        {'role': 'system', 'content': 'You are Integra.'}, {'role': 'user', 'content': 'What is pepsin?'},
        {'role': 'system', 'content': 'Evidence: pepsin works in the stomach.'}])
    sent = [e for e in server.entries() if 'roles' in e][-1]
    assert sent['roles'] == ['system', 'user', 'user']
    assert sent['messages'][2]['content'].startswith('[Context]\nEvidence')


def test_an_idle_model_is_stopped(local):
    server, (small, _) = local
    create_provider(RuntimeConfig(provider='local', local_model_path=small)).complete([{'role': 'user', 'content': 'Hi'}])
    assert server.process.poll() is None
    server.used -= local_server.IDLE_SECONDS + 1
    with server.lock:
        if time.monotonic() - server.used > local_server.IDLE_SECONDS: server.stop_locked()
    assert server.process is None


def test_a_missing_model_or_runtime_is_said_plainly(local, tmp_path, monkeypatch):
    with pytest.raises(local_server.LocalModelError, match='not downloaded'):
        create_provider(RuntimeConfig(provider='local', local_model_path=str(tmp_path / 'gone.gguf')))
    monkeypatch.setenv('INTEGRA_LLAMA_SERVER', str(tmp_path / 'no-such-server'))
    monkeypatch.setattr(local_server, 'server_path', lambda: None)
    with pytest.raises(local_server.LocalModelError, match='no local model runtime'):
        local_server.LocalServer().ensure(local[1][0])


def test_settings_are_checked_and_a_downloaded_model_counts_as_configured(local, tmp_path):
    with pytest.raises(ValueError, match='local_model_path'):
        RuntimeConfig.from_dict({'provider': 'local'})
    assert provider_capabilities(RuntimeConfig(provider='local', local_model_path=local[1][0]))['configured'] is True
    assert provider_capabilities(RuntimeConfig(provider='local', local_model_path=str(tmp_path / 'gone.gguf')))['configured'] is False
    assert LocalProvider(model='x', api_key='', base_url='http://127.0.0.1:1/v1').headers() == \
        {'Content-Type': 'application/json', 'User-Agent': 'integra-runtime/0.2'}, 'no key is sent'


def serve(local, tmp_path):
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig(), demo=False)
    rows = lambda: [json.loads(line) for line in out.getvalue().splitlines()]
    def ask(message):
        try: server.dispatch({'v': 2, **message})
        except Exception as exc: server.error(message.get('id'), exc)
        return waiting.reply(rows, message['id'], 20, f"a reply to {message.get('op')!r}")
    sid = ask({'id': 's', 'op': 'session.open', 'vault': str(tmp_path), 'capabilities': ['vault.search', 'vault.read', 'vault.apply'],
               'settings': {'provider': 'local', 'model': 'qwen3.5-2b', 'local_model_path': local[1][0]}})['result']['session_id']
    return server, ask, sid, rows


def test_goals_on_a_local_model_run_the_small_model_pipeline(local, tmp_path):
    """Small requests held to a schema, the same checks as Apple Intelligence's; when the pipeline
    cannot check its work, the person is told why, never handed the regular path's unchecked work."""
    server, ask, sid, _ = serve(local, tmp_path)
    try:
        material = [{'name': 'Enzymes', 'text': 'Pepsin works in the stomach. The optimum pH of pepsin is 2. Amylase starts digestion in the mouth.'}]
        plan = ask({'id': 'p', 'op': 'goals.plan', 'session_id': sid, 'request': 'Learn enzymes', 'sources': material})
        assert plan['ok'] and len(plan['result']['plan']['branches']) >= 2
        sent = [e for e in local[0].entries() if 'roles' in e]
        assert len(sent) >= 3 and all(e['schema'] for e in sent)          # an outline, then a request per branch
        graded = ask({'id': 'g', 'op': 'goals.grade', 'session_id': sid, 'items': [
            {'prompt': 'Where does pepsin work?', 'answer': 'The stomach', 'response': 'right: the stomach'},
            {'prompt': 'Where does pepsin work?', 'answer': 'The stomach', 'response': 'the mouth'}]})
        assert [r['correct'] for r in graded['result']['results']] == [True, False]
        before = len(local[0].entries())
        refused = ask({'id': 'q', 'op': 'goals.problems', 'session_id': sid, 'goal': {'title': 'Pepsin'}, 'count': 2})
        assert not refused['ok'] and 'The local model writes questions only from material' in refused['error']['message']
        assert len(local[0].entries()) == before
    finally:
        server.shutdown()


def test_an_auto_build_on_a_local_model_is_the_pipeline_s_structure(local, tmp_path):
    server, ask, sid, rows = serve(local, tmp_path)
    try:
        turn_id = ask({'id': 'b', 'op': 'turn', 'session_id': sid, 'message': 'Build a vault', 'build': 'Learning enzymes'})['result']['turn_id']
        answered, seconds = set(), 20
        limit = time.monotonic() + seconds
        while not any(r['type'] == 'done' and r.get('turn_id') == turn_id for r in rows()):
            assert time.monotonic() < limit, waiting.message('the auto build turn', seconds)
            for r in rows():                                               # the host: an empty vault
                if r['type'] == 'host_request' and r['call_id'] not in answered:
                    answered.add(r['call_id'])
                    result = {'content': '', 'revision': '', 'exists': False, 'editor_revision': None} if r['name'] == 'vault.read' else []
                    server.dispatch({'v': 2, 'op': 'host_response', 'session_id': sid, 'call_id': r['call_id'], 'result': result})
            time.sleep(.02)
        built = [r for r in rows() if r.get('turn_id') == turn_id]
        # The build's own output, named: `[...][-1]` on an empty list raised `IndexError` and
        # `next(...)` raised `StopIteration`, so a build that stopped before proposing read as a
        # crash rather than as the claim it is (W2.4).
        folders = [e['folders'] for e in built if e['type'] == 'structure']
        proposals = [e['proposal']['path'] for e in built if e['type'] == 'proposal']
        assert folders and len(folders[0]) == 9, f'the build structured {folders!r}'
        assert proposals and proposals[-1] == 'Start here.md', f'the build proposed {proposals!r}'
        assert all(e['schema'] for e in local[0].entries() if 'roles' in e)
    finally:
        server.shutdown()


def test_critical_memory_pressure_unloads_the_model_and_the_request_says_why(local):
    server, (small, _) = local
    provider = create_provider(RuntimeConfig(provider='local', local_model_path=small))
    server.reading['level'] = 4
    with server.lock: server.check_memory()
    assert server.process is None
    with pytest.raises(local_server.LocalModelError, match='running out of memory'):
        provider.complete([{'role': 'user', 'content': 'Hi'}])


def test_low_free_memory_unloads_only_when_it_lasts(local):
    server, (small, _) = local
    create_provider(RuntimeConfig(provider='local', local_model_path=small))
    server.reading['free'] = 7
    with server.lock: server.check_memory()
    assert server.process is not None, 'one low reading is not enough'
    with server.lock: server.check_memory()
    assert server.process is None and '7% free' in server.unloaded


def test_a_model_is_not_started_without_room_for_it(local):
    server, (small, _) = local
    server.reading['free'] = 12
    with pytest.raises(local_server.LocalModelError, match='not enough free memory to run small'):
        create_provider(RuntimeConfig(provider='local', local_model_path=small))
    assert server.process is None
    server.reading['free'] = 60
    assert create_provider(RuntimeConfig(provider='local', local_model_path=small)).complete([{'role': 'user', 'content': 'Hi'}]).text
    assert server.unloaded is None
