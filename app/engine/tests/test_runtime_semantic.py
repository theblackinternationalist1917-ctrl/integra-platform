"""Search by meaning: passages identical to the app's, an index kept current per note, and a fusion
in which a passage found by keywords and by meaning is one passage — never stale text.

A stand-in embedder (words hashed into 384 dimensions) keeps these fast; the real model's parity
with its reference (tokens 3,163/3,163 identical, vectors cosine >= 0.9998) was measured when it
was added, and its retrieval quality is in docs/RUNTIME_V2.md."""
import hashlib
import json
import threading

import numpy as np
import pytest

from integra_runtime import hostnav, semantic
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.passages import passages


def test_passages_split_exactly_as_the_app_does():
    para = lambda n: f'Paragraph {n}. ' + 'A sentence about the working day. ' * 8
    text = '\n\n'.join(['# Title 😀', para(1), para(2), 'A long one. ' + 'It keeps going with more sentences here. ' * 60, para(3)])
    # search.js passages() on the same text, in the app's own (UTF-16) offsets
    app = [[0, 584], [586, 1663], [1664, 3058], [3060, 3345]]
    assert [[semantic._utf16(text, s), semantic._utf16(text, e)] for s, e in passages(text)] == app


class Words:
    """A stand-in embedder: each word hashed to a dimension. Similar words, similar vectors."""
    calls = 0
    def embed(self, texts):
        Words.calls += len(texts)
        out = np.zeros((len(texts), 384), dtype=np.float32)
        for i, t in enumerate(texts):
            for w in t.lower().split():
                out[i, int(hashlib.md5(w.strip('.,').encode()).hexdigest(), 16) % 384] += 1
        return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    def embed_query(self, q):
        return self.embed([q])[0]


@pytest.fixture
def vault(tmp_path, monkeypatch):
    monkeypatch.setenv('INTEGRA_SEARCH_DIR', str(tmp_path / 'search'))
    root = tmp_path / 'vault'; root.mkdir()
    (root / 'speech.md').write_text('The congress heard a speech on prostitution.\n\nShe urged labour for all.\n')
    (root / 'budget.md').write_text('The treasurer reported the budget.\n')
    return root


def host_for(root):
    def host(name, args, cancel=None):
        if name in ('vault.list', 'vault.grep'): return hostnav.handle(root, name, args)
        if name == 'vault.read':
            text = (root / args['path']).read_text()
            return {'path': args['path'], 'content': text, 'exists': True, 'editor_revision': None, 'author': 'unknown',
                    'revision': hashlib.sha256(text.encode()).hexdigest()}
        if name == 'vault.search': return []
        raise AssertionError(name)
    return host


def test_the_index_is_built_once_and_then_only_changed_notes_are_embedded(vault):
    import os, time
    index = semantic.Index(str(vault)); host = host_for(vault); stop = threading.Event()
    Words.calls = 0; index.update(host, Words(), stop)
    assert index.ready() and Words.calls == 2 and {r[0] for r in index.rows} == {'speech.md', 'budget.md'}
    Words.calls = 0; index.update(host, Words(), stop); assert Words.calls == 0          # nothing changed
    (vault / 'budget.md').write_text('The treasurer reported a deficit.\n'); t = time.time() + 5; os.utime(vault / 'budget.md', (t, t))
    (vault / 'speech.md').unlink()
    Words.calls = 0; index.update(host, Words(), stop)
    assert Words.calls == 1 and {r[0] for r in index.rows} == {'budget.md'}
    again = semantic.Index(str(vault))                                           # read back from disk
    assert again.rows == index.rows and np.allclose(again.vectors, index._merged(), atol=1e-3)


def test_fusion_ranks_what_both_find_first():
    assert semantic.fuse(['a', 'b', 'c'], ['c', 'd'], 3)[0] == 'c'
    assert set(semantic.fuse(['a'], ['b'], 5)) == {'a', 'b'}


def test_unchanged_vault_refresh_does_not_rewrite_the_index(vault, monkeypatch):
    index = semantic.Index(str(vault))
    host = host_for(vault)
    index.update(host, Words(), threading.Event())
    vectors = index.vectors
    stored = {p.name: p.stat().st_mtime_ns for p in index.folder.iterdir()}
    def no_save():
        pytest.fail('An unchanged vault should not rewrite its saved index')
    monkeypatch.setattr(index, 'save', no_save)
    states = []
    index.update(host, Words(), threading.Event(), progress=states.append)
    assert index.vectors is vectors
    assert {p.name: p.stat().st_mtime_ns for p in index.folder.iterdir()} == stored
    assert states[-1]['status'] == 'ready'


def test_query_embedding_does_not_block_index_updates(vault):
    index = semantic.Index(str(vault))
    index.update(host_for(vault), Words(), threading.Event())
    class UpdatingWords(Words):
        def embed_query(self, question):
            assert index.lock.acquire(blocking=False), 'Inference must not hold the index lock'
            try:
                # The index may change while the model runs; ranking uses the latest matching rows.
                index.rows = [['changed.md', 0, 7, 0, 'fingerprint']]
                index.vectors = np.ones((1, 384), dtype=np.float32)
                index._new = []
            finally:
                index.lock.release()
            return super().embed_query(question)
    result = index.query('changed', UpdatingWords())
    assert len(result) == 1 and result[0][0] == 'changed.md'


@pytest.mark.parametrize('slow_step', ['ready', 'index_for'])
def test_opening_vault_does_not_wait_for_search_index_loading(vault, monkeypatch, slow_step):
    import io
    from integra_runtime import embed
    from integra_runtime.server import Server
    started, release, finished = threading.Event(), threading.Event(), threading.Event()
    def slow(*args):
        started.set()
        assert release.wait(3), 'Vault opening waited for search startup'
        return True if slow_step == 'ready' else index
    index = type('Index', (), {'update': lambda *args, **kwargs: finished.set()})()
    monkeypatch.setattr(embed, 'ready', slow if slow_step == 'ready' else lambda: True)
    monkeypatch.setattr(semantic, 'index_for', slow if slow_step == 'index_for' else lambda vault, key=None: index)
    monkeypatch.setattr(semantic, 'embedder', lambda: Words())
    monkeypatch.setattr('integra_runtime.credentials.load', lambda names: None)
    output = io.StringIO()
    server = Server(io.StringIO(), output, RuntimeConfig())
    try:
        server.dispatch({'v': 2, 'id': 'open', 'op': 'session.open', 'vault': str(vault),
                         'capabilities': ['vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep']})
        assert json.loads(output.getvalue())['ok']
        assert started.wait(1)
        release.set()
        assert finished.wait(3)
    finally:
        release.set()
        server.shutdown()


def test_a_passage_found_only_by_meaning_is_read_fresh_and_a_changed_one_is_dropped(vault, monkeypatch):
    monkeypatch.setattr(semantic, 'embedder', lambda: Words())
    index = semantic.index_for(str(vault)); index.update(host_for(vault), Words(), threading.Event())
    s = Session('s', str(vault), RuntimeConfig.from_dict({'verifier': 'rules'}), host_for(vault), lambda e: None,
                capabilities=('vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep'))
    s.meaning = index; s.prepare('t')
    hits = s.retrieve('speech prostitution congress', 2)
    assert hits and hits[0]['path'] == 'speech.md' and 'prostitution' in hits[0]['text'] and hits[0]['start_line'] == 1
    (vault / 'speech.md').write_text('Rewritten entirely.\n')                    # the index has not caught up yet
    assert all(h['path'] != 'speech.md' for h in s.retrieve('speech prostitution congress', 2))
    s.close()
