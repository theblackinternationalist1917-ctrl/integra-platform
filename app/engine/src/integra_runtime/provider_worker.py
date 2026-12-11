"""A real, read-only worker backend using the selected local or hosted model.

Assignments carry explicit text, never a filesystem path to open. Outputs are staged in
registry records; the backend has no tools or file-writing capability. The owning driver
handles deadlines, cancellation and integration. Unknown billing stays unknown.
"""
from .providers import create_provider
from . import metering


class ProviderWorker:
    def __init__(self, config, provider_factory=create_provider):
        self.config = config
        self.provider_factory = provider_factory

    def run(self, assignment, stop):
        if assignment.get('writes'):
            raise ValueError('model workers stage output; direct writes are not supported')
        if stop():
            return {'output': '', 'usage': {'input_tokens': 0, 'output_tokens': 0, 'usd': 0}}
        instructions = assignment.get('instructions')
        prompt = assignment.get('prompt', assignment.get('task'))
        if not isinstance(instructions, str) or not instructions.strip():
            raise ValueError('worker instructions must be text')
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError('worker prompt must be text')
        # A new client and message list per assignment, including each comparison arm.
        provider = self.provider_factory(self.config)
        complete = provider.complete
        while getattr(complete, 'metered', False): complete = complete.__wrapped__
        response = complete([
            {'role': 'system', 'content': instructions},
            {'role': 'user', 'content': prompt},
        ], tools=[])
        usage = {}
        if response.tokens_complete:
            usage.update(input_tokens=response.input_tokens, output_tokens=response.output_tokens)
            cost = metering.usd(metering.price(self.config, response.model or self.config.model),
                                response.input_tokens, response.cached_input_tokens,
                                response.output_tokens)
            if cost is not None:
                usage['usd'] = cost
        def refuse(message):
            error = ValueError(message)
            error.usage = usage
            raise error
        if response.tool_calls:
            refuse('a read-only worker returned a tool call instead of an answer')
        if response.finish_reason in ('length', 'max_tokens'):
            refuse('the model response was cut off; it is not a complete test result')
        if not isinstance(response.text, str) or not response.text.strip():
            refuse('the model returned no answer')
        # Cancellation is observed, not assumed: a worker stopped while its call was in flight
        # publishes nothing, and the usage the request incurred is still returned — the request was
        # made and paid for. The remote backend holds the same rule; a worker whose output the driver
        # discards must not differ by backend (`tests/test_worker_conformance.py`).
        if stop():
            return {'output': '', 'usage': usage}
        return {'output': response.text, 'usage': usage}
