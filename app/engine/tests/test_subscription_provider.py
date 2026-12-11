from integra_runtime.config import RuntimeConfig
from integra_runtime.subscription_provider import SubscriptionProvider
from integra_runtime.providers import ProviderError
import pytest


@pytest.mark.parametrize('backend', ['chatgpt-plan', 'claude-plan'])
def test_subscription_missing_model_reports_provider_error(backend):
    def host(*args):
        pytest.fail('A missing model must be rejected before calling the host')
    with pytest.raises(ProviderError, match='Choose a .* model'):
        SubscriptionProvider(host, '', backend=backend).complete([])


@pytest.mark.parametrize('result', [None, {}, {'text': None}, {'text': 42}])
def test_subscription_invalid_response_reports_provider_error(result):
    with pytest.raises(ProviderError, match='Invalid .* response from the host'):
        SubscriptionProvider(lambda *args: result, 'model').complete([])


def test_subscription_provider_uses_guarded_host_without_credentials():
    calls, chunks = [], []
    def host(name, args):
        calls.append((name, args))
        return {'text': 'Found the note', 'tool_calls': [{'id': 'call1', 'name': 'read_note', 'arguments': {'path': 'Plan.md'}}],
                'input_tokens': 12, 'output_tokens': 8, 'model': 'available-model', 'tokens_complete': True}
    provider = SubscriptionProvider(host, 'available-model')
    result = provider.complete([{'role': 'user', 'content': 'Read Plan'}], on_text=chunks.append)
    assert calls[0][0] == 'subscription.complete'
    assert calls[0][1]['model'] == 'available-model'
    assert 'token' not in calls[0][1]
    assert result.tool_calls[0].arguments == {'path': 'Plan.md'}
    assert result.input_tokens == 12
    assert chunks == ['Found the note']
    SubscriptionProvider(host, 'sonnet', backend='claude-plan').complete([{'role': 'user', 'content': 'Question'}])
    assert calls[-1][0] == 'subscription.claudeComplete'


def test_subscription_config_is_valid_without_an_api_key():
    for name in ('chatgpt-plan', 'claude-plan'):
        config = RuntimeConfig.from_dict({'provider': name, 'model': 'available-model'})
        assert config.provider == name


def test_session_routes_plan_requests_through_existing_host_boundary():
    from integra_runtime.engine import Session
    from integra_runtime.demo import DemoJudgments
    calls = []
    def host(name, args, cancel):
        calls.append(name)
        assert name == 'subscription.complete'
        return {'text': 'Answer', 'model': 'available-model', 'tokens_complete': False}
    session = Session('plan', 'scratch', RuntimeConfig(provider='chatgpt-plan', model='available-model'),
                      host, lambda event: None, judge_factory=DemoJudgments, demo=True)
    try:
        session.prepare('turn')
        assert session.provider().complete([{'role': 'user', 'content': 'Question'}]).text == 'Answer'
        assert calls == ['subscription.complete']
    finally:
        session.close()
