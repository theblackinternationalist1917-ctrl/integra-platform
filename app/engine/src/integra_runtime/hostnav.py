"""List and grep for Python hosts (the TUI, tests, benchmarks): the same answers the GUI's
`vaultNav.js` gives to `vault.list` and `vault.grep`, so a host declaring those capabilities gets
the Claude Code-style navigation tools. Read-only; the host decides which paths exist."""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path


def ripgrep():
    """The ripgrep the host was given ($INTEGRA_RG, e.g. the GUI's vendor/ripgrep/rg), or None for
    plain-text search only. Never whatever is on PATH: the same host answers the same way anywhere."""
    found = os.environ.get('INTEGRA_RG')
    return found if found and os.access(found, os.X_OK) else None


def _folded(text):
    return ' '.join(text.split()).lower()


def glob_matcher(pattern):
    """Without "/" the pattern matches the file name; with "/", the path ("*" inside a folder, "**"
    across). Plain text with no wildcard matches anywhere in the name. Case-insensitive."""
    p = str(pattern or '').strip().lstrip('/')
    if not p:
        return lambda path: True
    by_name = '/' not in p
    if not re.search(r'[*?]', p):
        p = f'*{p}*'
    out, i = '', 0
    while i < len(p):
        c = p[i]
        if c == '*' and p[i + 1:i + 2] == '*':
            out += '.*'; i += 1
            if p[i + 1:i + 2] == '/':
                out += '/?'; i += 1
        elif c == '*':
            out += '[^/]*'
        elif c == '?':
            out += '[^/]'
        else:
            out += re.escape(c)
        i += 1
    rx = re.compile(f'^{out}$', re.I)
    return lambda path: bool(rx.match(path.rsplit('/', 1)[-1] if by_name else path))


def list_notes(paths, pattern='', limit=200):
    paths = sorted(paths)
    if not str(pattern).strip():
        folders = {}
        for path in paths:
            folder = path.rsplit('/', 1)[0] if '/' in path else '.'
            folders[folder] = folders.get(folder, 0) + 1
        return {'total': len(paths), 'folders': [{'path': k, 'notes': v} for k, v in folders.items()]}
    found = [p for p in paths if glob_matcher(pattern)(p)]
    return {'total': len(found), 'notes': found[:limit]}


def _spacing(text):
    return r'\s+'.join(re.escape(w) for w in text.split())


def _ripgrep(rg, root, text, regex, files, per_note):
    args = [rg, '--json', '--ignore-case', '--no-config', '--no-ignore', '--hidden', '--max-count', '1000',
            '--max-filesize', '3M', '--max-columns', '0', '--regexp', text if regex else _spacing(text)]
    args += ['--', *files] if files is not None else ['--glob', '*.md', '--glob', '!.*', '--glob', '!**/.*/**', '--', '.']
    done = subprocess.run(args, cwd=root, capture_output=True, timeout=10)
    if done.returncode == 2 and not done.stdout:
        raise ValueError(done.stderr.decode(errors='replace').strip().splitlines()[-1] if done.stderr else 'The search failed')
    found = {}
    for line in done.stdout.decode(errors='replace').splitlines():
        event = json.loads(line)
        if event.get('type') != 'match':
            continue
        name = event['data']['path'].get('text', '').removeprefix('./')
        entry = found.setdefault(name, {'path': name, 'count': 0, 'hits': []}); entry['count'] += 1
        if len(entry['hits']) < per_note:
            text_ = event['data']['lines'].get('text', '').rstrip('\r\n')
            start = (event['data'].get('submatches') or [{}])[0].get('start', 0)
            entry['hits'].append({'line': event['data']['line_number'], 'text': text_[:4000],
                                  'at': len(text_.encode()[:start].decode(errors='ignore'))})
    return list(found.values())


def grep_notes(paths, read, text, path='', limit=50, per_note=5, regex=False, root=None):
    needle = _folded(str(text or ''))
    if not needle:
        raise ValueError('Give the text to find')
    paths = list(paths)
    scope = paths if not path else [path] if path in paths else [p for p in paths if glob_matcher(path)(p)]
    rg = ripgrep()
    if rg and root is not None:
        known = set(paths)
        files = [f for f in _ripgrep(rg, root, str(text).strip(), regex, scope if path else None, per_note) if f['path'] in known]
        files.sort(key=lambda f: (-f['count'], f['path']))
        for f in files[:limit]:
            f['revision'] = hashlib.sha256(read(f['path']).encode()).hexdigest()
        return {'total': sum(f['count'] for f in files), 'file_total': len(files), 'files': files[:limit]}
    if regex:
        raise ValueError('Regular expressions need ripgrep (set INTEGRA_RG)')
    files, total = [], 0
    for name in scope:
        try:
            content = read(name)
        except OSError:
            continue
        if content is None or needle not in _folded(content):
            continue
        hits, count = [], 0
        for i, line in enumerate(content.split('\n')):
            if needle in _folded(line):
                count += 1
                if len(hits) < per_note:
                    hits.append({'line': i + 1, 'text': line[:4000]})
        if not count:                                  # the text only spans a line break
            continue
        total += count
        files.append({'path': name, 'count': count, 'revision': hashlib.sha256(content.encode()).hexdigest(), 'hits': hits})
    files.sort(key=lambda f: (-f['count'], f['path']))
    return {'total': total, 'file_total': len(files), 'files': files[:limit]}


#: `[[target]]`, `[[target|alias]]`, `[[target#heading]]` — the same wikilink the GUI's index reads.
WIKILINK = re.compile(r'\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]')
_FENCE = re.compile(r'^\s*(```|~~~)')
#: A mention is recognised from its line, not read in full (vaultIndex.js keeps 240 characters too).
LINK_CHARS = 240


def key_of(target):
    """The key both sides of a wikilink agree on: the lowercased basename without its extension.
    Two notes with the same basename therefore share a key — the ambiguity the GUI's index keeps too,
    and resolving it differently here than there would be worse than the ambiguity itself."""
    base = re.split(r'[/\\]', str(target).strip())[-1]
    return re.sub(r'\.(md|markdown|txt|pdf)$', '', base, flags=re.I).strip().lower()


def _mention(line, at, end):
    """The part of one line around a single link, and where that link starts inside it.

    A long line is cited as a span that *holds* the link rather than as its first 240 characters: a
    mention that leaves out the link it stands for cites nothing (measured — a link at column 250 of a
    long line, cited from the line's head, printed `[[Leaf]] in text: False`)."""
    if len(line) <= LINK_CHARS:
        return line.strip(), at - (len(line) - len(line.lstrip()))
    start = max(0, at - LINK_CHARS // 3)
    stop = min(len(line), max(end, start + LINK_CHARS))
    span = line[start:stop]
    # ``.strip()`` shortens the span by its leading whitespace, so the offset comes off with it: a
    # consumer following ``at`` into ``text`` otherwise lands past a link the span still holds.
    return span.strip(), at - start - (len(span) - len(span.lstrip()))


def links_in(content):
    """Every wikilink in one note, each with the line it is on, a span of that line holding it, and
    the offset it starts at in that span. Fenced code is skipped: `[[this]]` inside a code block is an
    example of a link, not one."""
    found, fence = [], None
    for number, line in enumerate(str(content).split('\n'), 1):
        opener = _FENCE.match(line)
        if opener:
            if fence is None:
                fence = opener.group(1)
            elif opener.group(1) == fence:
                fence = None
            continue
        if fence:
            continue
        for match in WIKILINK.finditer(line):
            key = key_of(match.group(1))
            if not key:
                continue                       # `[[ ]]` is a link to nothing, and '' would bucket them all
            text, at = _mention(line, match.start(), match.end())
            found.append({'key': key, 'target': match.group(1).strip(),
                          'alias': (match.group(2) or '').strip() or None,
                          'line': number, 'text': text, 'at': at})
    return found


def links(paths, read, path, limit=200):
    """`vault.links` for a vault folder: the [[wikilinks]] written in one note, then the lines of other
    notes that link to it. Each edge names the note its line is written in, that note's revision, the
    note at the far end and the line, with a span of that line holding the link.

    A link that names a note the vault holds more than once is **not resolved**: `other` is None and
    `ambiguous` lists the candidates, because picking one would invent a destination the writer did not
    write. The same rule is applied to an incoming line when the note it reaches is itself one of two
    notes sharing a key, and its own link is no more definite than an outgoing one. A link that names no
    note at all is counted in `unresolved`, never silently dropped, and a note that cannot be read is
    named in `unreadable` so an empty answer is not mistaken for "nothing points here".
    Outgoing edges keep the order they appear in; incoming ones are sorted by note then line."""
    paths = sorted(paths)
    by_key = {}
    for rel in paths:
        by_key.setdefault(key_of(rel), []).append(rel)
    content = read(path)
    mine = key_of(path)
    revision = hashlib.sha256(content.encode()).hexdigest()
    outgoing, unresolved = [], 0
    for link in links_in(content):
        targets = sorted(by_key.get(link['key']) or [])
        edge = {'direction': 'out', 'path': path, 'revision': revision,
                'other': targets[0] if len(targets) == 1 else None, 'target': link['target'],
                'line': link['line'], 'text': link['text'], 'at': link['at']}
        if not targets:
            unresolved += 1
        elif len(targets) > 1:
            edge['ambiguous'] = targets
        outgoing.append(edge)
    here = sorted(by_key.get(mine) or [path])
    incoming, unreadable = [], []
    for rel in paths:
        if rel == path:
            continue                            # a note never lists itself (vaultIndex.backlinks)
        try:
            text = read(rel)
        except OSError:
            unreadable.append(rel)              # an unread note is not evidence that nothing links here
            continue
        source = None
        for link in links_in(text):
            if link['key'] != mine:
                continue
            if source is None:
                source = hashlib.sha256(text.encode()).hexdigest()
            edge = {'direction': 'in', 'path': rel, 'revision': source,
                    'other': path if len(here) == 1 else None, 'target': link['target'],
                    'line': link['line'], 'text': link['text'], 'at': link['at']}
            if len(here) > 1:
                edge['ambiguous'] = here
            incoming.append(edge)
    total = len(outgoing) + len(incoming)
    answer = {'path': path, 'revision': revision, 'links': (outgoing + incoming)[:limit],
              'total_outgoing': len(outgoing), 'total_incoming': len(incoming), 'unresolved': unresolved}
    notes = []
    if total > len(answer['links']):
        notes.append(f'{total} links around this note; the first {len(answer["links"])} are listed.')
    if unreadable:
        answer['unreadable'] = unreadable
        notes.append(f'{len(unreadable)} note(s) could not be read, so what links here is incomplete: '
                     + ', '.join(unreadable[:5]))
    if notes:
        answer['note'] = ' '.join(notes)
    return answer


def handle(root: Path, name, args):
    """`vault.list` / `vault.grep` / `vault.properties` / `vault.links` for a vault folder on disk."""
    paths = [p.relative_to(root).as_posix() for p in root.rglob('*.md')
             if not any(part.startswith('.') for part in p.relative_to(root).parts)]
    if name == 'vault.properties':
        from collections import Counter
        from .skills import frontmatter
        seen = Counter()
        for p in paths:
            value = frontmatter((root / p).read_text(errors='ignore'))[0].get(args['key'])
            seen.update(v for v in (value if isinstance(value, list) else [value]) if v is not None and v != '')
        return {'values': [v for v, _ in seen.most_common()]}
    if name == 'vault.list':
        if args.get('stat'):
            notes = [{'path': p, 'mtime': (root / p).stat().st_mtime_ns // 1_000_000} for p in sorted(paths)]
            return {'total': len(notes), 'notes': notes}
        return list_notes(paths, args.get('pattern', ''), args.get('limit', 200))
    if name == 'vault.links':
        return links(paths, lambda rel: (root / rel).read_text(errors='ignore'), args['path'], args.get('limit', 200))
    return grep_notes(paths, lambda rel: (root / rel).read_text(errors='ignore'), args['text'], args.get('path', ''),
                      args.get('limit', 50), regex=bool(args.get('regex')), root=root)
