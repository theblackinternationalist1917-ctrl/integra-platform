"""Search by meaning: a small sentence-embedding model, in plain numpy.

`Snowflake/snowflake-arctic-embed-xs` (Apache-2.0; a 6-layer, 384-wide BERT) turns a passage or
a question into 384 numbers, so a question finds the passage that answers it even in other words.
Chosen on a retrieval test over a real 1,169-note archive (docs/RUNTIME_V2.md, "Search"): fused
with keyword search it showed the answering passage for 85.7% of 175 questions, against 74.9%
for keywords alone; bge-small matched it but took 2.6 times as long to index the vault.

Like the verifier's model, the released engine carries it (see `nli.bundled_models`). From
source, `prepare()` downloads the pinned upstream weights once, checks them, and keeps the
matrices as int8 with a scale per row (~23 MB). It needs nothing beyond numpy — the WordPiece
tokenizer is here too. The per-vault indexes live in the data folder, never beside a bundled copy.
"""
from __future__ import annotations

import hashlib
import math
import os
import unicodedata
import urllib.request
from pathlib import Path

from decision_plane.http_security import tls_context

REPO = 'Snowflake/snowflake-arctic-embed-xs'
REVISION = 'd8c86521100d3556476a063fc2342036d45c106f'
#: sha256 of the upstream files; a download that does not match is discarded.
FILES = {
    'model.safetensors': 'ee789e0b1d6ecbbd5ce37b474af556cc1a1319cee4417d9e3b11f82e90300706',
    'vocab.txt': '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3',
}
#: The model card's instruction for queries; passages are embedded as they are.
QUERY_PREFIX = 'Represent this sentence for searching relevant passages: '
LAYERS, HEADS, WIDTH = 6, 12, 384
MAX_TOKENS = 256            # passages are ~1,000 characters; 256 tokens hold them
EPS = 1e-12


def data_dir() -> Path:
    """The writable search folder: the downloaded model (`arctic-xs/`) and the indexes (`index/`)."""
    from .platform_paths import data_root
    return Path(os.environ.get('INTEGRA_SEARCH_DIR') or data_root() / 'search')


def model_dir() -> Path:
    """The bundled copy when the engine carries one, else the downloaded copy."""
    from .nli import bundled_models
    bundled = bundled_models()
    if bundled and (bundled / 'arctic-xs' / 'weights.npz').exists():
        return bundled / 'arctic-xs'
    return data_dir() / 'arctic-xs'


def _fetch(name, dest, digest):
    url = f'https://huggingface.co/{REPO}/resolve/{REVISION}/{name}'
    tmp = dest.with_suffix(dest.suffix + '.part')
    h = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=60, context=tls_context()) as response, open(tmp, 'wb') as f:
        for chunk in iter(lambda: response.read(1 << 20), b''):
            h.update(chunk); f.write(chunk)
    if digest and h.hexdigest() != digest:
        tmp.unlink()
        raise RuntimeError(f'{name} did not match its pinned checksum; nothing was kept')
    tmp.replace(dest)
    return h.hexdigest()


def prepare(progress=lambda text: None) -> Path:
    """Download, verify and quantise the model once. Returns the folder it lives in."""
    import numpy as np
    from .nli import quantise, read_safetensors
    if ready():
        return model_dir()
    folder = data_dir() / 'arctic-xs'
    folder.mkdir(parents=True, exist_ok=True)
    progress('Downloading the search model')
    raw = folder / 'upstream.safetensors'
    _fetch('model.safetensors', raw, FILES['model.safetensors'])
    _fetch('vocab.txt', folder / 'vocab.txt', FILES['vocab.txt'])
    progress('Preparing the search model')
    weights = {k.removeprefix('bert.'): v for k, v in read_safetensors(raw).items()}
    np.savez(folder / 'weights.partial.npz', **quantise(weights))
    (folder / 'weights.partial.npz').replace(folder / 'weights.npz')
    # The arrays are views into a memory map of `raw`; Windows refuses to delete a mapped file.
    del weights
    import gc; gc.collect()
    raw.unlink()
    return folder


def ready() -> bool:
    folder = model_dir()
    if not ((folder / 'weights.npz').exists() and (folder / 'vocab.txt').exists()):
        return False
    try:
        import numpy  # noqa: F401
    except ImportError:
        return False
    return True


# --- WordPiece, as BERT's uncased tokenizer does it ----------------------------------------------

def _is_punctuation(ch):
    cp = ord(ch)
    if 33 <= cp <= 47 or 58 <= cp <= 64 or 91 <= cp <= 96 or 123 <= cp <= 126:
        return True
    return unicodedata.category(ch).startswith('P')


def _is_cjk(cp):
    return (0x4E00 <= cp <= 0x9FFF or 0x3400 <= cp <= 0x4DBF or 0x20000 <= cp <= 0x2A6DF or 0x2A700 <= cp <= 0x2B73F
            or 0x2B740 <= cp <= 0x2B81F or 0x2B820 <= cp <= 0x2CEAF or 0xF900 <= cp <= 0xFAFF or 0x2F800 <= cp <= 0x2FA1F)


class WordPiece:
    def __init__(self, vocab_file):
        self.vocab = {}
        with open(vocab_file, encoding='utf-8') as f:
            for i, line in enumerate(f):
                self.vocab[line.rstrip('\n')] = i
        self.unk, self.cls, self.sep, self.pad = (self.vocab[t] for t in ('[UNK]', '[CLS]', '[SEP]', '[PAD]'))

    def _basic(self, text):
        out = []
        for ch in text:
            cp = ord(ch)
            if cp == 0 or cp == 0xFFFD:
                continue
            cat = unicodedata.category(ch)
            if ch in ' \t\n\r' or cat == 'Zs':
                out.append(' ')
            elif cat.startswith('C'):
                continue
            elif _is_cjk(cp):
                out.append(f' {ch} ')
            else:
                out.append(ch)
        words = []
        for token in ''.join(out).split():
            token = ''.join(c for c in unicodedata.normalize('NFD', token.lower()) if unicodedata.category(c) != 'Mn')
            piece = ''
            for ch in token:
                if _is_punctuation(ch):
                    if piece: words.append(piece); piece = ''
                    words.append(ch)
                else:
                    piece += ch
            if piece: words.append(piece)
        return words

    def ids(self, text, limit=MAX_TOKENS):
        """[CLS] pieces [SEP], at most `limit` in all."""
        out = []
        for word in self._basic(text):
            if len(word) > 100:
                out.append(self.unk); continue
            start, pieces = 0, []
            while start < len(word):
                end, found = len(word), None
                while start < end:
                    sub = word[start:end] if start == 0 else '##' + word[start:end]
                    if sub in self.vocab:
                        found = self.vocab[sub]; break
                    end -= 1
                if found is None:
                    pieces = [self.unk]; break
                pieces.append(found); start = end
            out.extend(pieces)
            if len(out) >= limit - 2:
                break
        return [self.cls, *out[:limit - 2], self.sep]


# --- the model ----------------------------------------------------------------------------------

class Embedder:
    """`embed(texts)` -> unit vectors (n x 384); `embed_query(question)` for a search."""

    def __init__(self, folder: Path | None = None):
        import numpy as np
        folder = Path(folder or model_dir())
        self.tokens = WordPiece(folder / 'vocab.txt')
        packed = np.load(folder / 'weights.npz')
        self.w = {}
        for key in packed.files:
            name, _, part = key.partition('::')
            if part == 's':
                continue
            if part == 'q':
                if name == 'embeddings.word_embeddings.weight':
                    self.word_q, self.word_s = packed[key], packed[name + '::s']      # widened per token
                else:
                    self.w[name] = packed[key].astype(np.float32) * packed[name + '::s']
            else:
                self.w[name] = packed[key]
        # Weights stored the way they are used: x @ W.
        self.m = {name: w.T.copy() for name, w in self.w.items() if name.endswith('.weight') and w.ndim == 2
                  and 'embeddings' not in name}

    def _norm(self, x, name):
        import numpy as np
        mean = x.mean(-1, keepdims=True)
        var = ((x - mean) ** 2).mean(-1, keepdims=True)
        return (x - mean) / np.sqrt(var + EPS) * self.w[name + '.weight'] + self.w[name + '.bias']

    def _dense(self, x, name):
        return x @ self.m[name + '.weight'] + self.w[name + '.bias']

    def embed(self, texts, batch=2):
        # Two at a time: a batch of 16 long passages peaked at 678 MB and ran no faster (42.8 vs
        # 46.7 texts/s); two peak at 205 MB. The model's temporaries, not its weights, set the size.
        import numpy as np
        out = np.zeros((len(texts), WIDTH), dtype=np.float32)
        encoded = [self.tokens.ids(t) for t in texts]
        order = sorted(range(len(texts)), key=lambda i: len(encoded[i]))          # similar lengths pad least
        d = WIDTH // HEADS
        for b in range(0, len(order), batch):
            idx = order[b:b + batch]
            n = max(len(encoded[i]) for i in idx)
            ids = np.full((len(idx), n), self.tokens.pad, dtype=np.int64); mask = np.zeros((len(idx), n), dtype=np.float32)
            for row, i in enumerate(idx):
                ids[row, :len(encoded[i])] = encoded[i]; mask[row, :len(encoded[i])] = 1
            x = (self.word_q[ids].astype(np.float32) * self.word_s[ids] + self.w['embeddings.position_embeddings.weight'][:n]
                 + self.w['embeddings.token_type_embeddings.weight'][0])
            x = self._norm(x, 'embeddings.LayerNorm')
            bias = (1.0 - mask)[:, None, None, :] * -1e9
            for layer in range(LAYERS):
                p = f'encoder.layer.{layer}.'
                split = lambda t: t.reshape(len(idx), n, HEADS, d).transpose(0, 2, 1, 3)
                q = split(self._dense(x, p + 'attention.self.query'))
                k = split(self._dense(x, p + 'attention.self.key'))
                v = split(self._dense(x, p + 'attention.self.value'))
                scores = q @ k.transpose(0, 1, 3, 2) / math.sqrt(d) + bias
                scores -= scores.max(-1, keepdims=True)
                probs = np.exp(scores); probs /= probs.sum(-1, keepdims=True)
                context = (probs @ v).transpose(0, 2, 1, 3).reshape(len(idx), n, WIDTH)
                x = self._norm(self._dense(context, p + 'attention.output.dense') + x, p + 'attention.output.LayerNorm')
                from .nli import _gelu
                hidden = _gelu(self._dense(x, p + 'intermediate.dense'))
                x = self._norm(self._dense(hidden, p + 'output.dense') + x, p + 'output.LayerNorm')
            cls = x[:, 0]
            out[idx] = cls / np.linalg.norm(cls, axis=1, keepdims=True)
        return out

    def embed_query(self, question):
        return self.embed([QUERY_PREFIX + question])[0]
