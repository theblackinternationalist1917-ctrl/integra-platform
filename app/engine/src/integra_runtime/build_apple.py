"""Auto's vault build with Apple Intelligence: the vault's structure, in a standard shape, with empty titled notes.

A build turn (engine.Session.run) has the main model write every file of a new vault in one long
conversation of tool calls. A small on-device model cannot do that reliably, and the notes it writes
are thin, so here it does only what it does well: name things in a fixed shape.

One request, held to that shape by guided generation: three to five folders (only as many as the
purpose needs: a fixed five was padded with general ones), each with a line on what it is for and
exactly three subfolders, each with its own line. The engine makes the names safe and
unique, sends the folders to the host (a `structure` event, which Auto turns into folders), creates
the notes it named in each subfolder (two, titled and empty), and writes "Start here" itself, a map
of the folders from the model's lines, linking those notes. No note content is written by the model
at all: the person fills the vault; the structure is what they needed made.

"Start here" is a proposal like any other (Session.propose), with the same events a build turn
sends, so the host writes it and opens the vault on it.
"""
from __future__ import annotations
import re

from .apple import AppleError
from .execution import Cancelled
from .goals_apple import obj, string

FOLDERS = (3, 5)       # top-level folders: at least, at most (a fixed five padded with general ones)
SUBFOLDERS = 3
NOTES = 2              # empty notes, titled, in each subfolder
#: Words that make a title a statement ("Produces ATP for energy"): a title holds none of them.
VERBS = re.compile(r'\b(is|are|was|were|be|has|have|had|contains|occurs|produces|breaks|converts|helps|allows|involves|uses|used|makes)\b', re.I)
RETITLE = ('You turn descriptions into note titles: each a name of one to four words, the thing itself, not a sentence '
           'about it. Keep them in the same order.')


def is_title(text):
    """A note title, not a sentence: at most four words, starting with a capital or a number, with no
    verb that makes it a statement and no full stop. Apple's model once titled every note like
    "Glucose is broken down into carbon dioxide and water"; guided generation's patterns, which
    would prevent it, fail on every pattern for runtime-defined shapes on macOS 26.5."""
    words = str(text).split()
    return 0 < len(words) <= 4 and (words[0][0].isupper() or words[0][0].isdigit()) and not VERBS.search(text) and not text.rstrip().endswith('.')
REPLY = 900
INDEX = 'Start here'

OUTLINE = (f'You design the folder structure of a new notes vault for the purpose the person gives: {FOLDERS[0]} to '
           f'{FOLDERS[1]} top-level folders, only as many as the purpose needs (never general ones added to make up a '
           f'number), each with exactly {SUBFOLDERS} subfolders. Name each by what will be kept in it, in a word or two, '
           'specific to the purpose; no two alike. Give each a line on what goes there. In each subfolder, give the '
           f'titles of {NOTES} notes the person would start with there: specific, a few words each, all different. Never '
           'invent names of people, businesses or products the purpose does not give (a staff folder holds "Rotas", '
           'not "Alice").')


def safe_name(text):
    """A folder name that is also a safe path segment."""
    name = re.sub(r'[\\/:*?"<>|#^\[\]\u0000-\u001f]', ' ', str(text or '')).strip(' .')
    return re.sub(r'\s+', ' ', name)[:60].strip()


def arrange(folders):
    """The outline as folders with their subfolders and note titles: safe names, and none twice (a
    repeated name, in any case, is dropped; a folder left with no name is dropped with its
    subfolders). Note titles are unique across the whole vault, since links name notes by title."""
    out, seen, titles = [], {INDEX.lower()}, {INDEX.lower()}
    for f in folders[:FOLDERS[1]]:
        name = safe_name(f.get('name'))
        if not name or name.lower() in seen: continue
        seen.add(name.lower())
        subs, inner = [], set()
        for s in (f.get('subfolders') or [])[:SUBFOLDERS]:
            sub = safe_name(s.get('name'))
            if sub and sub.lower() not in inner and sub.lower() != name.lower():
                inner.add(sub.lower())
                notes = []
                for t in (s.get('notes') or [])[:NOTES]:
                    title = safe_name(t)
                    if title and title.lower() not in titles:
                        titles.add(title.lower()); notes.append(title)
                subs.append({'name': sub, 'about': str(s.get('about', ''))[:200].strip(), 'notes': notes})
        out.append({'name': name, 'about': str(f.get('about', ''))[:300].strip(), 'subfolders': subs})
    return out


def retitle(session, model, outline):
    """Note titles that read as sentences, rewritten as titles in one more request; any still not a
    title is dropped (a subfolder then starts with fewer notes, never with a sentence for a name)."""
    slots = [(s, i) for f in outline for s in f.get('subfolders') or [] for i, t in enumerate(s.get('notes') or []) if not is_title(t)]
    if slots:
        session.emit('progress', message='Tidying the note titles on this Mac')
        bad = [s['notes'][i] for s, i in slots]
        schema = obj(('titles', {'type': 'array', 'min': len(bad), 'max': len(bad), 'items': string('A title of one to four words')}, None, False))
        try:
            fixed = session.bounded(model.respond, RETITLE, '\n'.join(f'- {b}' for b in bad), schema, max_tokens=40 + 16 * len(bad), greedy=True)['titles']
            for (s, i), title in zip(slots, fixed): s['notes'][i] = title
        except AppleError:
            pass
    for f in outline:
        for s in f.get('subfolders') or []:
            s['notes'] = [t for t in s.get('notes') or [] if is_title(t)]


def start_page(purpose, folders):
    """The vault's map, written by the engine from the model's lines."""
    lines = [f'# {INDEX}', '', f'This vault is for: {" ".join(purpose.split())[:300]}', '']
    for f in folders:
        lines += [f'## {f["name"]}', ''] + ([f['about'], ''] if f['about'] else [])
        lines += [f'- **{s["name"]}**' + (f' — {s["about"].rstrip(".")}' if s['about'] else '')
                  + (': ' + ', '.join(f'[[{t}]]' for t in s['notes']) if s['notes'] else '') for s in f['subfolders']] + ['']
    return '\n'.join(lines).rstrip() + '\n'


def run(session, turn_id, purpose, model, *, fallback_ok):
    """Build the vault's structure for `purpose`. False, before anything has happened, if Apple
    Intelligence is unavailable and the main provider can do it instead (`fallback_ok`); True once
    the build has run (or failed in words)."""
    status = model.status()
    if not status['available'] and fallback_ok:
        session.emit('progress', message=f'{status["message"]} Building with the main model instead.')
        return False
    if session.turn_id != turn_id: session.prepare(turn_id)
    session.evidence = {}; session.snapshots = {}; session.selections = {}; session.pending_edits = {}; session.delivered = {}
    session.proposals.clear()
    terminal = 'completed'
    try:
        if not status['available']: raise RuntimeError(status['message'])
        session.judge = session.judge_factory(session.config, session.scoped_emitter())
        session.emit('progress', message='Designing the folders on this Mac')
        line = lambda what: string(f'What goes in this {what}, one line')
        schema = obj(('folders', {'type': 'array', 'min': FOLDERS[0], 'max': FOLDERS[1], 'items': obj(
            ('name', string('The folder’s name, a word or two'), None, False),
            ('about', line('folder'), None, False),
            ('subfolders', {'type': 'array', 'min': SUBFOLDERS, 'max': SUBFOLDERS, 'items': obj(
                ('name', string('The subfolder’s name, a word or two'), None, False),
                ('about', line('subfolder'), None, False),
                ('notes', {'type': 'array', 'min': NOTES, 'max': NOTES, 'items': string('A note’s title, a few words')},
                 'Titles of the notes to start with here', False))}, None, False))}, None, False))
        outline = session.bounded(model.respond, OUTLINE, f'What the vault is for:\n{purpose[:2000]}', schema,
                                  max_tokens=REPLY, temperature=.4)['folders']
        retitle(session, model, outline)
        folders = arrange(outline)
        if not folders: raise RuntimeError(f'{model.label} did not suggest any folders for this purpose')
        paths = [p for f in folders for p in [f['name']] + [f'{f["name"]}/{s["name"]}' for s in f['subfolders']]]
        session.emit('structure', folders=paths)
        # Empty notes, titled: somewhere to start in each subfolder. Nothing in them the model wrote.
        notes = [(f'{f["name"]}/{s["name"]}/{t}.md', f'# {t}\n') for f in folders for s in f['subfolders'] for t in s['notes']]
        for path, text in notes + [(f'{INDEX}.md', start_page(purpose, folders))]:
            session.check()
            record = session.host_call('vault.read', {'path': path, 'allow_missing': True})
            if not record.get('exists'):
                session.propose(path, record, text, 'Auto: ' + purpose[:120], 'Build this vault: ' + purpose)
        text = f'Made {len(paths)} folders, {len(notes)} notes to start with, and a start page. No note changes have been applied.'
        session.emit('answer', text=text, supported=True, sources=[], synthetic=session.demo)
        session.remember_exchange('Build this vault: ' + purpose, text)
    except Cancelled:
        terminal = 'cancelled'; session.proposals.clear()
    except Exception as exc:
        terminal = 'incomplete'
        message = f'{model.label} declined this request' if isinstance(exc, AppleError) and exc.kind in ('guardrail', 'refusal') else str(exc)
        session.emit('error', message=message, error_type=type(exc).__name__)
        session.emit('answer', text='I could not build this vault. ' + message, supported=False, sources=[], synthetic=session.demo)
    finally:
        if session.lock.locked(): session.lock.release()
        session.output({'type': 'done', 'session_id': session.id, 'turn_id': turn_id, 'status': terminal})
    return True
