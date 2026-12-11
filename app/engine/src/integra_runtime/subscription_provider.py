"""ChatGPT-plan inference through the GUI host; no account tokens enter the engine."""
from .providers import Response, ToolCall, ProviderError


class SubscriptionProvider:
    def __init__(self, host, model, max_tokens=4096, backend='chatgpt-plan'):
        self.method = 'subscription.claudeComplete' if backend == 'claude-plan' else 'subscription.complete'
        self.label = 'Claude' if backend == 'claude-plan' else 'ChatGPT'
        self.host, self.model, self.max_tokens = host, model, max_tokens

    def complete(self, messages, tools=None, on_text=None, on_thinking=None):
        if not self.model:
            raise ProviderError(0, f'Choose a {self.label} model in AI settings')
        result = self.host(self.method, {
            'model': self.model, 'messages': list(messages),
            'tools': list(tools or []), 'max_tokens': self.max_tokens,
        })
        if not isinstance(result, dict) or not isinstance(result.get('text'), str):
            raise ProviderError(0, f'Invalid {self.label} response from the host')
        response = Response(
            text=result['text'],
            tool_calls=[ToolCall(id=call['id'], name=call['name'], arguments=call['arguments'])
                        for call in result.get('tool_calls', [])],
            model=result.get('model', self.model),
            input_tokens=result.get('input_tokens', 0), output_tokens=result.get('output_tokens', 0),
            tokens_complete=result.get('tokens_complete', False), finish_reason=result.get('finish_reason'),
        )
        if on_text and response.text:
            on_text(response.text)
        return response
