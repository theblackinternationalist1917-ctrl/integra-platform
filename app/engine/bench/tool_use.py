#!/usr/bin/env python3
"""How many of the model's tool calls were needed? The measurement behind "score calls and skip
the irrelevant ones".

    with_keys.py .venv/bin/python bench/tool_use.py --vault bench        # agent_bench's tasks
    with_keys.py .venv/bin/python bench/tool_use.py --vault "<archive>"  # the GUI tasks, on a copy

Every call is logged as the engine executes it. A call is **used** when something it returned
reached the outcome: an evidence id it produced is cited in the answer, it read or found the note
an edit was proposed for, it proposed an edit, or it is a command the answer was drawn from (the
turn's last successful command). It is **repeated** when the engine answered it with "unchanged".
Anything else is **unused** — the calls a perfect gate could have skipped. Nothing is gated here.
"""
from __future__ import annotations

import argparse, json, shutil, sys, tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent_bench as ab                                   # noqa: E402  (sets up sys.path)
from integra_runtime.config import RuntimeConfig          # noqa: E402
from integra_runtime.engine import Session                 # noqa: E402

LOG: list[dict] = []
_execute = Session.execute


def logged(self, name, args, message):
    result = _execute(self, name, args, message)
    ids = [e['id'] for e in result.get('evidence', []) if isinstance(e, dict)] + list(result.get('evidence_ids') or [])
    LOG.append({'name': name, 'args': args, 'chars': len(json.dumps(result)), 'ids': ids,
                'paths': sorted({e.get('path') for e in result.get('evidence', []) if isinstance(e, dict)} | ({args['path']} if 'path' in args else set())),
                'unchanged': bool(result.get('unchanged')), 'error': result.get('error')})
    return result


Session.execute = logged


class CachedHost(ab.Host):
    """agent_bench's host with its index kept between searches (a 1,169-note vault)."""
    def search(self, query, limit):
        stamp = tuple(sorted((p.as_posix(), p.stat().st_mtime) for p in self.root.rglob('*.md')))
        if getattr(self, '_stamp', None) != stamp:
            self._docs = {p.relative_to(self.root).as_posix(): p.read_text(errors='ignore') for p in self.root.rglob('*.md')}
            self._toks = {k: ab.tokens(v) for k, v in self._docs.items()}; self._stamp = stamp
            self._df = {}
            for t in self._toks.values():
                for term in set(t): self._df[term] = self._df.get(term, 0) + 1
        docs, toks = self._docs, self._toks
        avg = sum(map(len, toks.values())) / max(len(toks), 1); terms = list(dict.fromkeys(ab.tokens(query)))
        import math
        def score(path):
            t = toks[path]; s = 0.0
            for term in terms:
                df = self._df.get(term, 0)
                if not df: continue
                tf = t.count(term); idf = math.log(1 + (len(toks) - df + .5) / (df + .5))
                s += idf * tf * 2.2 / (tf + 1.2 * (1 - .75 + .75 * len(t) / avg))
            return s
        scored = {p: score(p) for p in docs}
        ranked = sorted((p for p in docs if scored[p] > 0), key=scored.get, reverse=True)[:limit]
        rows = []
        for path in ranked:                      # excerpts made as agent_bench (and search.js) make them
            content = docs[path]; low = content.lower(); span = 320
            pos = sorted(i for term in terms for i in [m.start() for m in ab.re.finditer(ab.re.escape(term), low)][:400])
            best, count, start = (pos[0] if pos else 0), 0, 0
            for end in range(len(pos)):
                while pos[end] - pos[start] > span: start += 1
                if end - start + 1 > count: count, best = end - start + 1, pos[start]
            frm = max(0, best - span // 4); to = min(len(content), frm + span)
            ls = content.rfind('\n', 0, frm)
            if frm - (ls + 1) <= 120: frm = ls + 1
            le = content.find('\n', to)
            to = (len(content) if len(content) - to <= 160 else to) if le == -1 else (le if le - to <= 160 else to)
            text = content[frm:to].strip()
            line = content[:content.find(text)].count('\n') + 1 if text in content else 1
            rows.append({'path': path, 'text': text, 'revision': ab.hashlib.sha256(content.encode()).hexdigest(),
                         'start_line': line, 'end_line': line + text.count('\n')})
        return rows


GUI_TASKS = [
    ('template-lookup', 'According to my library template, when do I fill in author and when organization?', False),
    ('article-question', 'What does the 1921 text on the struggle against prostitution say about Kollontai?', False),
    ('follow-up', 'Where was it first published?', False),
    ('typo-long-note', 'In the note "The Struggle Against Prostitution", fix the typo "Kollontia".', False),
    ('fill-summary', 'In that same note, fill in the empty summary property with one neutral sentence about the text.', False),
    ('create-note', 'Create a note at Workbench/Kollontai.md with one sentence on what the 1921 prostitution text says about Kollontai, and a [[wikilink]] to that note.', False),
    ('parallel-reads', 'Compare how "The Struggle Against Prostitution" (1921) and "For the Constitution of Workers’ Councils in Italy" (1920) open. Read both.', False),
    ('shell-big-output', 'Using the shell, print the word count of every file in "Hermes Output/Transcriptions", then tell me which transcription is the longest and roughly how many words it has.', True),
]


def classify(calls, cited, edited, succeeded):
    last_shell = max((i for i, c in enumerate(calls) if c['name'] in ('shell', 'fetch_url') and not c['error']), default=None)
    out = []
    for i, c in enumerate(calls):
        if c['error']:
            kind = 'failed'
        elif c['unchanged']:
            kind = 'repeated'
        elif c['name'] in ('edit_note', 'propose_edit'):
            kind = 'used'
        elif set(c['ids']) & cited or set(c['paths']) & edited:
            kind = 'used'
        elif c['name'] in ('shell', 'fetch_url') and i == last_shell and succeeded:
            kind = 'used'
        else:
            kind = 'unused'
        out.append(kind)
    return out


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--vault', required=True); ap.add_argument('--repeats', type=int, default=1)
    ap.add_argument('--label', required=True)
    ap.add_argument('--no-nav', action='store_true', help='without list_notes / grep_notes')
    args = ap.parse_args()
    config = RuntimeConfig.from_dict({'provider': 'openai-compatible', 'base_url': 'https://api.deepseek.com/v1',
                                      'key_env': 'DEEPSEEK_API_KEY', 'model': 'deepseek-flash', 'verifier': 'local', 'turn_timeout': 300})
    archive = args.vault != 'bench'
    caps = ('vault.search', 'vault.read', 'vault.apply') + (() if args.no_nav else ('vault.list', 'vault.grep'))
    rows = []
    for rep in range(args.repeats):
        with tempfile.TemporaryDirectory(prefix='integra-tooluse-') as tmp:
            root = Path(tmp)
            if archive:
                shutil.copytree(args.vault, root, dirs_exist_ok=True,
                                ignore=lambda d, names: [n for n in names if n.startswith('.') or (not n.endswith('.md') and not (Path(d) / n).is_dir())])
                note = root / 'Hermes Output/Transcriptions/International Communist Party - The Struggle Against Prostitution - 1921.md'
                note.write_text(note.read_text().replace('Kollontai', 'Kollontia', 1))
                tasks = GUI_TASKS
            else:
                for path, text in ab.NOTES.items(): (root / path).write_text(text)
                tasks = [(t[0], t[1], t[2]) for t in ab.TASKS]
            host, session = CachedHost(root), None
            for tid, prompt, general in tasks:
                keep = session if tid == 'follow-up' or (archive and tid in ('fill-summary',)) else None
                events = []
                if keep is None:
                    if session: session.close()
                    session = Session('s', str(root), config, host, events.append, capabilities=caps)
                else:
                    session.output = events.append
                session.general = general
                LOG.clear()
                session.run(tid, prompt)
                answer = next((e for e in reversed(events) if e['type'] == 'answer'), {})
                cited = {s['id'] for s in answer.get('sources') or []} if answer.get('supported') else set()
                edited = {e['proposal']['path'] for e in events if e['type'] == 'proposal'}
                for e in events:
                    if e['type'] == 'proposal': session.accept(e['proposal_id'])
                kinds = classify(LOG, cited, edited, bool(answer.get('supported')))
                for c, k in zip(LOG, kinds):
                    rows.append({'task': tid, 'repeat': rep, 'call': c['name'], 'args': json.dumps(c['args'])[:160],
                                 'chars': c['chars'], 'kind': k, 'turn_ok': bool(answer.get('supported'))})
                print(tid, 'answered' if answer.get('supported') else 'not answered', [f"{c['name']}:{k}" for c, k in zip(LOG, kinds)], flush=True)
            if session: session.close()
    out = ab.ROOT / 'bench' / 'results' / f'tooluse-{args.label}.jsonl'
    out.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    total = len(rows); chars = sum(r['chars'] for r in rows)
    print(f'\n{total} calls, {chars:,} characters of results')
    for kind in ('used', 'unused', 'repeated', 'failed'):
        sel = [r for r in rows if r['kind'] == kind]
        print(f"  {kind:9} {len(sel):3} calls ({len(sel) / max(total, 1):.0%})  {sum(r['chars'] for r in sel):>9,} chars ({sum(r['chars'] for r in sel) / max(chars, 1):.0%})")
    ok = [r for r in rows if r['turn_ok']]
    print(f"  in turns that ended with a verified answer: {sum(r['kind'] == 'unused' for r in ok)} of {len(ok)} calls unused")


if __name__ == '__main__':
    main()
