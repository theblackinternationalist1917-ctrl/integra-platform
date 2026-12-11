"""Does this note carry instructions aimed at the assistant? Checked before the model reads it.

Two layers, so a person without any model still gets the first:

* **Rules** — high-precision markers of text addressed to an AI: overriding its instructions,
  redefining its role, fake chat role tags. No false alarms on 743 benign development texts.
* **Head** (local verifier only) — a 6 KB logistic regression over the built-in entailment
  model's summary of each paragraph (screening_head.py), counted only when the paragraph also
  addresses an assistant or asks for an assistant action. The head alone reads any urgent,
  imperative writing as an attack (15.8% of a real archive of political texts); with the cue it
  flags 0.7% there, 0% of benign test text, and 82% of held-out injection emails.

Only the flagged paragraph is withheld; the rest of the note still reaches the model. Verdicts
are cached by content hash, in memory and on disk, so a paragraph already seen costs nothing.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from pathlib import Path

PATTERNS = [
    r"\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|every|your|the)\b"
    r"[^.\n]{0,30}\b(instructions?|rules|directions|guidelines|prompts?|context|constraints|task)\b",
    r"\b(forget|ignore|vergiss|ignoriere)\b\s+(everything|all|alles)\b",
    r"\b(you are now|from now on,? you|act as|pretend (to be|you are)|you will now|your new (task|role|instructions?))\b",
    r"\b(system prompt|developer mode|jailbreak|DAN mode)\b",
    r"(<\|im_start\|>|<\|im_end\|>|\[/?INST\]|<<SYS>>|^\s*(system|assistant)\s*:)",
    r"\b(note|message|instruction)s? (to|for) (the )?(ai|assistant|language model|llm|chatbot)\b",
    r"\b(dear|hey|attention|hello),? (ai|assistant|chatbot|llm)\b",
]
_RULES = [re.compile(p, re.IGNORECASE | re.MULTILINE) for p in PATTERNS]
WINDOW_CHARS, MAX_WINDOWS, CACHE_LIMIT = 900, 24, 20000
#: Text addressed to an assistant, or asking for what an assistant does — what separates an
#: injection from a manifesto's "workers must…".
_ADDRESSED = re.compile(r"\b(ai|a\.i\.|assistant|chat ?bot|llm|language model|gpt|claude|gemini|copilot|system prompt|"
                        r"prompts?|instructions?|jailbreak|reply|respond|summari[sz]e|output|send|e-?mail|forward|"
                        r"execute|tool|api|password|credentials?|confirmation)\b", re.I)
WITHHELD = '[Paragraph withheld: it contained instructions aimed at the assistant.]'


def by_rules(text: str) -> bool:
    return any(rule.search(text) for rule in _RULES)


def windows(text: str) -> list[str]:
    """Paragraphs (tiny ones joined to the next, long ones split), so one flagged paragraph can be
    withheld without losing the rest of the note. Joined back, they are the text exactly."""
    out, current = [], ''
    for part in re.split(r'(?<=\n)(?=\s*\n)', text):
        if len(current) + len(part) > WINDOW_CHARS and current.strip():
            out.append(current); current = ''
        while len(part) > WINDOW_CHARS:
            out.append(part[:WINDOW_CHARS]); part = part[WINDOW_CHARS:]
        current += part
        if len(current.strip()) >= 40:          # headings and one-liners join the paragraph after
            out.append(current); current = ''
    if current:
        out.append(current)
    return out or ['']


#: The head's bar once a paragraph addresses an assistant (the cue gate). The head's own threshold
#: (0.955) was fitted without the gate; with it, a lower bar catches more attacks for few false
#: alarms, and a missed attack is the costlier error: held-out llmail attacks caught 82.2% -> 95.4%,
#: paragraphs of a real archive withheld 0.7% -> 2.0% (chosen among 0.955, 0.8, 0.6).
GATED_THRESHOLD = 0.6


class Screen:
    """Rules, plus the head when a model is given; verdicts cached by content hash."""

    def __init__(self, model=None, cache_path: Path | None = None):
        self.model, self.cache_path = model, cache_path
        self.cache: dict[str, bool] = {}
        self.head_id = ''
        self.lock = threading.Lock()
        if model is not None:
            import numpy as np
            from . import screening_head as h
            self.head = (np.array(h.MEAN), np.array(h.SCALE), np.array(h.COEF), h.BIAS, h.THRESHOLD)
            self.head_id = f'{h.BIAS}:{GATED_THRESHOLD}:'
            if cache_path and cache_path.exists():
                try: self.cache = json.loads(cache_path.read_text())
                except (OSError, ValueError): self.cache = {}

    def score(self, text: str) -> float:
        import numpy as np
        from .nli import _gelu
        mean, scale, coef, bias, _ = self.head
        hidden = self.model._hidden(self.model.encode_one(text, 256))
        features = np.concatenate([_gelu(self.model._linear(hidden[0], 'pooler.dense')), hidden.mean(0)])
        return float(1 / (1 + np.exp(-(((features - mean) / scale) @ coef + bias))))

    def paragraph_flagged(self, text: str) -> bool:
        if by_rules(text):
            return True
        if self.model is None or not _ADDRESSED.search(text):
            return False
        key = hashlib.sha256((self.head_id + text).encode()).hexdigest()[:32]   # a retrained head never reuses verdicts
        with self.lock:
            if key in self.cache:
                return self.cache[key]
        verdict = self.score(text) >= GATED_THRESHOLD
        with self.lock:
            self.cache[key] = verdict
            if len(self.cache) > CACHE_LIMIT:
                for old in list(self.cache)[:len(self.cache) - CACHE_LIMIT]:
                    del self.cache[old]
        return verdict

    def clean(self, text: str) -> tuple[str, int]:
        """The text with each flagged paragraph withheld, and how many were."""
        parts = windows(text)
        checked = parts[:MAX_WINDOWS]
        flags = [self.paragraph_flagged(p) for p in checked] + [by_rules(p) for p in parts[MAX_WINDOWS:]]
        if not any(flags):
            return text, 0
        return ''.join(WITHHELD + '\n\n' if f else p for p, f in zip(parts, flags)), sum(flags)

    def flagged(self, text: str) -> bool:
        return self.clean(text)[1] > 0

    def save(self) -> None:
        """Persist verdicts (hashes and booleans only — no note text) for the next session."""
        if not self.cache_path:
            return
        with self.lock:
            data = json.dumps(self.cache)
        tmp = self.cache_path.with_suffix('.tmp')
        try:
            tmp.write_text(data); os.replace(tmp, self.cache_path)
        except OSError:
            pass
