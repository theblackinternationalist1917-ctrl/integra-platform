"""The search-by-meaning index: every passage of a vault as a vector, kept on disk per vault.

Built in the background the first time a vault is opened with the search model downloaded (~10
minutes for 1,200 notes on an 8 GB Mac), then brought up to date on later opens by re-embedding
only the notes whose modification time changed. Passages are the ones the app's keyword search
uses (passages.py), so a passage found both ways is one passage, and the two rankings fuse.

Reads go through the host like every other vault read; nothing here opens the vault itself.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import threading
import time
from pathlib import Path

from .passages import passages

#: Searches return this many passages to fuse with the keyword ranking.
FUSE_DEPTH = 32


#: A sealed index file: this magic, a version byte, then a PyNaCl SecretBox (24-byte nonce first) of
#: `<4-byte rows length><rows json><vectors .npy>`. The key is the vault's index key, given by the app
#: for the session and never written here (plan 06 §5.4).
SEALED = b'INTEGRA-INDEX\0\x01'
SEALED_NAME = 'index.sealed'


def _box(key: bytes):
    try:
        from nacl.secret import SecretBox
    except ImportError as exc:
        raise OSError('Sealing the search index needs PyNaCl') from exc
    return SecretBox(key)


def index_key(value) -> bytes | None:
    """The session's index key as the app sends it (base64, 32 bytes), or None when it sends none."""
    import base64
    import binascii
    if value is None:
        return None
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, TypeError, ValueError):
        raw = b''
    if len(raw) != 32:
        raise ValueError('index_key must be 32 bytes, base64')
    return raw


def _key(vault: str) -> str:
    return hashlib.sha256(str(Path(vault).resolve()).encode()).hexdigest()[:16]


def _utf16(text: str, i: int) -> int:
    """A character offset as the app counts it (UTF-16 units): the key both rankings share."""
    return len(text[:i].encode('utf-16-le')) // 2


def fingerprint(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:12]


class Index:
    """rows[i] = [path, start, end, app_start, fingerprint]; vectors[i] = its unit vector."""

    def __init__(self, vault: str, root: Path | None = None, key: bytes | None = None):
        import numpy as np
        from .embed import data_dir
        self.folder = Path(root or data_dir() / 'index') / _key(vault)
        self.lock = threading.Lock()
        self.key = key
        self.rows, self.notes = [], {}
        self.vectors = np.zeros((0, 384), dtype=np.float32)
        self._new = []          # vectors added since the last merge: appended, not copied each time
        self.state = {'status': 'empty', 'done': 0, 'total': 0}
        try:
            saved, vectors = self._read()
            if len(saved['rows']) == len(vectors):
                self.rows, self.notes, self.vectors = saved['rows'], saved['notes'], vectors
                self.state = {'status': 'ready', 'done': len(self.notes), 'total': len(self.notes)}
        except (OSError, ValueError, KeyError):
            pass

    def _read(self):
        """(rows and notes, vectors). With a key: the sealed file, else a plain one left by an earlier build
        (read once, and sealed at the next save). Without a key the plain files, as before."""
        import numpy as np
        sealed = self.folder / SEALED_NAME
        if self.key and sealed.exists():
            raw = sealed.read_bytes()
            if not raw.startswith(SEALED):
                raise ValueError('not an index')
            try:
                plain = _box(self.key).decrypt(raw[len(SEALED):])
            except OSError:
                raise
            except Exception as exc:                       # wrong key or damaged: rebuilt, never read as empty
                raise ValueError('index cannot be opened') from exc
            size = int.from_bytes(plain[:4], 'big')
            return json.loads(plain[4:4 + size]), np.load(io.BytesIO(plain[4 + size:])).astype(np.float32)
        return json.loads((self.folder / 'rows.json').read_text()), np.load(self.folder / 'vectors.npy').astype(np.float32)

    def ready(self) -> bool:
        return bool(self.rows)

    def _merged(self):
        import numpy as np
        if self._new:                                       # called with the lock held
            self.vectors = np.vstack([self.vectors, *self._new]); self._new = []
        return self.vectors

    def save(self):
        import numpy as np
        self.folder.mkdir(parents=True, exist_ok=True)
        with self.lock:
            rows, notes, vectors = list(self.rows), dict(self.notes), self._merged().astype(np.float16)
        if self.key:
            head = json.dumps({'rows': rows, 'notes': notes}).encode()
            body = io.BytesIO(); np.save(body, vectors)
            partial = self.folder / (SEALED_NAME + '.partial')
            partial.write_bytes(SEALED + _box(self.key).encrypt(len(head).to_bytes(4, 'big') + head + body.getvalue()))
            os.replace(partial, self.folder / SEALED_NAME)
            for name in ('rows.json', 'vectors.npy'):      # the plain copy of an earlier build goes once the sealed one is down
                (self.folder / name).unlink(missing_ok=True)
            return
        np.save(self.folder / 'vectors.partial.npy', vectors)
        (self.folder / 'rows.partial.json').write_text(json.dumps({'rows': rows, 'notes': notes}))
        os.replace(self.folder / 'vectors.partial.npy', self.folder / 'vectors.npy')
        os.replace(self.folder / 'rows.partial.json', self.folder / 'rows.json')

    def update(self, host, embedder, stop: threading.Event, progress=lambda state: None):
        """Bring the index up to date with the vault: embed new and changed notes, drop removed ones."""
        import numpy as np
        listed = {n['path']: n['mtime'] for n in host('vault.list', {'stat': True})['notes']}
        stale = {p for p, m in self.notes.items() if listed.get(p) != m}
        todo = [p for p, m in listed.items() if self.notes.get(p) != m]
        if not stale and not todo:
            # Reopening an unchanged vault should not copy and rewrite all its vectors.
            self.state = {'status': 'paused' if stop.is_set() else 'ready', 'done': 0, 'total': 0}
            progress(self.state)
            return
        with self.lock:
            keep = [i for i, r in enumerate(self.rows) if r[0] not in stale]
            self.rows = [self.rows[i] for i in keep]; self.vectors = self._merged()[keep]
            for p in stale: self.notes.pop(p, None)
        self.state = {'status': 'building' if todo else 'ready', 'done': 0, 'total': len(todo)}
        progress(self.state)
        last_save = time.monotonic()
        for n, path in enumerate(todo, 1):
            if stop.is_set():
                break
            try:
                content = host('vault.read', {'path': path})['content']
            except Exception:
                continue                                       # removed or unreadable since the listing
            spans = passages(content)
            title = Path(path).stem
            texts = [f'{title}\n{content[s:e]}' for s, e in spans]
            vectors = embedder.embed(texts) if texts else np.zeros((0, 384), dtype=np.float32)
            with self.lock:
                self.rows.extend([path, s, e, _utf16(content, s), fingerprint(content[s:e])] for s, e in spans)
                if len(vectors): self._new.append(vectors)
                self.notes[path] = listed[path]
            self.state = {'status': 'building', 'done': n, 'total': len(todo)}
            if time.monotonic() - last_save > 30:
                self.save(); last_save = time.monotonic(); progress(self.state)
        self.save()
        self.state = {'status': 'ready' if not stop.is_set() else 'paused', 'done': self.state['done'], 'total': len(todo)}
        progress(self.state)

    def query(self, question: str, embedder, k: int = FUSE_DEPTH):
        """The k passages closest in meaning: [(path, start, end, app_start, fingerprint, score)]."""
        import numpy as np
        with self.lock:
            if not self.rows:
                return []
        # Model inference needs no index lock. Updates and saves can proceed while it runs.
        query = embedder.embed_query(question)
        with self.lock:
            scores = self._merged() @ query
            top = np.argsort(-scores)[:k]
            return [(*self.rows[i], float(scores[i])) for i in top]


def fuse(keyword_ids, meaning_ids, limit, k=60):
    """Reciprocal-rank fusion of two rankings of passage ids, best first."""
    score = {}
    for ranking in (keyword_ids, meaning_ids):
        for rank, ident in enumerate(ranking):
            score[ident] = score.get(ident, 0.0) + 1.0 / (k + rank + 1)
    return sorted(score, key=lambda i: -score[i])[:limit]


_INDEXES: dict[str, Index] = {}
_REGISTRY = threading.Lock()
_EMBEDDER = None


def embedder():
    """The search model, loaded once per engine process."""
    global _EMBEDDER
    with _REGISTRY:
        if _EMBEDDER is None:
            from .embed import Embedder
            _EMBEDDER = Embedder()
        return _EMBEDDER


def index_for(vault: str, key: bytes | None = None) -> Index:
    """One index per vault in this engine process, shared by its sessions. `key` seals it on disk."""
    with _REGISTRY:
        name = _key(vault)
        if name not in _INDEXES:
            _INDEXES[name] = Index(vault, key=key)
        elif key and not _INDEXES[name].key:
            _INDEXES[name].key = key                       # a plain index adopted by a sealed session: sealed at its next save
        return _INDEXES[name]
