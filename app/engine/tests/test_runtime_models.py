"""Where the engine finds its two models, and where it writes: a bundled copy is read-only."""
from pathlib import Path

import pytest

from integra_runtime import embed, nli, semantic


@pytest.fixture
def folders(tmp_path, monkeypatch):
    bundled, verifier, search = tmp_path / 'models', tmp_path / 'verifier', tmp_path / 'search'
    monkeypatch.setenv('INTEGRA_VERIFIER_DIR', str(verifier))
    monkeypatch.setenv('INTEGRA_SEARCH_DIR', str(search))
    monkeypatch.delenv('INTEGRA_MODELS_DIR', raising=False)
    return bundled, verifier, search


def ship(bundled):
    for folder, files in (('nli', ('weights.npz', 'spm.model')), ('arctic-xs', ('weights.npz', 'vocab.txt'))):
        (bundled / folder).mkdir(parents=True)
        for name in files: (bundled / folder / name).write_bytes(b'x')


def test_an_engine_run_from_source_uses_the_downloaded_copies(folders):
    _, verifier, search = folders
    assert nli.bundled_models() is None
    assert nli.model_dir() == nli.data_dir() == verifier / 'nli'
    assert embed.model_dir() == search / 'arctic-xs' and embed.data_dir() == search


def test_a_bundled_copy_is_preferred_and_nothing_is_written_beside_it(folders, monkeypatch):
    bundled, verifier, search = folders
    ship(bundled); monkeypatch.setenv('INTEGRA_MODELS_DIR', str(bundled))
    assert nli.model_dir() == bundled / 'nli' and embed.model_dir() == bundled / 'arctic-xs'
    assert nli.ready() and embed.ready()
    # Downloads, the verifier's cache and the indexes all belong to the writable data folders.
    assert nli.data_dir() == verifier / 'nli' and embed.data_dir() == search
    assert nli.prepare() == bundled / 'nli' and embed.prepare() == bundled / 'arctic-xs'
    assert semantic.Index('/some/vault').folder.parent == search / 'index'
    assert sorted(p.name for p in bundled.rglob('*')) == ['arctic-xs', 'nli', 'spm.model', 'vocab.txt', 'weights.npz', 'weights.npz']


def test_an_incomplete_bundle_falls_back_to_the_download(folders, monkeypatch):
    bundled, verifier, _ = folders
    (bundled / 'nli').mkdir(parents=True); monkeypatch.setenv('INTEGRA_MODELS_DIR', str(bundled))
    assert nli.model_dir() == verifier / 'nli' and not nli.ready()


def test_a_frozen_engine_looks_beside_its_executable(folders, monkeypatch):
    monkeypatch.setattr('sys.frozen', True, raising=False)
    monkeypatch.setattr('sys.executable', '/Applications/Integra.app/Contents/Resources/engine/integra-engine')
    assert nli.bundled_models() == Path('/Applications/Integra.app/Contents/Resources/engine/models')
