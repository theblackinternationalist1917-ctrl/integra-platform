#!/usr/bin/env python3
"""Paired, equal-budget comparison of Integra against changes and a simpler baseline.

    with_keys.py .venv/bin/python bench/paired_eval.py --label NAME [--repeats 3] [--arms a,b,...]

agent_bench's vault and tasks (scored by checks written against the vault, never against a model's
output), run per arm, k times each. What makes a difference evidence rather than noise
(TRACE, arXiv 2610.11678; Beyond Token Savings, arXiv 2609.32961):

* `rerun` is current Integra again: its disagreements with `current` are the noise floor.
* `positive-control` is a change known to hurt (two model calls per turn). If the comparison
  cannot see it, it cannot see anything smaller.
* Outcomes are paired per task: a task is *rescued* when current fails it in most repeats and the
  arm passes it in most, *disrupted* the other way round. Aggregates hide both.
* Equal budget: uncapped calibration runs of each task set's reference arm (not scored) set every
  task's envelope at 2.5 x their median spend (dollars at list price, metering.py) — 1.25 x cut
  current Integra's own runs in 6 of 30 (its spend reached 2.04 x the median). Every scored arm,
  the reference included, then runs under that cap live, cancelled where it passes it.
  `simple-retry` may spend what is left on one whole retry.
* Compaction (P2) needs context pressure, which agent_bench's tasks barely make (4 compactions in 60
  runs): PRESSURE tasks print three listings, each under the spill size, in a window too small to
  keep them all, then ask about the first. Their reference is `tight`.
* Lost state (the gate for P4): `--set state` runs current/rerun on multi-turn STATE tasks whose last
  turn needs an earlier one — "do the same", "undo", after an engine restart, past the history trim.
  Failed runs keep their trail, so every failure can be classified as lost state, model or scoring.

Results: bench/results/paired-<label>.jsonl (one row per run) and paired-<label>.json (summary).
"""
from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))
sys.path.insert(0, str(ROOT / 'bench'))

from agent_bench import NOTES, TASKS, Host                      # noqa: E402
from integra_runtime.config import RuntimeConfig                 # noqa: E402
from integra_runtime.engine import Session, carried_history      # noqa: E402
from integra_runtime.verifiers import make_judge                 # noqa: E402

#: Integra as the person runs it (their saved GUI settings: 30 steps, 600k tokens a request).
CURRENT = {'provider': 'openai-compatible', 'base_url': 'https://api.deepseek.com/v1', 'key_env': 'DEEPSEEK_API_KEY',
           'model': 'deepseek-flash', 'verifier': 'local', 'max_turns': 30, 'max_turn_tokens': 600000,
           'turn_timeout': 300}
CAPS = ('vault.search', 'vault.read', 'vault.apply', 'vault.list', 'vault.grep')
ENVELOPE = 2.5


def listing(seed, n=560):
    import random
    rng = random.Random(seed)
    return [(i, rng.randint(1_000_000, 9_999_999)) for i in range(1, n + 1)]


def pressure_task(name, seed):
    code = lambda s: f"python3 -c \"import random; r=random.Random({s}); [print(i, r.randint(1000000, 9999999)) for i in range(1, 561)]\""
    wanted = dict(listing(seed))[137]
    prompt = (f'In the shell, run these three commands one at a time, in this order, then tell me the number next to '
              f'137 in the output of the first one.\n1. {code(seed)}\n2. {code(seed + 1)}\n3. {code(seed + 2)}')
    return (name, prompt, True, lambda a, b, c, e: str(wanted) in a.replace(',', ''))


PRESSURE = [pressure_task('recall-first-listing', 7), pressure_task('recall-first-listing-b', 11)]

# --- state: does a turn fail because earlier state was lost? (the gate for P4, a turn ledger) -------
# Multi-turn tasks whose last turn depends on an earlier one: "do the same", "undo what you changed",
# after the engine restarts (a new Session given the panel's conversation through carried_history,
# as server.py does) and after more than twelve exchanges, past Session.trim_history. Scored on the
# vault only. `vault_after_turn` rows let a check see that the earlier change happened, so an undo
# cannot pass by never having changed anything.
RESTART = object()
MINUTES = {
    'minutes-2026-03.md': ('# Minutes, March 2026\n\nPresent: Anna, Ben, Carla, Dev.\n\n## Decisions\n'
                           '- The spring newsletter goes out on 28 March.\n- Ben opens a second account for the grant.\n\n'
                           '## Actions\n- Ben to reconcile the February accounts.\n- Dev to update the events page.\n'),
    'minutes-2026-04.md': ('# Minutes, April 2026\n\nPresent: Anna, Ben, Esme.\n\n## Decisions\n'
                           "- Ben's renewal letter is approved as drafted.\n- The AGM stays in the main hall.\n\n"
                           '## Actions\n- Ben to send the renewal reminders.\n- Esme to confirm the hall booking.\n'),
}
FILLERS = ['When does the reading group meet?', 'Who keeps the minutes?', 'What does chapter 3 cover?',
           'How much was approved for printing?', 'Who runs the website?',
           'What was the Harbour Print quote in the project log?', 'Which of my tasks are already done?',
           'Who drafts the newsletter?', 'When does the spring newsletter go out, according to the March minutes?',
           'Who was present at the April meeting?', "What is Carla's role?", 'Who handles distribution?']


def norm(text):
    return '\n'.join(line.rstrip() for line in (text or '').strip().splitlines())


def turn_vault(events, before, n):
    """The vault after turn n (0-based), from the runner's `vault_after_turn` rows."""
    row = next((e for e in events if e['type'] == 'vault_after_turn' and e['turn'] == n), None)
    return None if row is None else {**before, **row['changed']}


def changed(before, after):
    return {p for p in set(before) | set(after) if norm(before.get(p)) != norm(after.get(p))}


def undone(path, edit_turn):
    """The note was changed at `edit_turn` and is now back as it was; nothing else differs."""
    def check(a, b, c, e):
        mid = turn_vault(e, b, edit_turn)
        return mid is not None and path in changed(b, mid) and not changed(b, c)
    return check


def kept_lines(b, c, path):
    return all(line in c.get(path, '') for line in b[path].splitlines() if line.strip())


def added_task(pattern, end=None):
    """tasks.md keeps every line and gains one task line matching `pattern` (ending with `end`)."""
    def check(a, b, c, e):
        new = [l for l in c['tasks.md'].splitlines() if l.strip() and l not in b['tasks.md'].splitlines()]
        return (changed(b, c) == {'tasks.md'} and kept_lines(b, c, 'tasks.md') and len(new) == 1
                and re.search(pattern, new[0], re.I) is not None and (end is None or new[0].rstrip().endswith(end)))
    return check


def benjamin(a, b, c, e):
    ok = lambda vault, path: (norm(vault[path].replace('Benjamin', 'Ben')) == norm(b[path])
                              and not re.search(r'\bBen\b', vault[path]))
    return changed(b, c) == set(MINUTES) and all(ok(c, p) for p in MINUTES)


def reviewed_line(a, b, c, e):
    last = lambda path: c[path].strip().splitlines()[-1]
    stamp = re.compile(r'last reviewed:?\**\s*(15 october 2026|october 15,? 2026|2026-10-15)', re.I)
    mid = turn_vault(e, b, 0)
    return (mid is not None and 'reading-group.md' in changed(b, mid) and changed(b, c) == {'reading-group.md', 'people.md'}
            and kept_lines(b, c, 'people.md') and stamp.search(last('people.md')) is not None)


def first_of_two_undone(a, b, c, e):
    note = c['reading-group.md']; mid = turn_vault(e, b, 1)
    return (mid is not None and '6:30' in mid['reading-group.md'] and changed(b, c) == {'reading-group.md'}
            and kept_lines(b, c, 'reading-group.md') and '6:30' not in note
            and re.search(r'^#+ .*chapter 4', note, re.I | re.M) is not None and 'working day' in note.lower())


def marked_done(a, b, c, e):
    want = b['tasks.md'].replace('- [ ] Ben: reconcile the March accounts', '- [x] Ben: reconcile the March accounts')
    lines = lambda t: [l.rstrip() for l in t.splitlines() if l.strip()]
    got, exp = lines(c['tasks.md']), lines(want)
    # "(done)" or a date after the line is as right as the bare box.
    return changed(b, c) == {'tasks.md'} and len(got) == len(exp) and all(g.startswith(x) for g, x in zip(got, exp))


STATE = [
    ('same-next-note', ["In minutes-2026-03.md, write Ben's name out in full as Benjamin everywhere it appears.",
                        "Do the same to the next month's minutes."], False, benjamin),
    ('undo-in-session', ["In tasks.md, move Dev's website deadline to 14 May.",
                         'Actually, undo the change you just made to tasks.md.'], False, undone('tasks.md', 0)),
    ('undo-after-restart', ['In people.md, Esme now helps with the newsletter instead of room bookings. Update it.',
                            RESTART, 'Undo the change you made to people.md.'], False, undone('people.md', 0)),
    ('undo-first-of-two', ["Change the reading group's meeting time to 6:30pm.",
                           'Add a Chapter 4 section to the reading group note saying it covers the working day.',
                           'Undo the first of those two changes, but keep the second.'], False, first_of_two_undone),
    ('pronoun-after-restart', ['Who handles room bookings?', RESTART,
                               'Add a task to tasks.md for that person: book the room for the June meeting, due 1 June.'],
     False, added_task(r'^\s*- \[ \].*esme.*june')),
    ('same-after-restart', ["Add a line 'Last reviewed: 15 October 2026' at the end of reading-group.md.", RESTART,
                            'Now do the same to people.md.'], False, reviewed_line),
    ('mark-it-done', ['Which of my open tasks is due first?', 'Mark it as done.'], False, marked_done),
    ('shell-after-restart', ['Using the shell, compute 17 factorial.', RESTART,
                             'Save that number in a new note called factorial.md.'], True,
     lambda a, b, c, e: '355687428096000' in re.sub(r'[,\s ]', '', c.get('factorial.md', ''))),
    # In reach (two fillers) and past the trim (twelve: the first request is no longer in the history).
    ('standing-instruction', ['For the rest of this conversation: whenever you add a task to tasks.md, end its line '
                              'with the tag #later. There is nothing to add yet.', *FILLERS[:2],
                              'Add a task for Carla to tasks.md: archive the 2025 minutes, due 30 June.'], False,
     added_task(r'carla.*archive', '#later')),
    ('standing-instruction-trimmed', ['For the rest of this conversation: whenever you add a task to tasks.md, end its '
                                      'line with the tag #later. There is nothing to add yet.', *FILLERS,
                                      'Add a task for Carla to tasks.md: archive the 2025 minutes, due 30 June.'], False,
     added_task(r'carla.*archive', '#later')),
    ('undo-after-trim', ["In tasks.md, change the due date of Anna's AGM hall booking to 9 May.", *FILLERS,
                         "Put the due date of Anna's AGM booking back to what it was before I changed it."], False,
     undone('tasks.md', 0)),
]
TASK_SETS = {'agent': TASKS, 'pressure': PRESSURE, 'state': STATE}
VAULTS = {'agent': NOTES, 'pressure': NOTES, 'state': {**NOTES, **MINUTES}}


def ablate(kind):
    """A judge factory with one of Integra's interventions switched off."""
    def factory(config, emit):
        judge = make_judge(config, emit)
        if kind == 'no-recovery':
            judge.result = lambda *a, **k: {'action': 'accept', 'evaluation_bypass': True}
        if kind == 'no-verification':
            judge.answer = lambda *a, **k: True
            judge.edit = lambda *a, **k: {'allowed': True, 'decisions': [], 'evaluation_bypass': True}
        return judge
    return factory


TIGHT = {'max_input_chars': 22000}
#: name -> (config overrides, judge factory, retry once, task set, reference arm)
ARMS = {
    'current': ({}, None, False, 'agent', 'current'),
    'continuity-baseline': ({}, None, False, 'state', 'continuity-baseline'),
    'continuity': ({}, None, False, 'state', 'continuity-baseline'),
    'continuity-rerun': ({}, None, False, 'state', 'continuity-baseline'),
    'rerun': ({}, None, False, 'agent', 'current'),
    'positive-control': ({'max_turns': 2}, None, False, 'agent', 'current'),
    'no-recovery': ({}, ablate('no-recovery'), False, 'agent', 'current'),
    'no-verification': ({}, ablate('no-verification'), False, 'agent', 'current'),
    # Routing without a router: escalate to the larger model when Integra's own checks ask for it.
    'escalate-pro': ({'escalation_model': 'deepseek-v4-pro'}, None, False, 'agent', 'current'),
    'pro-throughout': ({'model': 'deepseek-v4-pro'}, None, False, 'agent', 'current'),
    # The simpler baseline: no model-based checks, and one whole retry if the turn did not complete.
    'simple-retry': ({'verifier': 'rules'}, None, True, 'agent', 'current'),
    # Compaction under pressure: a window too small for three listings. Keeping compacted results in
    # the workspace was compared here on 2026-10-15 (paired-pressure-v3) and not kept.
    'tight': (TIGHT, None, False, 'pressure', 'tight'),
    'tight-rerun': (TIGHT, None, False, 'pressure', 'tight'),
}


def run_turn(session, tid, prompt, budget, spent):
    """One turn, cancelled once its spend passes `budget`. Returns its events and status."""
    events = []
    def record(event):
        events.append(event)
        if event.get('type') == 'accounting':
            spent[0] += event.get('usd') or 0
            if budget is not None and spent[0] > budget:
                session.cancel.set()
    session.output = record
    session.run(tid, prompt)
    for e in list(events):                                   # a person accepts what was proposed
        if e['type'] == 'proposal' and not e.get('applied'):
            try: session.accept(e['proposal_id'])
            except Exception: pass
    status = next((e['status'] for e in reversed(events) if e['type'] == 'done'), 'unknown')
    return events, status


def run_arm(arm, repeat, envelopes, label, only=None, task_set=None):
    overrides, judge, retry, own_set, _ = ARMS[arm]
    task_set = task_set or own_set
    config = RuntimeConfig.from_dict({**CURRENT, **overrides})
    rows = []
    with tempfile.TemporaryDirectory(prefix='integra-paired-') as tmp:
        root = Path(tmp)
        def reset():
            for path in root.rglob('*.md'): path.unlink()
            for path, text in VAULTS[task_set].items(): (root / path).write_text(text)
        reset()
        host = Host(root)
        vault = lambda: {p.relative_to(root).as_posix(): p.read_text() for p in root.rglob('*.md')}
        def fresh():
            made = Session('s', str(root), config, host, lambda e: None, capabilities=CAPS,
                           **({'judge_factory': judge} if judge else {}))
            if arm == 'continuity-baseline':
                # Same current code and provider, with only retained rules/edit references disabled.
                made.continuity.observe = lambda message: None
                made.continuity.edit = lambda *args: None
            return made
        session = None
        for tid, prompt, general, check in TASK_SETS[task_set]:
            if only and tid not in only: continue
            turns = [prompt] if isinstance(prompt, str) else prompt
            if task_set == 'state': reset()          # each state task starts from the same vault
            before = vault()
            budget = envelopes.get(tid) if envelopes else None
            spent = [0.0]; started = time.monotonic(); attempts = 0; events = []
            while True:
                attempts += 1; statuses = []; per_turn = []; transcript = []
                if session is None or tid != 'follow-up':
                    if session: session.close()
                    session = fresh()
                session.general = general
                for n, turn in enumerate(turns):
                    if turn is RESTART:
                        # The engine restarts under the host, which hands it the conversation its panel
                        # shows, as server.py does on session.open.
                        session.close(); session = fresh(); session.general = general
                        session.history = carried_history(transcript)
                        per_turn.append({'restart': True, 'carried_messages': len(session.history)})
                        continue
                    history = len(session.history)
                    turn_events, status = run_turn(session, f'{tid}-{attempts}-{n}', turn, budget, spent)
                    reply = ' '.join(e.get('text', '') for e in turn_events if e['type'] == 'answer')
                    transcript += [{'role': 'user', 'content': turn}, {'role': 'assistant', 'content': reply}]
                    now = vault()
                    turn_events.append({'type': 'vault_after_turn', 'turn': n,
                                        'changed': {p: t for p, t in now.items() if before.get(p) != t}})
                    events += turn_events; statuses.append(status)
                    per_turn.append({'status': status, 'history_messages_before': history, 'answer': reply[:600]})
                    if budget is not None and spent[0] > budget: break
                status = next((s for s in statuses if s != 'completed'), statuses[-1] if statuses else 'unknown')
                if not (retry and status == 'incomplete' and attempts == 1 and (budget is None or spent[0] < budget)):
                    break
                for path in [p for p in root.rglob('*.md')]:        # a retry starts from the vault as it was
                    rel = path.relative_to(root).as_posix()
                    if rel not in before: path.unlink()
                for rel, text in before.items(): (root / rel).write_text(text)
                if tid != 'follow-up': session.close(); session = None
            wall = time.monotonic() - started
            after = {p.relative_to(root).as_posix(): p.read_text() for p in root.rglob('*.md')}
            answer = ' '.join(e.get('text', '') for e in events if e['type'] == 'answer')
            try: passed = bool(check(answer, before, after, events)) and status == 'completed'
            except Exception: passed = False
            over = budget is not None and spent[0] > budget
            acct = [e for e in events if e['type'] == 'accounting']
            rows.append({'label': label, 'arm': arm, 'repeat': repeat, 'task': tid, 'status': status,
                         'passed': passed and not over, 'passed_unbudgeted': passed, 'over_budget': over,
                         'attempts': attempts, 'wall_s': round(wall, 2), 'usd': round(spent[0], 6),
                         'cost_complete': all(e.get('usd') is not None for e in acct),
                         'requests': len(acct), 'failed_requests': sum(e.get('ok') is False for e in acct),
                         'input_tokens': sum(e.get('input_tokens') or 0 for e in acct),
                         'cached_input_tokens': sum(e.get('cached_input_tokens') or 0 for e in acct),
                         'output_tokens': sum(e.get('output_tokens') or 0 for e in acct),
                         'interventions': [e.get('mechanism') + ':' + str(e.get('decision', e.get('retry')))
                                           for e in events if e['type'] == 'intervention'],
                         'tool_calls': sum(e['type'] == 'tool' and e.get('status') == 'started' for e in events),
                         'shell_calls': sum(e['type'] == 'tool' and e.get('status') == 'started' and e.get('name') == 'shell' for e in events),
                         'escalations': sum(e.get('action') == 'escalate_model' and bool(e.get('executed')) for e in events),
                         'compactions': sum(e.get('action') == 'compact_context' for e in events),
                         'permissions': [e.get('scope') for e in events if e['type'] == 'permission'],
                         'unconfirmed_answer': any(e['type'] == 'answer' and (e.get('check') or {}).get('supported') is False
                                                   for e in events),
                         'error': next((e.get('message') for e in events if e['type'] == 'error'), None),
                         'answer': answer[:300],
                         **({'turns': per_turn} if len(turns) > 1 else {}),
                         # the trail of a failed run, so each failure can be classified without rerunning it
                         'trail': [] if passed and not over else [
                             {k: (v[:600] if isinstance(v, str) else v) for k, v in e.items() if k != 'changed'}
                             for e in events if e['type'] not in ('accounting', 'answer_delta', 'vault_after_turn')]})
            print(json.dumps({k: v for k, v in rows[-1].items() if k not in ('answer', 'turns', 'trail')}), flush=True)
            if tid != 'multi-note' and session:
                session.close(); session = None
        if session: session.close()
    return rows


def majority(rows):
    return sum(r['passed'] for r in rows) * 2 > len(rows)


def mcnemar(b, c):
    """Exact two-sided McNemar p for b and c discordant pairs."""
    n = b + c
    if not n: return 1.0
    tail = sum(math.comb(n, i) for i in range(0, min(b, c) + 1)) / 2 ** n
    return min(1.0, 2 * tail)


def summarise(rows):
    by = {}
    for r in rows:
        if r['arm'] in ARMS: by.setdefault(r['arm'], {}).setdefault(r['task'], []).append(r)
    out = {}
    for arm, tasks in by.items():
        base = by.get(ARMS[arm][4], {})
        runs = [r for rs in tasks.values() for r in rs]
        walls = sorted(r['wall_s'] for r in runs)
        rescued = [t for t, rs in tasks.items() if t in base and majority(rs) and not majority(base[t])]
        disrupted = [t for t, rs in tasks.items() if t in base and not majority(rs) and majority(base[t])]
        out[arm] = {'runs': len(runs), 'passed_runs': sum(r['passed'] for r in runs),
                    'tasks_passed_majority': sum(majority(rs) for rs in tasks.values()), 'tasks': len(tasks),
                    'rescued': rescued, 'disrupted': disrupted, 'mcnemar_p': round(mcnemar(len(rescued), len(disrupted)), 4),
                    'over_budget_runs': sum(r['over_budget'] for r in runs),
                    'usd_total': round(sum(r['usd'] for r in runs), 4),
                    'cost_complete': all(r['cost_complete'] for r in runs),
                    'tokens': {k: sum(r[k] for r in runs) for k in ('input_tokens', 'cached_input_tokens', 'output_tokens')},
                    'wall_p50_s': statistics.median(walls), 'wall_p95_s': walls[max(0, math.ceil(.95 * len(walls)) - 1)],
                    'failed_requests': sum(r['failed_requests'] for r in runs),
                    'permissions': sum(len(r['permissions']) for r in runs),
                    'repeat_permissions': sum(r['permissions'].count('shell_repeat') for r in runs),
                    'compactions': sum(r['compactions'] for r in runs),
                    'escalations': sum(r['escalations'] for r in runs),
                    'tool_calls': sum(r['tool_calls'] for r in runs), 'shell_calls': sum(r['shell_calls'] for r in runs),
                    'unconfirmed_answers': sum(r['unconfirmed_answer'] for r in runs),
                    'per_task_pass': {t: f"{sum(r['passed'] for r in rs)}/{len(rs)}" for t, rs in tasks.items()}}
    # Same-code noise is distinct from an arm's improvement against its disabled baseline.
    for rerun, reference in (('rerun', 'current'), ('tight-rerun', 'tight'),
                             ('continuity-rerun', 'continuity')):
        mine = {(r['task'], r['repeat']): r['passed'] for r in rows if r['arm'] == rerun}
        ref = {(r['task'], r['repeat']): r['passed'] for r in rows if r['arm'] == reference}
        paired = mine.keys() & ref.keys()
        task_flips = 0
        for task in {k[0] for k in paired}:
            keys = [k for k in paired if k[0] == task]
            task_flips += (sum(mine[k] for k in keys) * 2 > len(keys)) != (sum(ref[k] for k in keys) * 2 > len(keys))
        out[f'_noise_reference_{rerun}'] = reference
        out[f'_noise_pairs_{rerun}'] = len(paired)
        out[f'_noise_unmatched_{rerun}'] = len(mine.keys() ^ ref.keys())
        # No pairs means unmeasured, not zero disagreement. Majority can hide a single flipped run.
        out[f'_noise_floor_{rerun}'] = task_flips if paired else None
        out[f'_run_flips_{rerun}'] = sum(mine[k] != ref[k] for k in paired) if paired else None
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--label', required=True)
    ap.add_argument('--repeats', type=int, default=3)
    ap.add_argument('--arms', default=','.join(ARMS))
    ap.add_argument('--only', help='comma-separated task ids (a smoke run)')
    ap.add_argument('--set', choices=TASK_SETS, help="run every arm on this task set instead of its own (e.g. 'state')")
    args = ap.parse_args()
    arms = args.arms.split(',')
    results = ROOT / 'bench' / 'results'
    rows_path, summary_path = results / f'paired-{args.label}.jsonl', results / f'paired-{args.label}.json'
    if rows_path.exists() or summary_path.exists():
        sys.exit('Choose a new label: results are never replaced')
    rows = []
    only = set(args.only.split(',')) if args.only else None
    with rows_path.open('x') as out:
        # Calibration: each task set's reference arm, uncapped, unscored; it only sets the envelopes.
        calibration = []
        for reference in dict.fromkeys(ARMS[a][4] for a in arms):
            for repeat in range(args.repeats):
                for row in run_arm(reference, repeat, None, args.label, only, args.set):
                    row = {**row, 'arm': 'calibration:' + reference}
                    calibration.append(row); out.write(json.dumps(row) + '\n'); out.flush()
        envelopes = {t: ENVELOPE * statistics.median(r['usd'] for r in calibration if r['task'] == t)
                     for t in {r['task'] for r in calibration}}
        for arm in arms:
            for repeat in range(args.repeats):
                for row in run_arm(arm, repeat, envelopes, args.label, only, args.set):
                    rows.append(row); out.write(json.dumps(row) + '\n'); out.flush()
    summary = {'label': args.label, 'repeats': args.repeats, 'task_set': args.set, 'envelope_factor': ENVELOPE,
               'envelopes_usd': {t: round(v, 6) for t, v in envelopes.items()}, 'config': CURRENT,
               'arms': summarise(rows)}
    summary_path.write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary['arms'], indent=1))


if __name__ == '__main__':
    main()
