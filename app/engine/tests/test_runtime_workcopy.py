"""A sealed vault's working copy for shell commands (plan 06 §5.4): offered only for a sealed vault on a host that can
make one, never points the shell at the ciphertext folder, brings changed notes back as proposals, and is wiped when
the turn ends."""
import hashlib
from pathlib import Path

from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall

NOTES = {'Plans/Venue.md': 'Venue: hall A\n', 'Index.md': 'Start here\n'}
CAPS = ('vault.search', 'vault.read', 'vault.apply', 'vault.workcopy')


class SealedHost:
    """Answers vault.workcopy by writing the notes into the engine's destination, as the GUI does after decrypting."""
    def __init__(self): self.calls = []
    def __call__(self, name, args, cancel):
        self.calls.append((name, args))
        if name == 'vault.workcopy':
            dest, copied = Path(args['dest']), []
            for rel, text in NOTES.items():
                if any(not p or rel == p or rel.startswith(p.rstrip('/') + '/') for p in args['paths']):
                    (dest / rel).parent.mkdir(parents=True, exist_ok=True); (dest / rel).write_text(text)
                    copied.append({'path': rel, 'size': len(text)})
            return {'copied': copied, 'skipped': []}
        if name == 'vault.read':
            text = NOTES.get(args['path'], '')
            return {'path': args['path'], 'content': text, 'exists': args['path'] in NOTES, 'editor_revision': None,
                    'author': 'unknown', 'revision': hashlib.sha256(text.encode()).hexdigest()}
        if name == 'vault.search': return []
        if name == 'vault.apply': return {'ok': True}
        raise AssertionError(name)


def session(*responses, key='a' * 44, caps=CAPS):
    events, provider, host = [], StubProvider(*responses), SealedHost()
    s = Session('s', '/nonexistent/sealed', RuntimeConfig.from_dict({'verifier': 'rules'}), host, events.append,
                provider_factory=lambda config, **kw: provider, capabilities=caps)
    s.general = True
    s.index_key = key
    return s, events, provider, host


def offered(provider):
    return {t['function']['name']: t['function'] for t in provider.calls[0]['tools']}


def test_offered_only_for_a_sealed_vault_on_a_capable_host():
    s, _, provider, _ = session(Response(text='Hi.'))
    s.run('t', 'hi'); s.close()
    tools = offered(provider)
    assert 'workcopy' in tools and '$INTEGRA_VAULT' not in tools['shell']['description']
    assert 'encrypted' in tools['shell']['description']
    s, _, provider, _ = session(Response(text='Hi.'), key=None)
    s.run('t', 'hi'); s.close()
    assert 'workcopy' not in offered(provider)
    s, _, provider, _ = session(Response(text='Hi.'), caps=CAPS[:3])
    s.run('t', 'hi'); s.close()
    assert 'workcopy' not in offered(provider)


def test_copy_is_made_where_commands_run_and_wiped_when_the_turn_ends():
    s, _, _, host = session(
        Response(tool_calls=[ToolCall('1', 'workcopy', {'paths': ['Plans']})]),
        Response(tool_calls=[ToolCall('2', 'shell', {'command': 'cat vault/Plans/Venue.md'})]),
        Response(text='Hall A.'))
    root = Path(s.scratch.name) / 'vault'
    seen = {}
    original = s.tool_shell
    def shell(args, message):
        seen['exists'] = (root / 'Plans/Venue.md').read_text()
        out = original(args, message)
        seen['out'] = out['text']
        return out
    s.tool_shell = shell
    s.run('t', 'where is the venue?')
    assert seen['exists'] == 'Venue: hall A\n' and 'hall A' in seen['out']
    assert host.calls[0][0] == 'vault.workcopy' and host.calls[0][1]['dest'] == str(root)
    assert not root.exists() and s.workcopy is None
    s.close()


def test_a_changed_note_comes_back_as_a_proposal_only_with_write():
    s, _, _, _ = session()
    s.workcopy = None
    from integra_runtime import workcopy
    w = workcopy.Workcopy(s)
    w.fetch(['Plans'], write=True)
    (w.root / 'Plans/Venue.md').write_text('Venue: hall B\n')
    proposed = []
    s.propose = lambda path, record, text, reason, message, **kw: proposed.append((path, text)) or {}
    line = w.settle('m')
    assert proposed == [('Plans/Venue.md', 'Venue: hall B\n')] and 'Proposed for review' in line
    w2 = workcopy.Workcopy(s)
    w2.fetch(['Index.md'], write=False)
    (w2.root / 'Index.md').write_text('changed')
    assert w2.settle('m') == ''
    w.wipe(); w2.wipe(); s.close()
