"""Skills: a vault's own procedures, as data the assistant follows.

A skill is an ordinary note whose properties say what it is for and which rules its result must
meet, and which names the template and the instructions the vault already has. For a library
text:

    ---
    integra_skill: library-text
    description: Add a text to the library as one note built from the library template.
    template: Templates/Credit - Title - Year.md
    instructions: GLM Instructions/How to add a text.md
    folder: Content/Library
    filename: "{credit} - {title} - {year}"
    credit: [author, organization]
    one_of: [author, organization]
    type: [article, report, preface, resolution, book, issue, video, audiobook]
    medium: [article, book, video, audiobook]
    dates: [date_published, date_added]
    tags: 3-5
    body: {CREDIT: credit, TITLE: title, EDITION NOTE: edition_note}
    ---

The model reads the instructions (`use_skill`) and makes the decisions — credit, title, dates,
tags, the edition note, where the text starts and ends. The engine assembles the note from the
template and copies the text itself verbatim (`create_from_template`), then checks the rules; what
fails is shown on the proposal as a warning. A skill is data and instructions only: all code is
the engine's.
"""
from __future__ import annotations

import datetime
import json
import re

_KEY = re.compile(r'^([A-Za-z_][\w-]*):\s?(.*)$')
_DATE = {'YYYY': re.compile(r'^\d{4}$'), 'YYYY-MM-DD': re.compile(r'^\d{4}-\d{2}-\d{2}$')}


# --- frontmatter, the small part of YAML that notes use ------------------------------------------

def _scalar(text):
    text = text.strip()
    if text in ('', '~', 'null'):
        return None
    if text[0] in '"\'' and text[-1] == text[0] and len(text) >= 2:
        return json.loads(text) if text[0] == '"' else text[1:-1]
    if text.startswith('[') and text.endswith(']'):
        return [_scalar(p) for p in re.findall(r'"[^"]*"|\'[^\']*\'|[^,\[\]]+', text[1:-1]) if p.strip()]
    if text.startswith('{') and text.endswith('}'):
        return {k.strip(): _scalar(v) for k, v in (p.split(':', 1) for p in text[1:-1].split(',') if ':' in p)}
    if text in ('true', 'false'):
        return text == 'true'
    if re.fullmatch(r'-?\d+', text):
        return int(text)
    return text


def frontmatter(text):
    """(properties, body) — properties in order, comments dropped; ({}, text) if there is none."""
    m = re.match(r'---\n(.*?)\n---\n?', text, re.S)
    if not m:
        return {}, text
    props, key = {}, None
    for line in m.group(1).split('\n'):
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        item = re.match(r'^\s+-\s+(.*)$', line)
        if item and key is not None:
            props[key] = (props[key] if isinstance(props[key], list) else []) + [_scalar(item.group(1))]
            continue
        kv = _KEY.match(line)
        if kv:
            key = kv.group(1); props[key] = _scalar(kv.group(2))
    return props, text[m.end():]


def _yaml(value):
    if value is None:
        return ''
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, int) or (isinstance(value, str) and any(p.match(value) for p in _DATE.values())):
        return str(value)
    if isinstance(value, str) and re.fullmatch(r'[a-z][a-z0-9_-]*', value):
        return value
    return json.dumps(value, ensure_ascii=False)


# --- a skill ----------------------------------------------------------------------------------------

class Skill:
    def __init__(self, path, props, notes):
        self.path, self.props = path, props
        self.name = str(props['integra_skill'])
        self.description = str(props.get('description') or '')
        self.template = str(props.get('template') or '')
        self.instructions = str(props.get('instructions') or '')
        self.notes = notes                                  # extra guidance: the skill note's own body

    def target(self, values):
        """The new note's path, from `folder` and the `filename` pattern."""
        credit_keys = self.props.get('credit') or []
        credit = next((values.get(k) for k in credit_keys if values.get(k)), '')
        date = str(values.get('date_published') or '')
        name = str(self.props.get('filename') or '{title}').format(credit=credit, title=values.get('title', ''), year=date[:4])
        name = re.sub(r'[\\/:*?"<>|]+', ' ', name).strip()
        folder = str(self.props.get('folder') or '').strip('/')
        return (folder + '/' if folder else '') + name + '.md'

    def check(self, text, tags_in_use):
        """What the rules find wrong with the finished note — its properties as written, template
        defaults included: plain sentences for the proposal's warnings."""
        values = frontmatter(text)[0]
        out = []
        for group in [self.props['one_of']] if isinstance(self.props.get('one_of'), list) else []:
            filled = [k for k in group if values.get(k)]
            if len(filled) != 1:
                out.append(f'Fill exactly one of {" or ".join(group)} (filled: {", ".join(filled) or "none"}).')
        for key in ('type', 'medium'):
            allowed = self.props.get(key)
            if isinstance(allowed, list) and values.get(key) not in allowed:
                out.append(f'{key} is "{values.get(key)}"; the instructions allow {", ".join(map(str, allowed))}.')
        for key in self.props.get('dates') or []:
            value = str(values.get(key) or '')
            if not any(p.match(value) for p in _DATE.values()):
                out.append(f'{key} "{value}" is not YYYY or YYYY-MM-DD.')
        spec = str(self.props.get('tags') or '')
        if spec:
            tags = values.get('tags') or []
            low, _, high = spec.partition('-')
            if not (int(low) <= len(tags) <= int(high or low)):
                out.append(f'{len(tags)} tags; the instructions ask for {spec}.')
            new = [t for t in tags if tags_in_use and t not in tags_in_use]
            if new:
                out.append('New tag spellings (none in the library yet): ' + ', '.join(new) + '.')
        body = self.props.get('body') or {}
        for token, source in body.items():
            if token in text:
                out.append(f'The placeholder {token} is still in the note.')
        if '{{date}}' in text:
            out.append('date_added still reads {{date}}.')
        return out

    def assemble(self, template, values, edition_note, complete_text, today=None):
        """The finished note: the template's properties filled in its order (guidance comments
        dropped, a property set to null removed), its body placeholders replaced, and the complete
        text after the second divider, as given."""
        today = today or datetime.date.today().isoformat()
        m = re.match(r'---\n(.*?)\n---\n?', template, re.S)
        head, body = (m.group(1), template[m.end():]) if m else ('', template)
        lines = []
        seen = set()
        for line in head.split('\n'):
            kv = _KEY.match(line)
            if not kv:
                continue                                   # guidance comments and blank lines
            key = kv.group(1); seen.add(key)
            default = _scalar(kv.group(2))
            if key in values and values[key] is None:
                continue                                   # "delete the unused property"
            value = values.get(key, default)
            if value == '{{date}}':
                value = today
            if isinstance(value, list):
                lines.append(f'{key}:' + ('' if value else ' []'))
                lines.extend(f'  - {_yaml(v)}' for v in value)
            else:
                rendered = _yaml(value)
                lines.append(f'{key}: {rendered}' if rendered else f'{key}:')
        for key, value in values.items():               # optional properties the template only mentions
            if key not in seen and value is not None and key != 'edition_note':
                lines.append(f'{key}: {_yaml(value)}')
        body = re.sub(r'%%.*?%%\n?', '', body, flags=re.S)
        credit = next((values.get(k) for k in self.props.get('credit') or [] if values.get(k)), '')
        # the template supplies the edition note's italics; the model's own would make them bold
        fill = {'credit': credit, 'title': values.get('title', ''), 'edition_note': str(edition_note).strip().strip('*_').strip()}
        out = []
        for line in body.split('\n'):
            for token, source in (self.props.get('body') or {}).items():
                stripped = line.strip().lstrip('#').strip().strip('*')
                if stripped.startswith(token):
                    prefix = line[:len(line) - len(line.lstrip('#'))] if line.startswith('#') else ''
                    value = fill.get(source, '')
                    line = f'{prefix}{" " if prefix else ""}{value}' if prefix else (f'*{value}*' if line.strip().startswith('*') else value)
                    break
            out.append(line)
        body = re.sub(r'\n{3,}', '\n\n', '\n'.join(out)).rstrip() + '\n\n'
        return '---\n' + '\n'.join(lines) + '\n---\n\n' + body.lstrip('\n') + complete_text.strip('\n') + '\n'


def unverified(note, source):
    """The figures, quoted titles and names in an edition note that its source does not contain —
    for a note that must use "only verified facts". Case, quotation marks and spacing ignored."""
    flat = lambda t: re.sub(r'\s+', ' ', re.sub(r'[“”‘’"\'*_]', '', t)).casefold()
    page = flat(source)
    out = []
    for m in re.finditer(r'\d+|[“"][^”"]+[”"]|(?<=[\w,;:(] )[A-Z][\w’\'-]+(?: [A-Z][\w’\'-]+)*', note):
        term = m.group(0)
        if term in ('No', 'Nos', 'Vol', 'Vols', 'Pp', 'Ed', 'Eds'):
            continue                                   # abbreviations, not facts
        if flat(term) not in page and term not in out:
            out.append(term)
    return out


def between(page, start, end):
    """The page's text from the first occurrence of `start` through `end` after it, verbatim;
    None when either is missing. Spacing is ignored when looking, never when copying."""
    words = lambda t: r'\s+'.join(re.escape(w) for w in t.split())
    if not start.split() or not end.split():
        return None
    first = re.search(words(start), page)
    if not first:
        return None
    last = re.search(words(end), page[first.start():])
    return page[first.start():first.start() + last.end()] if last else None


def discover(host):
    """The vault's skills: notes with an `integra_skill` property."""
    try:
        found = host('vault.grep', {'text': 'integra_skill:', 'limit': 50})
    except Exception:
        return {}
    skills = {}
    for f in found.get('files', []):
        try:
            text = host('vault.read', {'path': f['path']})['content']
        except Exception:
            continue
        props, body = frontmatter(text)
        if props.get('integra_skill'):
            skill = Skill(f['path'], props, body.strip())
            skills[skill.name] = skill
    return skills
