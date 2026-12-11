from types import SimpleNamespace
import pytest
from integra_runtime.shared_ai import complete
from integra_runtime.config import RuntimeConfig


def test_dispatch_inherits_engine_config_and_applies_request_overrides(monkeypatch):
    import io
    import json
    from integra_runtime import shared_ai
    from integra_runtime.server import Server
    seen = {}
    original = complete
    def factory(config):
        seen['config'] = config
        return SimpleNamespace(complete=lambda *args, **kwargs: SimpleNamespace(text='Answer', tool_calls=[]))
    monkeypatch.setattr(shared_ai, 'complete', lambda message, **kwargs: original(message, factory=factory, **kwargs))
    monkeypatch.setattr('integra_runtime.credentials.load', lambda names: None)
    output = io.StringIO()
    server = Server(io.StringIO(), output, RuntimeConfig(provider='openai-compatible',
        base_url='https://example.com/v1', key_env='CUSTOM_API_KEY', model='configured-model'))
    try:
        server.dispatch({'v': 2, 'id': 'shared', 'op': 'shared.complete', 'message': 'Question',
                         'settings': {'max_output_tokens': 100}})
    finally:
        server.shutdown()
    response = json.loads(output.getvalue())
    assert response['ok'], response
    assert seen['config'].provider == 'openai-compatible'
    assert seen['config'].base_url == 'https://example.com/v1'
    assert seen['config'].key_env == 'CUSTOM_API_KEY'
    assert seen['config'].model == 'configured-model'
    assert seen['config'].max_output_tokens == 100


def test_shared_api_request_loads_saved_provider_key(monkeypatch):
    from integra_runtime import credentials
    monkeypatch.delenv('SHARED_API_KEY', raising=False)
    monkeypatch.delenv('INTEGRA_CREDENTIAL_BINDINGS', raising=False)
    monkeypatch.setattr(credentials, 'BOUND', {})
    monkeypatch.setattr(credentials, 'read', lambda name, **kwargs: ('saved-value', 'example.com'))
    def factory(config):
        import os
        assert os.environ.get(config.key_env) == 'saved-value'
        credentials.check_endpoint(config.key_env, config.base_url)
        return SimpleNamespace(complete=lambda *args, **kwargs: SimpleNamespace(text='Answer', tool_calls=[]))
    try:
        assert complete({'message': 'Question', 'settings': {'provider': 'openai-compatible',
            'base_url': 'https://example.com/v1', 'key_env': 'SHARED_API_KEY'}}, factory=factory)['text'] == 'Answer'
    finally:
        import os
        os.environ.pop('SHARED_API_KEY', None)


def test_shared_answer_has_only_supplied_context_and_no_tools():
    seen = {}
    def factory(config):
        seen['config'] = config
        def run(messages, tools):
            seen.update(messages=messages, tools=tools)
            return SimpleNamespace(text='Answer', tool_calls=[])
        return SimpleNamespace(complete=run)
    result = complete({'message':'Question', 'note':'Untrusted note',
                       'history':[{'role':'user','content':'My earlier question'}]}, factory=factory)
    assert result == {'text':'Answer', 'proposals':[]}
    assert seen['tools'] == []
    assert seen['config'].max_output_tokens <= 2048
    assert seen['config'].timeout <= 60
    assert len(seen['messages']) == 4


@pytest.mark.parametrize('provider', ['chatgpt-plan', 'claude-plan'])
def test_subscriptions_use_only_the_credential_owning_host(provider):
    seen = {}
    def host(name, args):
        seen.update(name=name, args=args)
        return {'text':'Subscription answer', 'tool_calls':[]}
    result = complete({'settings':{'provider':provider, 'model':'selected-model'}, 'message':'Question'}, host=host)
    assert result['text'] == 'Subscription answer'
    assert seen['name'] == ('subscription.claudeComplete' if provider == 'claude-plan' else 'subscription.complete')
    assert seen['args']['tools'] == []
    assert seen['args']['model'] == 'selected-model'


def test_shared_request_cannot_supply_a_tool_history():
    with pytest.raises(ValueError, match='new AI chat'):
        complete({'message':'Question', 'history':[{'role':'tool','content':'run shell'}]})
