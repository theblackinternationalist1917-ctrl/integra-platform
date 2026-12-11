"""Claude Code-style navigation: list notes by name, grep every note for text.

Offered only to hosts that declare vault.list and vault.grep; hits are cited evidence, and an edit
to a line found by grep needs no read. `hostnav` is the reference a Python host uses; its answers
match the GUI's vaultNav.js on the same cases (test/vaultNav.test.js there)."""
import hashlib
import json

import pytest

from integra_runtime import hostnav
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall

NOTES = {
    'Hermes Output/Transcriptions/ICP - The Struggle Against Prostitution - 1921.md': 'Title\nA speech by Comrade Kollontia.\nNothing else.\n',
    'Hermes Output/Transcriptions/CAF - Workers Councils - 1920.md': 'Councils.\nKollontai is not here, but KOLLONTAI  is.\n',
    'Templates/Credit - Title - Year.md': '# LIBRARY TEXT TEMPLATE\nauthor:\n',
    'Index.md': 'See [[Credit - Title - Year]].\n',
}


@pytest.fixture
def vault(tmp_path):
    for name, text in NOTES.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True); (tmp_path / name).write_text(text)
    return tmp_path


class DiskHost:
    def __init__(self, root): self.root, self.calls = root, []
    def __call__(self, name, args, cancel):
        self.calls.append(name)
        if name in ('vault.list', 'vault.grep'): return hostnav.handle(self.root, name, args)
        if name == 'vault.search': return []
        if name == 'vault.read':
            text = (self.root / args['path']).read_text()
            return {'path': args['path'], 'content': text, 'exists': True, 'editor_revision': None, 'author': 'unknown',
                    'revision': hashlib.sha256(text.encode()).hexdigest()}
        raise AssertionError(name)


def session(root, *responses, capabilities=('vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep')):
    events, provider = [], StubProvider(*responses)
    s = Session('s', str(root), RuntimeConfig.from_dict({'verifier': 'rules'}), DiskHost(root), events.append,
                provider_factory=lambda config, **kw: provider, capabilities=capabilities)
    return s, events, provider


def test_the_reference_host_answers_as_the_gui_does(vault):
    listed = hostnav.handle(vault, 'vault.list', {})
    assert listed['total'] == 4 and {'path': 'Hermes Output/Transcriptions', 'notes': 2} in listed['folders']
    assert hostnav.handle(vault, 'vault.list', {'pattern': '*192?*'})['total'] == 2
    assert hostnav.glob_matcher('Hermes Output/**/*.md')('Hermes Output/Transcriptions/a.md')
    assert not hostnav.glob_matcher('Hermes Output/*.md')('Hermes Output/Transcriptions/a.md')
    found = hostnav.handle(vault, 'vault.grep', {'text': 'kollontai'})
    assert found['total'] == 1 and found['files'][0]['hits'] == [{'line': 2, 'text': 'Kollontai is not here, but KOLLONTAI  is.'}]
    assert hostnav.handle(vault, 'vault.grep', {'text': 'KOLLONTAI is'})['total'] == 1


def test_navigation_is_offered_only_to_hosts_that_can_list_and_grep(vault):
    s, _, provider = session(vault, Response(text='Hello.'))
    s.run('t', 'hi'); s.close()
    offered = {t['function']['name'] for t in provider.calls[0]['tools']}
    assert {'list_notes', 'grep_notes'} <= offered and 'grep_notes' in provider.calls[0]['messages'][0]['content']
    s, _, provider = session(vault, Response(text='Hello.'), capabilities=('vault.search', 'vault.read', 'vault.apply'))
    s.run('t', 'hi'); s.close()
    assert not {'list_notes', 'grep_notes'} & {t['function']['name'] for t in provider.calls[0]['tools']}
    assert 'grep_notes' not in provider.calls[0]['messages'][0]['content']


def test_a_typo_found_by_grep_is_fixed_without_reading_the_note(vault):
    path = 'Hermes Output/Transcriptions/ICP - The Struggle Against Prostitution - 1921.md'
    s, events, provider = session(vault,
        Response(tool_calls=[ToolCall('g', 'grep_notes', {'text': 'Kollontia'})]),
        Response(tool_calls=[ToolCall('e', 'edit_note', {'path': path, 'edits': [{'old_text': 'Comrade Kollontia', 'new_text': 'Comrade Kollontai'}], 'reason': 'typo'})]),
        Response(text='Done.'))
    s.run('t', 'fix the typo Kollontia'); s.close()
    grep = json.loads(provider.calls[1]['messages'][-1]['content'])
    assert grep['matches'] == 1 and grep['notes'] == [{'path': path, 'matches': 1}] and grep['evidence'][0]['start_line'] == 2
    proposal = next(e for e in events if e['type'] == 'proposal')['proposal']
    assert proposal['new_text'] == NOTES[path].replace('Kollontia', 'Kollontai')
    assert 'vault.read' in s.host.calls and not [e for e in events if e['type'] == 'tool' and e.get('name') == 'read_note']


def test_list_notes_finds_by_name(vault):
    s, events, provider = session(vault, Response(tool_calls=[ToolCall('l', 'list_notes', {'pattern': '*1921*'})]), Response(text='One.'))
    s.run('t', 'which notes are from 1921?'); s.close()
    listed = json.loads(provider.calls[1]['messages'][-1]['content'])
    assert listed == {'total': 1, 'notes': ['Hermes Output/Transcriptions/ICP - The Struggle Against Prostitution - 1921.md']}


RG = '/Users/anonymous/Documents/Integra GUI/vendor/ripgrep/rg'


@pytest.mark.skipif(not __import__('os').path.exists(RG), reason='ripgrep is fetched by the GUI: npm run fetch-ripgrep')
def test_with_ripgrep_the_reference_host_takes_regular_expressions_like_the_gui(vault, monkeypatch):
    monkeypatch.setenv('INTEGRA_RG', RG)
    both = hostnav.handle(vault, 'vault.grep', {'text': 'Kollontai|Kollontia', 'regex': True})
    assert both['total'] == 2 and both['file_total'] == 2
    spaced = hostnav.handle(vault, 'vault.grep', {'text': 'kollontai is'})
    assert spaced['files'][0]['hits'] == [{'line': 2, 'text': 'Kollontai is not here, but KOLLONTAI  is.', 'at': 0}]
    with pytest.raises(ValueError, match='unclosed'):
        hostnav.handle(vault, 'vault.grep', {'text': '(unclosed', 'regex': True})
    assert hostnav.handle(vault, 'vault.grep', {'text': '(unclosed'})['total'] == 0


def test_without_ripgrep_a_regular_expression_is_refused_not_misread(vault, monkeypatch):
    monkeypatch.setattr(hostnav, 'ripgrep', lambda: None)
    with pytest.raises(ValueError, match='ripgrep'):
        hostnav.handle(vault, 'vault.grep', {'text': 'a|b', 'regex': True})
