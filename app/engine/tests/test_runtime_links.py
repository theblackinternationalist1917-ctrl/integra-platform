"""The vault's own link graph as a bounded tool: the lines a note's [[wikilinks]] sit on, and the
lines of other notes that link back at it.

Offered only to hosts that declare vault.links; every returned entry is cited evidence, the listing
and the citations are one population, and ambiguity is *returned* rather than resolved: a link naming
a note the vault holds more than once — outgoing or incoming — comes back with its candidates, a link
naming no note is counted, and a note that could not be read is named so an empty answer is not mistaken
for "nothing points here". `hostnav` is the reference a Python host uses, and its answers are the ones
the GUI's index gives (keyOf / linksIn in `src/main/vaultIndex.js`): the same key, the same fenced-code
rule, the same self-exclusion.
"""
import hashlib
import json
import pathlib

import pytest

from integra_runtime import hostnav
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import Response, StubProvider, ToolCall

NOTES = {
    'Index.md': 'Contents.\nSee [[Credit - Title - Year]] and [[Missing note]].\n',
    'Templates/Credit - Title - Year.md': '# LIBRARY TEXT TEMPLATE\nauthor:\n\nSee [[Index|the contents]] again.\n',
    'Hermes Output/Transcriptions/IA - A Speech - 1921.md': (
        'Title\nA speech.\nSee [[index.md]]\n```\n[[fenced]]\n```\nStill [[INDEX]] here.\n'),
    'Self.md': 'Me.\nSee [[Self]].\n',
    'A/Note.md': 'One.\n',
    'B/Note.md': 'Two.\n',
    'Cites.md': 'See [[Note]] and [[Note|the other one]].\n',
}
INDEX = 'Index.md'
SPEECH = 'Hermes Output/Transcriptions/IA - A Speech - 1921.md'
TEMPLATE = 'Templates/Credit - Title - Year.md'


def vault(tmp_path):
    for name, text in NOTES.items():
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    return tmp_path


class DiskHost:
    def __init__(self, root): self.root, self.calls = root, []

    def __call__(self, name, args, cancel):
        self.calls.append(name)
        if name in ('vault.list', 'vault.grep', 'vault.links'):
            return hostnav.handle(self.root, name, args)
        if name == 'vault.search':
            return []
        if name == 'vault.read':
            text = (self.root / args['path']).read_text()
            return {'path': args['path'], 'content': text, 'exists': True, 'editor_revision': None, 'author': 'unknown',
                    'revision': hashlib.sha256(text.encode()).hexdigest()}
        raise AssertionError(name)


LINKED = ('vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep', 'vault.links')


def session(root, *responses, capabilities=LINKED):
    events, provider = [], StubProvider(*responses)
    s = Session('s', str(root), RuntimeConfig.from_dict({'verifier': 'rules'}), DiskHost(root), events.append,
                provider_factory=lambda config, **kw: provider, capabilities=capabilities)
    return s, events, provider


def edges(answer, direction):
    return [e for e in answer['links'] if e['direction'] == direction]


def asked(provider):
    return json.loads(provider.calls[1]['messages'][-1]['content'])


def destinations(entry):
    return [target.get('note') or target.get('ambiguous') for target in entry['targets']]


def test_the_reference_host_resolves_links_the_way_the_gui_index_does(tmp_path):
    root = vault(tmp_path)
    about = hostnav.handle(root, 'vault.links', {'path': INDEX})
    # Its own links: the resolved one, and the one that names no note here.
    assert [e['other'] for e in edges(about, 'out')] == [TEMPLATE, None]
    assert about['total_outgoing'] == 2 and about['unresolved'] == 1
    assert edges(about, 'out')[0]['line'] == 2 and edges(about, 'out')[1]['line'] == 2
    # Who links here: the alias and the extension/case-folded links all count, sorted by note then line.
    assert [(e['path'], e['line']) for e in edges(about, 'in')] == [(SPEECH, 3), (SPEECH, 7), (TEMPLATE, 4)]
    assert about['total_incoming'] == 3
    # A note that links to itself is not its own backlink.
    me = hostnav.handle(root, 'vault.links', {'path': 'Self.md'})
    assert [e['other'] for e in edges(me, 'out')] == ['Self.md'] and edges(me, 'in') == []


def test_a_link_to_a_name_the_vault_holds_twice_returns_the_candidates(tmp_path):
    """The requirement is to return ambiguity, not to invent a destination: `[[Note]]` with A/Note.md and
    B/Note.md in the vault names both, and the GUI's own index treats the key as shared. The rule holds in
    both directions — an incoming line reaching a key two notes share is no more definite than an
    outgoing one."""
    root = vault(tmp_path)
    cites = hostnav.handle(root, 'vault.links', {'path': 'Cites.md'})
    assert [e['other'] for e in edges(cites, 'out')] == [None, None]
    assert [e['ambiguous'] for e in edges(cites, 'out')] == [['A/Note.md', 'B/Note.md']] * 2
    for twin in ('A/Note.md', 'B/Note.md'):
        reached = hostnav.handle(root, 'vault.links', {'path': twin})
        assert [e['path'] for e in edges(reached, 'in')] == ['Cites.md'] * 2
        assert [e['other'] for e in edges(reached, 'in')] == [None, None]
        assert [e['ambiguous'] for e in edges(reached, 'in')] == [['A/Note.md', 'B/Note.md']] * 2
    # Through the tool, the candidates reach the model and it is told not to choose.
    s, _, provider = session(root,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Cites.md'})]),
        Response(text='Two candidates.'))
    s.run('t', 'where does Cites point?'); s.close()
    result = asked(provider)
    assert len(result['links']) == 1                                  # both links sit on one line
    assert [t['ambiguous'] for t in result['links'][0]['targets']] == [['A/Note.md', 'B/Note.md']] * 2
    assert all(t['note'] is None for t in result['links'][0]['targets'])
    assert 'ask which one is meant rather than picking one' in result['note']


def test_a_cited_line_carries_every_destination_it_names(tmp_path):
    """Bounding the listing must not bound the *destinations*: a line naming an ordinary note and an
    ambiguous one keeps both, or the ambiguous half disappears behind the citation they share."""
    (tmp_path / 'Index.md').write_text('index\n')
    for name, text in (('A/Note.md', 'a\n'), ('B/Note.md', 'b\n')):
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    (tmp_path / 'Cites.md').write_text('See [[Index]] and [[Note]].\n')
    s, _, provider = session(tmp_path,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Cites.md'})]),
        Response(text='One of each.'))
    s.run('t', 'where does Cites point?'); s.close()
    result = asked(provider)
    assert result['outgoing'] == 2 and len(result['links']) == 1
    assert destinations(result['links'][0]) == ['Index.md', ['A/Note.md', 'B/Note.md']]
    assert '1 link(s) name a note this vault holds more than once' in result['note']


def test_a_link_inside_a_code_fence_is_not_a_link(tmp_path):
    root = vault(tmp_path)
    assert [link['target'] for link in hostnav.links_in(NOTES[SPEECH])] == ['index.md', 'INDEX']
    answer = hostnav.handle(root, 'vault.links', {'path': SPEECH})
    assert [e['line'] for e in edges(answer, 'out')] == [3, 7]        # line 5, inside the fence, is not one
    assert 'fenced' not in json.dumps(answer)


def test_a_long_line_is_cited_with_the_link_it_carries(tmp_path):
    """A citation that takes the head of a long line can leave out the very link it stands for: a link at
    column 250 of a 258-character line, cited from the line's head, held no `[[Leaf]]` at all."""
    (tmp_path / 'Leaf.md').write_text('leaf\n')
    (tmp_path / 'Late.md').write_text('x' * 250 + ' [[Leaf]]\n')
    mention = hostnav.links_in((tmp_path / 'Late.md').read_text())[0]
    assert '[[Leaf]]' in mention['text'] and mention['text'][mention['at']:mention['at'] + 8] == '[[Leaf]]'
    # The boundary: a long line whose whole window before the link is whitespace. ``strip()`` shortens
    # the span by that whitespace, so the offset has to come off with it or ``text[at:]`` misses the
    # link the span still holds.
    spaced = ' ' * 250 + '[[Leaf]] tail'
    spaced_mention = hostnav.links_in(spaced)[0]
    assert spaced_mention['text'] == '[[Leaf]] tail', spaced_mention
    assert spaced_mention['at'] == 0, 'the offset is where the link starts inside the *trimmed* span'
    assert spaced_mention['text'][spaced_mention['at']:spaced_mention['at'] + 8] == '[[Leaf]]', spaced_mention
    s, _, provider = session(tmp_path,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Late.md'})]),
        Response(text='One leaf.'))
    s.run('t', 'what does Late link to?'); s.close()
    result = asked(provider)
    assert destinations(result['links'][0]) == ['Leaf.md']
    assert '[[Leaf]]' in result['evidence'][0]['text']


def test_an_unreadable_note_is_named_rather_than_counted_as_no_links(tmp_path):
    """Swallowing the error would answer "nothing points here" about a vault that was only partly read —
    the reading a person would act on before moving a note."""
    def read(path):
        if path == 'Cites.md':
            raise PermissionError('denied')
        return 'index\n'
    answer = hostnav.links(['Index.md', 'Cites.md'], read, 'Index.md')
    assert answer['total_incoming'] == 0 and answer['unreadable'] == ['Cites.md']
    assert '1 note(s) could not be read' in answer['note']

    class HalfHost(DiskHost):
        def __call__(self, name, args, cancel):
            if name == 'vault.links':
                return hostnav.links(['Index.md', 'Cites.md'], read, args['path'])
            return super().__call__(name, args, cancel)

    (tmp_path / 'Index.md').write_text('index\n')
    (tmp_path / 'Cites.md').write_text('See [[Index]].\n')
    events, provider = [], StubProvider(
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Index.md'})]), Response(text='Unclear.'))
    s = Session('s', str(tmp_path), RuntimeConfig.from_dict({'verifier': 'rules'}), HalfHost(tmp_path), events.append,
                provider_factory=lambda config, **kw: provider, capabilities=LINKED)
    s.run('t', 'what links to Index?'); s.close()
    result = asked(provider)
    assert result['incoming'] == 0 and '1 note(s) could not be read' in result['note']


def test_the_graph_tool_is_offered_only_to_a_host_that_resolves_links(tmp_path):
    root = vault(tmp_path)
    s, _, provider = session(root, Response(text='Hello.'))
    s.run('t', 'hi'); s.close()
    offered = {t['function']['name'] for t in provider.calls[0]['tools']}
    assert 'note_links' in offered and 'note_links' in provider.calls[0]['messages'][0]['content']
    s, _, provider = session(root, Response(text='Hello.'), capabilities=('vault.search', 'vault.read', 'vault.apply'))
    s.run('t', 'hi'); s.close()
    assert 'note_links' not in {t['function']['name'] for t in provider.calls[0]['tools']}
    assert 'note_links' not in provider.calls[0]['messages'][0]['content']


def test_a_notes_links_come_back_as_cited_evidence(tmp_path):
    root = vault(tmp_path)
    s, _, provider = session(root,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': INDEX})]),
        Response(text='Two notes link here.'))
    s.run('t', 'what links to Index?'); s.close()
    result = asked(provider)
    assert result['outgoing'] == 2 and result['incoming'] == 3
    cited = {row['id'] for row in result['evidence']}
    assert cited and {entry['evidence'] for entry in result['links']} <= cited
    by_id = {row['id']: row for row in result['evidence']}
    for entry in result['links']:
        row = by_id[entry['evidence']]
        assert row['path'] == entry['note'] and row['start_line'] == entry['line']
    # Every entry is the line of the note it is written in — not of the note that was asked about.
    assert {row['path'] for row in result['evidence']} == {INDEX, TEMPLATE, SPEECH}
    assert [entry['targets'][0]['note'] for entry in edges(result, 'in')] == [INDEX] * 3
    assert s.host.calls.count('vault.links') == 1


def test_the_listing_is_one_entry_per_cited_line_and_says_what_it_left_out(tmp_path):
    """The listing and the citations are one population, so neither can outrun the other: two links on one
    line are one cited line, and a hub whose lines exceed the evidence budget reports the host's own totals
    rather than the number of rows it happened to keep."""
    for i in range(20):
        (tmp_path / f'Leaf {i:02d}.md').write_text('A leaf.\n')
    (tmp_path / 'Hub.md').write_text('Hub.\n' + ''.join(f'See [[Leaf {i:02d}]].\n' for i in range(20)))
    (tmp_path / 'Pair.md').write_text('One line: [[Leaf 00]] and [[Leaf 01]].\n')
    s, _, provider = session(tmp_path,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Hub.md'})]),
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Pair.md'})]),
        Response(text='Leaves.'))
    s.run('t', 'what does Hub point at?'); s.close()
    hub = json.loads(provider.calls[1]['messages'][-1]['content'])
    pair = json.loads(provider.calls[2]['messages'][-1]['content'])
    assert hub['outgoing'] == 20
    assert len(hub['links']) == len(hub['evidence']) < 20
    assert '20 links around this note' in hub['note'] and f'cited here: {len(hub["links"])}' in hub['note']
    assert pair['outgoing'] == 2 and len(pair['links']) == 1 == len(pair['evidence'])
    assert destinations(pair['links'][0]) == ['Leaf 00.md', 'Leaf 01.md']
    assert '2 links around this note; cited here: 1.' in pair['note']


def test_more_edges_than_the_host_will_list_arrive_with_the_hosts_own_notice(tmp_path):
    """The host caps its own answer; the tool must bound the listing *and* pass that notice through rather
    than calling the capped number the total."""
    (tmp_path / 'Leaf.md').write_text('leaf\n')
    (tmp_path / 'Hub.md').write_text(' '.join('[[Leaf]]' for _ in range(201)) + '\n')
    listed = hostnav.handle(tmp_path, 'vault.links', {'path': 'Hub.md'})
    assert listed['total_outgoing'] == 201 and len(listed['links']) == 200
    assert 'the first 200 are listed' in listed['note']
    s, _, provider = session(tmp_path,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': 'Hub.md'})]),
        Response(text='One leaf, many links.'))
    s.run('t', 'what does Hub point at?'); s.close()
    result = asked(provider)
    # Bounded and accounted from the host's totals: never the capped 200 rows as though they were all of
    # them, and never the host's own truncation notice dropped on the floor.
    assert result['outgoing'] == 201 and 0 < len(result['links']) == len(result['evidence']) < 201
    assert f'201 links around this note; cited here: {len(result["links"])}.' in result['note']
    assert 'the first 200 are listed' in result['note']


def test_a_link_that_names_no_note_is_reported_rather_than_dropped(tmp_path):
    root = vault(tmp_path)
    s, _, provider = session(root,
        Response(tool_calls=[ToolCall('l', 'note_links', {'path': INDEX})]),
        Response(text='One of them goes nowhere.'))
    s.run('t', 'what is Index connected to?'); s.close()
    result = asked(provider)
    assert result['outgoing'] == 2
    assert '1 link(s) in this note name no note in the vault; they are not links to anything here.' in result['note']


#: The one corpus artifact, read here and by the GUI's `test/vaultLinks.test.js` — the same file, so
#: the key the two sides agree on, the fenced-code rule, the self-exclusion and the refusal to resolve
#: an ambiguous link are each red in *both* suites if either implementation drifts, and an edit to the
#: corpus moves both rather than leaving two hand copies to agree by construction. It lives in the GUI
#: checkout (that suite runs standalone and always loads it), so this test skips where the GUI is not
#: present, the way `test_runtime_nav.py`'s ripgrep case does — but only where the *checkout* is absent:
#: a corpus missing from a checkout that is here is a failure, not a skip.
GUI_CHECKOUT = pathlib.Path('/Users/anonymous/Documents/Integra GUI')
GUI_CORPUS = GUI_CHECKOUT / 'test/fixtures/links-corpus.json'
CORPUS_NOTES = 7


@pytest.mark.skipif(not GUI_CHECKOUT.exists(), reason='the Integra GUI checkout is not here')
def test_the_reference_host_and_the_gui_index_read_one_fixture_the_same(tmp_path):
    # The loader's own reading: the checkout is present (the skipif above), so a missing, emptied or
    # truncated artifact fails here rather than reading as "nothing drifted" in the assertions below.
    assert GUI_CORPUS.is_file(), f'{GUI_CORPUS} is missing though the GUI checkout is present'
    SHARED = json.loads(GUI_CORPUS.read_text())
    assert len(SHARED) == CORPUS_NOTES, f'{GUI_CORPUS} does not carry the {CORPUS_NOTES}-note corpus'
    for name, text in SHARED.items():
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    paths = sorted(SHARED)
    edges_of = lambda rel: hostnav.links(paths, lambda p: (tmp_path / p).read_text(), rel)
    shape = lambda answer: [(e['direction'], e['path'], e['target'], e['other'], e['line'])
                            for e in answer['links']]

    index = edges_of('Index.md')
    assert (index['total_outgoing'], index['total_incoming'], index['unresolved']) == (2, 0, 0)
    assert shape(index) == [('out', 'Index.md', 'Alpha', 'notes/Alpha.md', 2),
                            ('out', 'Index.md', 'Meta', 'meta/Meta.md', 2)]

    # A fenced `[[Alpha]]` is an example, so Meta's only edge is the incoming one.
    assert shape(edges_of('meta/Meta.md')) == [('in', 'Index.md', 'Meta', 'meta/Meta.md', 2)]

    # A self-link is an outgoing edge and never its own backlink.
    self_note = edges_of('Self.md')
    assert shape(self_note) == [('out', 'Self.md', 'Self', 'Self.md', 1)]
    assert self_note['total_incoming'] == 0

    # Ambiguity, both directions: candidates, never one invented destination.
    hub = edges_of('Hub.md')
    assert (hub['unresolved'], hub['total_outgoing']) == (1, 2)
    assert hub['links'][0]['other'] is None
    assert hub['links'][0]['ambiguous'] == ['Twins/One/Same.md', 'Twins/Two/Same.md']
    assert 'ambiguous' not in hub['links'][1]
    twin = edges_of('Twins/One/Same.md')['links'][0]
    assert (twin['direction'], twin['other']) == ('in', None)
    assert twin['ambiguous'] == ['Twins/One/Same.md', 'Twins/Two/Same.md']

    # A link written as a bare name reaches the same note a path does; its own unresolved link stays
    # an edge of Alpha.
    alpha = edges_of('notes/Alpha.md')
    assert [e['path'] for e in alpha['links'] if e['direction'] == 'in'] == ['Index.md']
    assert [e['target'] for e in alpha['links'] if e['direction'] == 'out'] == ['Beta']
