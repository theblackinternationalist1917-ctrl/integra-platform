"""A small local entailment model: does this excerpt support this claim?

The local verifier's one model. `cross-encoder/nli-deberta-v3-xsmall` (Apache-2.0, trained on
MultiNLI and SNLI) run in plain numpy — no ONNX Runtime, no PyTorch — so it builds into the
universal engine like everything else and costs nothing until the local verifier is chosen.

Measured on held-out pairs before it was wired in (see docs/RUNTIME_V2.md, "Local verifier"):
~10 ms per claim, ~150 MB resident, 92% on note-style claims, 77% on SNLI + VitaminC.

The released engine carries the model (`models/` beside its executable; ops/package_runtime.py
puts it there), so nothing is downloaded. A development engine has no bundled copy: `prepare()`
downloads the upstream weights once (checksums pinned below), quantises the matrices to int8
with one scale per row, and keeps only that ~72 MB file in the shared Integra data folder.
Caches always live in the data folder: a bundled copy is inside a signed app and read-only.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import struct
import sys
import urllib.request
from pathlib import Path
from typing import TYPE_CHECKING

from decision_plane.http_security import tls_context

if TYPE_CHECKING:                                      # numpy loads only when the model runs
    import numpy as np

REPO = 'cross-encoder/nli-deberta-v3-xsmall'
#: sha256 of the upstream files; a download that does not match is discarded.
REVISION = 'a150876415327c80daeff35ca6f68f5ed8cf5c24'
FILES = {
    'model.safetensors': '4e4fc4977f8d29d2a164255c8f69b9d6c158deeb309bb5e70445b94666ccd9e9',
    'spm.model': 'c679fbf93643d19aab7ee10c0b99e460bdbc02fedf34b92b05af343b4af586fd',
}
CLS, SEP = 1, 2
ENTAILMENT = 1                      # config.json id2label: contradiction, entailment, neutral
MAX_TOKENS = 512
LAYERS, HEADS, WIDTH, BUCKETS, MAX_POSITION = 12, 6, 384, 256, 512
EPS = 1e-7


def bundled_models() -> Path | None:
    """The models shipped with the engine: `models/` beside the frozen executable, or
    `INTEGRA_MODELS_DIR`. None for an engine run from source."""
    if os.environ.get('INTEGRA_MODELS_DIR'):
        return Path(os.environ['INTEGRA_MODELS_DIR'])
    return Path(sys.executable).resolve().parent / 'models' if getattr(sys, 'frozen', False) else None


def data_dir() -> Path:
    """Where the model is downloaded to and its caches kept: always writable."""
    from .platform_paths import data_root
    base = os.environ.get('INTEGRA_VERIFIER_DIR') or data_root() / 'verifier'
    return Path(base) / 'nli'


def model_dir() -> Path:
    """The bundled copy when the engine carries one, else the downloaded copy."""
    bundled = bundled_models()
    if bundled and (bundled / 'nli' / 'weights.npz').exists():
        return bundled / 'nli'
    return data_dir()


# --- weights ---------------------------------------------------------------------------------

def read_safetensors(path):
    """name -> float32 array, from the file format's own header; no library needed."""
    import numpy as np
    with open(path, 'rb') as f:
        size = struct.unpack('<Q', f.read(8))[0]
        header = json.loads(f.read(size))
        base = 8 + size
    # The source must be deletable after preparation, including on Windows.
    # Bytes-backed arrays retain their data without retaining an open mapped file.
    data = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    kinds = {'F32': np.float32, 'I64': np.int64, 'F16': np.float16}
    out = {}
    for name, spec in header.items():
        if name == '__metadata__':
            continue
        start, end = spec['data_offsets']
        out[name] = np.frombuffer(data[base + start:base + end], dtype=kinds[spec['dtype']]).reshape(spec['shape'])
    return out


def quantise(weights):
    """Matrices to int8 with one float32 scale per row; vectors kept as float32."""
    import numpy as np
    packed = {}
    for name, value in weights.items():
        if name.endswith('position_ids'):
            continue
        value = np.asarray(value, dtype=np.float32)
        if value.ndim == 2 and value.shape[0] > 3:
            scale = np.maximum(np.abs(value).max(axis=1, keepdims=True), 1e-12) / 127.0
            packed[name + '::q'] = np.round(value / scale).astype(np.int8)
            packed[name + '::s'] = scale.astype(np.float32)
        else:
            packed[name] = value
    return packed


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


def prepare(progress=lambda text: None) -> Path:
    """Download, verify and quantise the model once. Returns the folder it lives in."""
    import numpy as np
    if ready():
        return model_dir()
    folder = data_dir()
    folder.mkdir(parents=True, exist_ok=True)
    progress('Downloading the local verifier model')
    raw = folder / 'upstream.safetensors'
    _fetch('model.safetensors', raw, FILES['model.safetensors'])
    _fetch('spm.model', folder / 'spm.model', FILES['spm.model'])
    progress('Preparing the local verifier model')
    np.savez(folder / 'weights.partial.npz', **quantise(read_safetensors(raw)))
    (folder / 'weights.partial.npz').replace(folder / 'weights.npz')
    raw.unlink()
    return folder


def ready() -> bool:
    """Downloaded, and runnable here (numpy and sentencepiece importable)."""
    folder = model_dir()
    if not ((folder / 'weights.npz').exists() and (folder / 'spm.model').exists()):
        return False
    try:
        import numpy, sentencepiece  # noqa: F401
    except ImportError:
        return False
    return True


# --- the model --------------------------------------------------------------------------------

def _erf(x):
    # Abramowitz & Stegun 7.1.26: |error| < 1.5e-7, well inside float32 noise.
    import numpy as np
    sign = np.sign(x); x = np.abs(x)
    t = 1.0 / (1.0 + 0.3275911 * x)
    y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * np.exp(-x * x)
    return sign * y


def _gelu(x):
    return 0.5 * x * (1.0 + _erf(x / math.sqrt(2.0)))


def _layer_norm(x, w, b):
    import numpy as np
    mean = x.mean(-1, keepdims=True)
    var = ((x - mean) ** 2).mean(-1, keepdims=True)
    return (x - mean) / np.sqrt(var + EPS) * w + b


def _buckets(length):
    """DeBERTa-v2's log-bucketed relative positions, query minus key."""
    import numpy as np
    rel = np.arange(length)[:, None] - np.arange(length)[None, :]
    mid = BUCKETS // 2
    sign = np.sign(rel)
    abs_pos = np.where((rel < mid) & (rel > -mid), mid - 1, np.abs(rel))
    log_pos = np.ceil(np.log(abs_pos / mid) / math.log((MAX_POSITION - 1) / mid) * (mid - 1)) + mid
    return np.where(abs_pos <= mid, rel, log_pos * sign).astype(np.int64)


class Entailment:
    """`p_supported(excerpt, claim)` -> P(entailment), from the model's own softmax."""

    def __init__(self, folder: Path | None = None):
        import numpy as np
        import sentencepiece
        folder = Path(folder or model_dir())
        # SentencePiece, DeBERTa-v3's own tokenizer: ~10 MB resident, where the equivalent
        # tokenizer.json in the `tokenizers` library holds 150 MB for the same 128k vocabulary.
        self.sp = sentencepiece.SentencePieceProcessor(model_file=str(folder / 'spm.model'))
        packed = np.load(folder / 'weights.npz')
        self.w, self.q = {}, {}          # float32 vectors; int8 matrices with their row scales
        self.embed_q = self.embed_s = None
        for key in packed.files:
            name, _, part = key.partition('::')
            if name == 'deberta.embeddings.word_embeddings.weight':
                # 128k x 384: kept as int8 and dequantised per token, not all at once.
                if part == 'q': self.embed_q = packed[key]
                elif part == 's': self.embed_s = packed[key]
                else: self.embed_q, self.embed_s = packed[key], np.ones((len(packed[key]), 1), np.float32)   # unquantised copy
            elif part == 'q':
                # Kept int8 and widened one layer at a time in _linear: ~65 MB less resident.
                self.q[name] = (packed[key], packed[name + '::s'])
            elif not part:
                self.w[name] = packed[key]
        rel = self._matrix('deberta.encoder.rel_embeddings.weight')
        rel = _layer_norm(rel, self.w['deberta.encoder.LayerNorm.weight'], self.w['deberta.encoder.LayerNorm.bias'])[:2 * BUCKETS]
        # The relative-position projections never change: computed once here, not per claim.
        self.pos = []
        for i in range(LAYERS):
            p = f'deberta.encoder.layer.{i}.attention.self.'
            split = lambda t: t.reshape(-1, HEADS, WIDTH // HEADS).transpose(1, 0, 2)
            self.pos.append((split(self._linear(rel, p + 'query_proj')), split(self._linear(rel, p + 'key_proj'))))

    def _matrix(self, name):
        import numpy as np
        if name in self.w:
            return self.w[name]
        q, scale = self.q[name]
        return q.astype(np.float32) * scale

    def _linear(self, x, name):
        return x @ self._matrix(name + '.weight').T + self.w[name + '.bias']

    def _pieces(self, text: str) -> list[int]:
        # A character outside the vocabulary: SentencePiece spells it as UTF-8 byte pieces, the
        # tokenizer the model was trained with wrote one [UNK]. Each run of bytes becomes one.
        out = []
        for i in self.sp.encode(text):
            if self.sp.is_byte(i):
                if not out or out[-1] != self.sp.unk_id():
                    out.append(self.sp.unk_id())
            else:
                out.append(i)
        return out

    def encode(self, excerpt: str, claim: str) -> list[int]:
        """[CLS] excerpt [SEP] claim [SEP], the longer side trimmed first — as the model was trained."""
        a, b = self._pieces(excerpt), self._pieces(claim)
        while len(a) + len(b) > MAX_TOKENS - 3:
            if len(a) >= len(b): a.pop()
            else: b.pop()
        return [CLS, *a, SEP, *b, SEP]

    def encode_one(self, text: str, limit: int = MAX_TOKENS) -> list[int]:
        """[CLS] text [SEP]: one text on its own, for the classification heads."""
        return [CLS, *self._pieces(text)[:limit - 2], SEP]

    def pooled(self, ids) -> 'np.ndarray':
        """The model's 384-number summary of a token sequence: what every head reads."""
        return _gelu(self._linear(self._hidden(ids)[0], 'pooler.dense'))

    def logits(self, excerpt: str, claim: str):
        return self._linear(self.pooled(self.encode(excerpt, claim)), 'classifier')

    def _hidden(self, ids):
        import numpy as np
        ids = np.asarray(ids)
        n, d = len(ids), WIDTH // HEADS
        x = self.embed_q[ids].astype(np.float32) * self.embed_s[ids]
        x = _layer_norm(x, self.w['deberta.embeddings.LayerNorm.weight'], self.w['deberta.embeddings.LayerNorm.bias'])
        buckets = _buckets(n)
        c2p_index = np.clip(buckets + BUCKETS, 0, 2 * BUCKETS - 1)
        p2c_index = np.clip(-buckets + BUCKETS, 0, 2 * BUCKETS - 1)
        scale = math.sqrt(d * 3)
        rows = np.arange(n)[:, None]
        for i in range(LAYERS):
            p = f'deberta.encoder.layer.{i}.'
            heads = lambda t: t.reshape(-1, HEADS, d).transpose(1, 0, 2)          # [H, n|512, d]
            q = heads(self._linear(x, p + 'attention.self.query_proj'))
            k = heads(self._linear(x, p + 'attention.self.key_proj'))
            v = heads(self._linear(x, p + 'attention.self.value_proj'))
            pos_q, pos_k = self.pos[i]                                              # share_att_key
            scores = q @ k.transpose(0, 2, 1) / scale
            c2p = q @ pos_k.transpose(0, 2, 1)                                      # [H, n, 512]
            scores += c2p[:, rows, c2p_index] / scale
            p2c = k @ pos_q.transpose(0, 2, 1)                                      # [H, n, 512]
            scores += p2c[:, rows, p2c_index].transpose(0, 2, 1) / scale
            scores -= scores.max(-1, keepdims=True)
            probs = np.exp(scores); probs /= probs.sum(-1, keepdims=True)
            context = (probs @ v).transpose(1, 0, 2).reshape(n, WIDTH)
            x = _layer_norm(self._linear(context, p + 'attention.output.dense') + x,
                            self.w[p + 'attention.output.LayerNorm.weight'], self.w[p + 'attention.output.LayerNorm.bias'])
            hidden = _gelu(self._linear(x, p + 'intermediate.dense'))
            x = _layer_norm(self._linear(hidden, p + 'output.dense') + x,
                            self.w[p + 'output.LayerNorm.weight'], self.w[p + 'output.LayerNorm.bias'])
        return x

    def p_supported(self, excerpt: str, claim: str) -> float:
        import numpy as np
        z = self.logits(excerpt, claim)
        e = np.exp(z - z.max())
        return float(e[ENTAILMENT] / e.sum())
