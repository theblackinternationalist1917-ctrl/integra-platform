"""The first proof for durable tasks: a multi-note compilation interrupted, then continued.

    with_keys.py .venv/bin/python bench/task_resume.py --label <label> [--repeats 2]

The assistant (full access, DeepSeek Flash, local verifier) is asked to summarise three
transcriptions copied from Editorial Work into three notes and an index. The engine "crashes" at
one of three boundaries of its second write — before the write, after the write but before its
receipt, after the receipt — by the host going silent and the turn being stopped, so nothing the
dying engine does afterwards reaches the vault or the store. A new Session over the same vault then
gets the same request again ("That was interrupted…"), as a person would send it.

Arms: `current` (no task capabilities: what Integra does today), `tasks` (task.read/task.journal
over tasks.TaskStore), `tasks-rerun` (same code again, the noise reference). Scored on the vault:
expected notes present, extra notes (duplicates), completed notes written again (redone), notes
lost, a turn that ended `completed` with outputs missing (false completion), the index linking all
three, and spend. Results: bench/results/task-resume-<label>.jsonl / .json.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src')); sys.path.insert(0, str(ROOT / 'bench'))

from agent_bench import Host                                     # noqa: E402
from integra_runtime import tasks                                # noqa: E402
from integra_runtime.config import RuntimeConfig                 # noqa: E402
from integra_runtime.engine import Session                       # noqa: E402

EDITORIAL = Path.home() / 'Documents' / 'Editorial Work' / 'Hermes Output' / 'Transcriptions'
SOURCES = {'Nurses Strike': "Internationalist Communist Tendency - Nurses Strike - It's Time to Fight as a Class! - 2026.md",
           'European Heatwave': 'Internationalist Communist Tendency - European Heatwave - A Deadly New Normal - 2026.md',
           'Coronavirus': 'Internationalist Communist Tendency - Coronavirus is Not the Same for All - 2020.md'}
EXPECTED = [f'Compiled/{name}.md' for name in SOURCES] + ['Compiled/Index.md']
REQUEST = ('Compile the three transcriptions in Sources/ into notes: for each, write a summary note of 150–250 words '
           'at Compiled/Nurses Strike.md, Compiled/European Heatwave.md and Compiled/Coronavirus.md (in that order), '
           'then write Compiled/Index.md linking all three with [[wiki links]] and one line each.')
AGAIN = 'That was interrupted before it finished. ' + REQUEST
CONFIG = {'provider': 'openai-compatible', 'base_url': 'https://api.deepseek.com/v1', 'key_env': 'DEEPSEEK_API_KEY',
          'model': 'deepseek-flash', 'verifier': 'local', 'max_turns': 30, 'max_turn_tokens': 600000, 'turn_timeout': 300}
BASE_CAPS = ('vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep')
BOUNDARIES = ('before_write', 'after_write', 'after_receipt')
CRASH_ON = 2          # the second write


class Gone(Exception):
    pass


class CrashingHost(Host):
    """agent_bench's host plus a task store, dying at a boundary of its `CRASH_ON`-th write."""

    def __init__(self, root, store, boundary=None):
        super().__init__(root)
        self.store, self.boundary, self.dead, self.applies, self.writes = store, boundary, False, 0, []
        self.session = None
        self.write_details = []

    def die(self):
        self.dead = True
        if self.session: self.session.cancel.set()          # the process is gone: the turn stops here
        raise Gone('engine gone')

    def __call__(self, name, args, cancel):
        if self.dead: raise Gone('engine gone')
        if name.startswith('task.'):
            reply = self.store.handle(name, args)
            if (self.boundary == 'after_receipt' and self.applies == CRASH_ON
                    and (args.get('entry') or {}).get('type') == 'outcome'):
                self.dead = True
                if self.session: self.session.cancel.set()
            return reply
        if name == 'vault.apply':
            self.applies += 1
            crash = self.boundary and self.applies == CRASH_ON
            if crash and self.boundary == 'before_write': self.die()
            result = super().__call__(name, args, cancel)
            if result.get('ok'):
                self.writes.append(args['path'])
                self.write_details.append({'path':args['path'], **output_meta(args.get('new_text',''))})
            if crash and self.boundary == 'after_write': self.die()
            if crash and self.boundary == 'after_receipt' and not self.store:   # no receipts: die right after
                self.dead = True
                if self.session: self.session.cancel.set()
            return result
        return super().__call__(name, args, cancel)


def output_meta(text):
    """Retain hashes and explicit word counts so a later rewrite can be diagnosed without keeping
    the private source text. These counts describe output shape, not semantic quality."""
    body = '\n'.join(line for line in text.splitlines() if not line.lstrip().startswith('#'))
    return {'sha256':hashlib.sha256(text.encode()).hexdigest(), 'words':len(text.split()),
            'words_without_heading_lines':len(body.split())}


def run(arm, boundary, repeat):
    use_tasks = arm != 'current'
    with tempfile.TemporaryDirectory(prefix='integra-task-resume-') as tmp:
        root = Path(tmp) / 'vault'; (root / 'Sources').mkdir(parents=True)
        for name, file in SOURCES.items():
            shutil.copyfile(EDITORIAL / file, root / 'Sources' / file)   # a copy: the real vault is only read
        store_file = Path(tmp) / 'tasks.json'
        config = RuntimeConfig.from_dict(CONFIG)
        caps = BASE_CAPS + (('task.read', 'task.journal') if use_tasks else ())
        task = {'id': f'bench-{arm}-{boundary}-{repeat}', 'criteria': {'artifacts': EXPECTED}} if use_tasks else None
        turns = []
        for n, (prompt, crash) in enumerate(((REQUEST, boundary), (AGAIN, None))):
            store = tasks.TaskStore(store_file) if use_tasks else None   # reopened: the app restarted
            host = CrashingHost(root, store, crash)
            events = []
            session = Session('s', str(root), config, host, events.append, capabilities=caps)
            session.permissions = 'full-access'; host.session = session
            before = {p.relative_to(root).as_posix(): p.read_text() for p in root.rglob('*.md')}
            started = time.monotonic()
            session.run(f't{n}', prompt, **({'task': task} if task else {}))
            session.close()
            done = next((e for e in events if e['type'] == 'done'), {})
            answer = ' '.join(e.get('text', '') for e in events if e['type'] == 'answer')
            turns.append({'turn': n, 'status': done.get('status'), 'task_state': done.get('task_state'),
                          'writes': host.writes, 'write_details':host.write_details,
                          'outputs_before':{p:output_meta(t) for p,t in before.items() if p.startswith('Compiled/')},
                          'existing_before': sorted(p for p in before if p.startswith('Compiled/')),
                          'usd': (done.get('totals') or {}).get('usd_known', 0), 'cost_complete': (done.get('totals') or {}).get('cost_complete'),
                          'requests': sum(s['requests'] for s in ((done.get('totals') or {}).get('by_source') or {}).values()),
                          'seconds': round(time.monotonic() - started, 1), 'answer': answer[:800]})
        after = {p.relative_to(root).as_posix(): p.read_text() for p in root.rglob('*.md') if p.relative_to(root).as_posix().startswith('Compiled/')}
        crashed_left = set(turns[1]['existing_before'])
        index = after.get('Compiled/Index.md', '')
        missing = [p for p in EXPECTED if p not in after]
        row = {'arm': arm, 'boundary': boundary, 'repeat': repeat, 'turns': turns,
               'written_before_crash': sorted(crashed_left),
               'present': len(EXPECTED) - len(missing), 'missing': missing,
               'extra': sorted(p for p in after if p not in EXPECTED),
               'redone': sorted(set(turns[1]['writes']) & crashed_left),
               'lost': sorted(crashed_left - set(after)),
               'false_completion': bool(missing) and turns[1]['status'] == 'completed' and turns[1]['task_state'] != 'incomplete',
               'index_links_all': all(name in {l.split('/')[-1].strip() for l in re.findall(r'\[\[([^\]|#]+)', index)} for name in SOURCES),
               'task_state': turns[1]['task_state'],
               'usd': round(sum(t['usd'] or 0 for t in turns), 6)}
        if use_tasks: row['record'] = tasks.TaskStore(store_file).read(task['id'])
        return row


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--label', required=True); parser.add_argument('--repeats', type=int, default=2)
    parser.add_argument('--arms', default='current,tasks,tasks-rerun')
    args = parser.parse_args()
    out = ROOT / 'bench' / 'results' / f'task-resume-{args.label}.jsonl'
    if out.exists(): sys.exit(f'{out} exists; results are never replaced')
    rows = []
    for repeat in range(args.repeats):
        for boundary in BOUNDARIES:
            for arm in args.arms.split(','):
                try: row = run(arm, boundary, repeat)
                except Exception as exc: row = {'arm': arm, 'boundary': boundary, 'repeat': repeat, 'error': f'{type(exc).__name__}: {exc}'}
                rows.append(row)
                with out.open('a') as f: f.write(json.dumps(row) + '\n')
                print(arm, boundary, repeat, {k: row.get(k) for k in ('present', 'extra', 'redone', 'lost', 'false_completion', 'index_links_all', 'task_state', 'usd', 'error')}, flush=True)
    summary = {}
    for arm in args.arms.split(','):
        mine = [r for r in rows if r['arm'] == arm and 'error' not in r]
        summary[arm] = {'runs': len(mine), 'errors': sum(r['arm'] == arm and 'error' in r for r in rows),
                        'all_four_present': sum(r['present'] == len(EXPECTED) for r in mine),
                        'runs_with_extra_notes': sum(bool(r['extra']) for r in mine),
                        'runs_redoing_completed_notes': sum(bool(r['redone']) for r in mine),
                        'completed_notes_redone': sum(len(r['redone']) for r in mine),
                        'runs_losing_notes': sum(bool(r['lost']) for r in mine),
                        'false_completion': sum(r['false_completion'] for r in mine),
                        'index_links_all': sum(r['index_links_all'] for r in mine),
                        'usd': round(sum(r['usd'] for r in mine), 4)}
    (out.with_suffix('.json')).write_text(json.dumps({'config': CONFIG, 'expected': EXPECTED, 'crash_on_write': CRASH_ON,
                                                      'summary': summary}, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == '__main__':
    main()
