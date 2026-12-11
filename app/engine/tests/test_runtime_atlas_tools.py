"""Atlas tools (plan 02 §5.6): offered only to a host that answers atlas.*, each a thin call to the host, which runs
recipes and checks quotes itself; the long-running ones get a longer host deadline."""
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall

CAPS = ('vault.search', 'vault.read', 'vault.apply', 'atlas.list', 'atlas.read', 'atlas.focus', 'atlas.dryRun', 'atlas.check', 'atlas.propose')


class Host:
    def __init__(self): self.calls = []
    def __call__(self, name, args, cancel):
        self.calls.append((name, args))
        if name == 'vault.search': return []
        return {'ok': True, 'name': name}


def session(*responses, caps=CAPS):
    events, provider, host = [], StubProvider(*responses), Host()
    s = Session('s', '/tmp/v', RuntimeConfig.from_dict({'verifier': 'rules'}), host, events.append,
                provider_factory=lambda config, **kw: provider, capabilities=caps)
    return s, provider, host


def test_offered_only_to_a_host_with_atlases():
    s, provider, _ = session(Response(text='Hi.'))
    s.run('t', 'hi'); s.close()
    names = {t['function']['name'] for t in provider.calls[0]['tools']}
    assert {'list_atlases', 'read_atlas', 'focus_atlas', 'try_atlas_recipe', 'check_atlas_rows', 'propose_atlas_change'} <= names
    s, provider, _ = session(Response(text='Hi.'), caps=CAPS[:3])
    s.run('t', 'hi'); s.close()
    assert not any(t['function']['name'].endswith('atlas') or 'atlas' in t['function']['name'] for t in provider.calls[0]['tools'])


def test_each_tool_is_a_host_call():
    recipe = {'version': 1, 'source': {'url': 'https://x.org/'}, 'fetch': {'type': 'download', 'url': 'https://x.org/a.csv', 'format': 'csv'}}
    s, _, host = session(
        Response(tool_calls=[ToolCall('1', 'try_atlas_recipe', {'recipe': recipe})]),
        Response(tool_calls=[ToolCall('2', 'check_atlas_rows', {'extraction': {'rows': [{'title': 'A', '_source': {'url': 'u', 'quote': 'q'}}]}})]),
        Response(tool_calls=[ToolCall('3', 'propose_atlas_change', {'proposal': {'create': 'Fossil', 'recipes': [{'name': 'L', 'recipe': recipe}]}})]),
        Response(tool_calls=[ToolCall('4', 'focus_atlas', {'atlas': 'Fossil.atlas', 'feature': 'l:1'})]),
        Response(text='Done.'))
    s.run('t', 'make an atlas'); s.close()
    names = [n for n, _ in host.calls if n.startswith('atlas.')]
    assert names == ['atlas.dryRun', 'atlas.check', 'atlas.propose', 'atlas.focus']
    assert host.calls[[n for n, _ in host.calls].index('atlas.dryRun')][1] == {'recipe': recipe}
    assert host.calls[[n for n, _ in host.calls].index('atlas.check')][1]['rows'][0]['title'] == 'A'
