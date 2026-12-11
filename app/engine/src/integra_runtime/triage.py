"""What to do after a tool fails, without a verifier model: the error's own vocabulary first.

Standard error wording across runtimes decides most failures (rate limits and timeouts retry;
401/403 and "permission denied" ask the person; "is not set" asks; "no such file", "invalid",
"syntax error" retry with new arguments; "is a directory", undecodable bytes try another tool;
full disks and killed processes escalate). An empty result is an answer, and is accepted.
With the local model, a small head (triage_head.py) decides what the rules leave open;
without it, the default is to let the reasoning model try again differently.
"""
from __future__ import annotations

import re

RECOVERY = {'transient': 'retry_same', 'not_permitted': 'ask_user', 'missing_input': 'ask_user',
            'bad_arguments': 'retry_new_args', 'wrong_tool': 'different_tool',
            'upstream_broken': 'escalate_model', 'found_nothing': 'accept'}
RULES = [(re.compile(p, re.I), kind) for p, kind in [
    (r'\b(429|502|503|504)\b|rate.?limit|too many requests|timed? ?out|timeout|temporar(il)?y|try again later|'
     r'connection (reset|refused|closed|aborted)|unavailable', 'transient'),
    (r'\b(401|403)\b|unauthori[sz]ed|forbidden|permission denied|access denied|not permitted|bad credentials|'
     r'EACCES|lacks scope', 'not_permitted'),
    (r'\bis not set\b|missing \d* ?required|required (argument|parameter|field)|must (be )?specif|specify one|'
     r'not configured', 'missing_input'),
    (r'no space left|out of memory|disk (is )?full|\bkilled\b|segmentation fault|core dumped', 'upstream_broken'),
    (r'is a directory|not a directory|codec can.?t decode|binary (file|data)|not a text file|'
     r'unsupported (file|media) type', 'wrong_tool'),
    (r'no such file|does not exist|not found|unrecognized option|unknown (option|flag|argument)|syntax error|'
     r'invalid|must be (a|an|one of|greater|less|positive)', 'bad_arguments'),
]]
EMPTY = re.compile(r'^\s*(\(0 rows\)|\[\]|\{\}|.*"total":\s*0.*|.*"results":\s*\[\].*|'
                   r'no (results|matches|items) found\.?)\s*$', re.I | re.S)


def kind_of(text: str, exit_code, model=None) -> str:
    text = (text or '').strip()
    if exit_code == 0 or not text or EMPTY.match(text):
        return 'found_nothing'
    for rule, kind in RULES:
        if rule.search(text):
            return kind
    if model is None:
        return 'bad_arguments'
    import numpy as np
    from . import triage_head as h
    from .nli import _gelu
    hidden = model._hidden(model.encode_one(text, 256))
    f = np.concatenate([_gelu(model._linear(hidden[0], 'pooler.dense')), hidden.mean(0)])
    z = np.array(h.COEF) @ ((f - np.array(h.MEAN)) / np.array(h.SCALE)) + np.array(h.BIAS)
    return h.CLASSES[int(np.argmax(z))]
