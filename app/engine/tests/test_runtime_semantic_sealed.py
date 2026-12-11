"""The search index of a sealed vault is sealed on disk under the vault's index key (plan 06 §5.4): no note path,
no passage offsets, no vectors in the clear; a plain index left by an earlier build is read once and replaced;
a wrong key is never read as an empty index to be overwritten silently; the key is validated."""
import base64

import numpy as np
import pytest

from integra_runtime import semantic

pytest.importorskip('nacl')

KEY = bytes(range(32))


def filled(folder, key):
    index = semantic.Index('/vault', root=folder, key=key)
    index.rows = [['Secret plan.md', 0, 10, 0, 'abc'], ['Other.md', 3, 9, 3, 'def']]
    index.notes = {'Secret plan.md': 1.0, 'Other.md': 2.0}
    index.vectors = np.eye(2, 384, dtype=np.float32)
    return index


def test_sealed_index_round_trips_and_shows_nothing(tmp_path):
    filled(tmp_path, KEY).save()
    folder = next(tmp_path.iterdir())
    assert [p.name for p in folder.iterdir()] == [semantic.SEALED_NAME]
    assert b'Secret' not in (folder / semantic.SEALED_NAME).read_bytes()
    back = semantic.Index('/vault', root=tmp_path, key=KEY)
    assert back.ready() and back.rows[0][0] == 'Secret plan.md' and back.vectors.shape == (2, 384)


def test_wrong_key_or_no_key_does_not_read_it(tmp_path):
    filled(tmp_path, KEY).save()
    assert not semantic.Index('/vault', root=tmp_path, key=bytes(32)).ready()
    assert not semantic.Index('/vault', root=tmp_path).ready()


def test_plain_index_is_read_once_then_sealed(tmp_path):
    filled(tmp_path, None).save()
    folder = next(tmp_path.iterdir())
    assert (folder / 'rows.json').exists()
    adopted = semantic.Index('/vault', root=tmp_path, key=KEY)
    assert adopted.ready()
    adopted.save()
    assert sorted(p.name for p in folder.iterdir()) == [semantic.SEALED_NAME]


def test_index_key_is_checked():
    assert semantic.index_key(None) is None
    assert semantic.index_key(base64.b64encode(KEY).decode()) == KEY
    for bad in ('', 'not base64!', base64.b64encode(b'short').decode(), 5):
        with pytest.raises(ValueError):
            semantic.index_key(bad)
