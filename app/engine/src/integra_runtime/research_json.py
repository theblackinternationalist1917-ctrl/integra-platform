"""Lossless repair of literal line breaks in JSON strings; all structure stays strictly checked."""
from .goals import extract_json


def read(text):
    try:
        return extract_json(text), []
    except ValueError:
        pass
    # Local models sometimes put a literal Markdown newline into a JSON string. Escaping that
    # character preserves the decoded text exactly. Never guess a quote, comma, value or claim.
    out, quoted, escaped, repaired = [], False, False, False
    for char in text or '':
        if quoted and not escaped and char in '\n\r\t':
            out.append({'\n': '\\n', '\r': '\\r', '\t': '\\t'}[char]); repaired = True
            continue
        out.append(char)
        if escaped:
            escaped = False
        elif quoted and char == '\\':
            escaped = True
        elif char == '"':
            quoted = not quoted
    if not repaired:
        return extract_json(text), []  # retain the original bounded-repair failure
    return extract_json(''.join(out)), ['escaped_literal_controls']
