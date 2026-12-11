"""Versioned edit evidence. Complete changed spans, never an arbitrary head/tail sample."""
from __future__ import annotations

from difflib import SequenceMatcher
from hashlib import sha256


def content_hash(text: str) -> str:
    return sha256(text.encode('utf-8')).hexdigest()


def edit_evidence(old: str, new: str, *, context: int = 160, budget: int = 12000) -> dict:
    # Line matching keeps large documents tractable; character matching within changed
    # blocks measures replacement counts, including equal-length substitutions.
    before, after = old.splitlines(keepends=True), new.splitlines(keepends=True)
    changes, added, removed = [], 0, 0
    for tag, a, b, c, d in SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        if tag == 'equal':
            continue
        left, right = ''.join(before[a:b]), ''.join(after[c:d])
        if len(left) + len(right) <= 20000:
            ops = SequenceMatcher(None, left, right, autojunk=False).get_opcodes()
        else:
            ops = [('replace', 0, len(left), 0, len(right))]
        for kind, i, j, k, l in ops:
            if kind != 'equal':
                removed += j - i
                added += l - k
        prefix = ''.join(before[max(0, a-3):a])[-context:]
        suffix = ''.join(before[b:b+3])[:context]
        changes.append({'old_start_line': a+1, 'new_start_line': c+1,
                        'old': left, 'new': right, 'context_before': prefix,
                        'context_after': suffix})
    chunks = []
    # Split even single enormous changed lines without discarding any changed characters.
    for hunk in changes:
        size = max(1, budget // 3)
        count = max(1, (max(len(hunk['old']), len(hunk['new'])) + size-1)//size)
        for n in range(count):
            chunks.append({**hunk, 'part': n+1, 'parts': count,
                           'old': hunk['old'][n*size:(n+1)*size],
                           'new': hunk['new'][n*size:(n+1)*size]})
    return {'old_hash': content_hash(old), 'new_hash': content_hash(new),
            'chars_added': added, 'chars_removed': removed, 'hunks': chunks,
            'evidence_complete': True, 'evidence_version': 2}
