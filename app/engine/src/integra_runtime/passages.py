"""A note as passages — exactly as the GUI's search.js `passages()` splits it, so a passage found by
keywords (in the app) and the same passage found by meaning (here) are one passage: same note,
same character offsets. Paragraphs merge up to ~1,000 characters; a longer paragraph is cut into
~1,000-character pieces at sentence ends."""
import re

_PARAGRAPH = re.compile(r'\S[\s\S]*?(?=\n\s*\n|\Z)')


def passages(content: str, size: int = 1000):
    spans = []
    for m in _PARAGRAPH.finditer(content):
        s, e = m.start(), m.end()
        while e - s > size * 1.5:
            cut = content.rfind('. ', 0, s + int(size * 1.1) + 2)
            at = cut + 1 if cut > s + size * 0.6 else s + size
            spans.append([s, at]); s = at
            while s < e and content[s].isspace():
                s += 1
        spans.append([s, e])
    out = []
    for s, e in spans:
        if out and e - out[-1][0] <= size:
            out[-1][1] = e
        else:
            out.append([s, e])
    return out
