"""Only known non-dispatches can release a durable request reservation."""
import threading

import pytest

from integra_runtime import workorders as work
from test_workorders import Host, Provider, definition, execute, session


@pytest.mark.parametrize('boundary', ['factory', 'adapter', 'thread'])
def test_known_non_dispatch_refunds_reservation_and_resumes_with_the_same_budget(tmp_path, monkeypatch, boundary):
    host, provider = Host(tmp_path), Provider()
    s = session(host, provider)
    def refused(*args, **kwargs): raise RuntimeError('Setup refused before model dispatch')
    class BadAdapter:
        @property
        def complete(self): return refused()
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(1, {
            'max_requests': 1, 'max_tokens': 100, 'max_usd': 1})})
        with monkeypatch.context() as patch:
            if boundary == 'factory': s.provider_factory = refused
            elif boundary == 'adapter': s.provider_factory = lambda config: BadAdapter()
            else: patch.setattr(threading.Thread, 'start', refused)
            failed = execute(s)
        assert failed['state'] == 'interrupted'
        assert failed['usage'] == {'requests': 0, 'input_tokens': 0, 'output_tokens': 0,
            'usd_known': 0, 'cost_complete': True, 'tokens_complete': True, 'in_flight': []}
        assert failed['active'] is None and not work.in_flight()
        assert failed['orders'][0]['state'] == 'queued' and failed['orders'][0]['attempts'] == 0
        assert failed['decisions'][-1]['action'] == 'not_started'
        assert provider.calls == []
        s.provider_factory = lambda config: provider
        completed = execute(s)
        assert completed['state'] == 'completed' and completed['usage']['requests'] == 1
        assert completed['usage']['cost_complete'] and completed['usage']['tokens_complete']
        assert completed['orders'][0]['attempts'] == 1 and len(provider.calls) == 1
    finally: s.close()


def test_pause_before_dispatch_releases_reservation_without_publishing_or_losing_pause(tmp_path):
    host, provider, cancel = Host(tmp_path), Provider(), threading.Event()
    s = session(host, provider)
    def setup(config):
        work.steer(s, {'workflow_id': 'research', 'action': 'pause', 'reason': 'Stop before inference'})
        cancel.set()
        return provider
    s.provider_factory = setup
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(1, {'max_requests': 1})})
        stopped = work.Runner(s, 'research', cancel, lambda *a, **kw: None).run()
        assert stopped['state'] == 'paused' and stopped['desired'] == 'pause'
        assert stopped['usage']['requests'] == 0 and stopped['usage']['in_flight'] == []
        assert stopped['active'] is None and stopped['orders'][0]['result'] is None
        assert stopped['orders'][0]['attempts'] == 0 and provider.calls == []
        s.provider_factory = lambda config: provider
        assert execute(s)['state'] == 'completed'
        assert len(provider.calls) == 1
    finally: s.close()


def test_dispatched_failure_is_not_refunded_and_unknown_usage_still_blocks_retry(tmp_path):
    host = Host(tmp_path)
    def disconnected(context, result): raise OSError('Connection lost after dispatch')
    provider = Provider(disconnected); s = session(host, provider)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(1, {
            'max_requests': 1, 'max_tokens': 100, 'max_usd': 1})})
        failed = execute(s)
        assert failed['state'] == 'interrupted' and failed['usage']['requests'] == 1
        assert failed['orders'][0]['attempts'] == 1 and len(provider.calls) == 1
        assert not failed['usage']['cost_complete'] and not failed['usage']['tokens_complete']
        assert failed['usage']['in_flight'] == []
        assert not any(d['action'] == 'not_started' for d in failed['decisions'])
        retry = execute(s)
        assert retry['state'] == 'needs_input' and retry['usage']['requests'] == 1
        assert len(provider.calls) == 1
    finally: s.close()


def test_missing_provider_usage_preserves_drafts_but_blocks_budgeted_successors_after_restart(tmp_path):
    """Successful HTTP responses without usage are not free requests."""
    from integra_runtime.providers import OpenAICompatibleProvider

    for label, usage in [('absent', None), ('partial', {'prompt_tokens': 10}),
                         ('complete', {'prompt_tokens': 10, 'completion_tokens': 5}),
                         ('zero', {'prompt_tokens': 0, 'completion_tokens': 0})]:
        for cap in ('max_tokens', 'max_usd'):
            directory = tmp_path / label / cap
            host = Host(directory)
            parser = OpenAICompatibleProvider(model='fixture', api_key='synthetic', base_url='http://localhost/v1')
            class WireProvider(Provider):
                def complete(self, messages, **kwargs):
                    result = super().complete(messages, **kwargs)
                    wire = {'choices': [{'message': {'content': result.text}}]}
                    if usage is not None: wire['usage'] = usage
                    return parser.parse(wire)
            provider = WireProvider(); s = session(host, provider)
            try:
                work.create(s, {'workflow_id': 'research', 'definition': definition(2, {cap: 100})})
                stopped = execute(s)
                complete = label in ('complete', 'zero')
                assert stopped['state'] == ('completed' if complete else 'needs_input')
                assert stopped['usage']['tokens_complete'] is complete
                assert stopped['usage']['cost_complete'] is complete
                assert stopped['orders'][0]['result']['artifact']['content']
                assert stopped['usage']['in_flight'] == []
                assert len(provider.calls) == (2 if complete else 1)
                if not complete:
                    assert stopped['orders'][1]['attempts'] == 0
                    assert stopped['usage']['usd_known'] == 0
                    assert 'unknown' in stopped['error'] or 'unmetered' in stopped['error']
            finally: s.close()
            fresh_provider = Provider(); reopened = session(Host(directory), fresh_provider)
            try:
                resumed = execute(reopened)
                assert resumed['state'] == ('completed' if complete else 'needs_input')
                assert not fresh_provider.calls
                assert resumed['orders'][0]['attempts'] == 1
            finally: reopened.close()
            # Unknown usage does not invalidate work already completed at the boundary.
            single = session(Host(directory / 'single'), WireProvider())
            try:
                work.create(single, {'workflow_id': 'research', 'definition': definition(1, {cap: 100})})
                finished = execute(single)
                assert finished['state'] == 'completed'
                assert finished['usage']['tokens_complete'] is complete
                assert finished['usage']['cost_complete'] is complete
            finally: single.close()
