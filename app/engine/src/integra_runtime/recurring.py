"""Recurring workflows: one logical run per slot, deduplicated catch-up, no output-trigger loops.

Increment 7's record (`docs/REMAINING_WORKFLOWS_2026-10-16.md`) asks for *persistent logical run
IDs/checkpoints/outputs*, *changed-input dependency selection and full refresh*, *deduplicated
retry/catch-up* and *no output-trigger loops*. This module is the identity half of that: it decides
which run a moment belongs to, whether that run already happened, and what a repeat of it owes.

The rules it encodes, each of which is a way a scheduler goes wrong:

- **A slot is the identity.** A run's id is derived from its definition and the window the moment
  falls in, never from the moment itself, so a retry twenty minutes later is the *same* run rather
  than a second one.
- **A repeat with unchanged inputs owes nothing.** The same slot asked again with the same input
  revisions answers `unchanged` and spends no call; that is what makes catch-up after downtime safe.
- **A repeat with changed inputs is a refresh, and it names what changed.** Only the inputs whose
  revision moved are listed, so a caller refreshes the part that moved instead of the whole set.
- **A refresh over a *different set* of inputs is the whole set, and says why.** "Only changed
  inputs" is not always enough: a source that was never read, or one that is gone, can change a
  synthesis across notes whose own revisions did not move. So the scope is `partial` only when the
  set is the same as the last run's, and `full` when the set itself moved — with the added and
  dropped paths named beside the revisions that moved, rather than all three conflated into one
  list.
- **A full refresh can be asked for, and is the only way back from an unchanged reading.** Nothing
  the ledger can see tells it that a changed taxonomy or a new source has made an old synthesis
  wrong, so `begin(..., full=True)` rebuilds the outputs from inputs that look unchanged — the
  person's own switch over the ledger's arithmetic.
- **A failed run is retried, not duplicated.** `attempts` counts, the run id stays the same.
- **Progress is checkpointed and a resumed attempt reads it.** A long run records where it got to
  (`checkpoint`), which is kept on the run record rather than in the writer's memory; a checkpoint
  is evidence of life as well as of progress, so it refreshes the same clock `heartbeat` writes
  instead of adding a second stamp a sweep would have to know about. A retry of the slot carries the
  interrupted attempt's checkpoints forward — the case the feature exists for is the one where the
  writer died, and a `begin` that dropped them would lose exactly that progress.
- **A run still in flight refuses a second begin.** Two begun copies of one slot would both write.
- **An output cannot trigger its own workflow.** If an input path is a path some earlier run of
  the same definition wrote — **any** run, including one a refresh or a retry has since
  superseded — the run is refused and the offending paths are named: that is the output-trigger
  loop, and it is refused rather than detected after the fact. Provenance is therefore cumulative
  and lives beside the runs (`written`), not only in the run that happens to hold the slot now.

- **A ledger under pressure defers rather than overcommits.** A caller may pass a ceiling on the runs
  in flight across the whole ledger (`caps={'running': n}`) and the priority its own run deserves.
  At the ceiling a slot that *would* start is answered `deferred`, naming the count, the ceiling, the
  lowest-priority run in flight and its own priority — and nothing is recorded, so the slot is still
  owed rather than looking begun. A slot that owes nothing is still answered `unchanged` under a full
  ledger: the ceiling governs spending, not arithmetic.

- **A run whose writer is gone is reconciled, not left in flight.** A run is recorded `running` before
  the work starts, so a process that dies mid-run leaves a record that no `finish` will ever close:
  its own slot refuses a second begin *forever*, and it counts against every ceiling in the store, so
  one crash can defer every other workflow. `heartbeat` is how a live owner says it is still working;
  `reconcile` records a run whose last heartbeat is older than the window the caller passes as
  `failed`, with the silence measured in seconds, so the slot is owed again and answers `retry`.
  The window is the caller's, never this module's: `stale_after` is required, because only the host
  knows what a run of its own takes. Too short a window preempts a live run (its slot then begins
  twice); too long a one leaves the graph wedged for the difference. Two things it deliberately does
  not do: it never rewrites a run that already finished, and it records no usage — an interrupted run
  has no measured outcome, and a zero written for one would be a figure nobody took.

- **A cost ceiling names its own figures, and is summed over the window it covers.** `budget`
  carries one or more of `tokens`/`usd` plus a `window`; the ledger adds *those* keys out of each
  finished run's own `usage` in the window `at` falls in, and when the window's spend has reached a
  ceiling the slot answers `deferred` and nothing is recorded. It sums only the figures the caller
  named, so `usage` keeps the caller's own shape and nothing here guesses a key it cannot add. A
  finished run inside the window that recorded no usable figure for a capped key defers the slot
  too: a ceiling cannot be certified out of unmeasured spend, and the direction that matters is
  spending money the caller believed was bounded. That deferral ends when the window turns. A run
  still in flight is not in the sum — its spend is not known until it finishes, which is what the
  `running` ceiling is for. **Every finished attempt counts, not only the last one:** a refresh
  replaces the run record, so each attempt's figure is kept with the moment it started
  (`attempts_usage`) and counted in the window it was spent in — including while a replacement is
  running again — and an attempt a sweep recorded as interrupted contributes an *unknown*, so it
  defers its window rather than reading as free.

What this does not do: it schedules nothing and calls no model. It is the ledger a scheduler or a
host consults before it spends; the run itself is whatever work order or task the caller starts.
Priority is recorded and reported, not used to preempt: stopping a run someone else started is the
host's decision, not the ledger's.
A corrupt ledger raises rather than reading as "no runs yet" — an unreadable record must never look
like a fresh one.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import time

WINDOWS = {'hour': 3600, 'day': 86400, 'week': 604800}
STATES = ('running', 'completed', 'failed')
# How many progress marks one run keeps. A run that checkpoints every minute would otherwise grow
# its record without bound; the newest marks are the ones a resume reads.
KEEP_CHECKPOINTS = 20
from .ledger_lock import locked


class RecurringError(ValueError):
    """A recurring-workflow record that cannot be trusted, or a call that must not proceed."""


def slot(at, every, origin=0):
    """The logical slot `at` (epoch seconds) belongs to, as an ISO UTC stamp.

    `every` is one of `WINDOWS`; `origin` anchors the grid, so a weekly window starts on the weekday
    of `origin` rather than on an arbitrary epoch. Two moments inside one window give the same
    string, which is what makes a retry the same run.
    """
    if every not in WINDOWS:
        raise RecurringError(f'unknown window {every!r}; expected one of {", ".join(WINDOWS)}')
    width = WINDOWS[every]
    start = int(origin) + (int(at) - int(origin)) // width * width
    return time.strftime('%Y-%m-%dT%H:%MZ', time.gmtime(start))


def _slug(definition):
    """A stable file name for a definition.

    The digest is `sha256`, never `hash()`: `hash()` is salted per process, so the same workflow
    would land in a different file on every start and every record would read as empty.
    """
    text = str(definition or '').strip()
    if not text:
        raise RecurringError('a recurring workflow needs a definition name')
    clean = re.sub(r'[^A-Za-z0-9._-]+', '-', text).strip('-').lower() or 'workflow'
    return f'{clean}-{hashlib.sha256(text.encode("utf-8")).hexdigest()[:8]}'


def _digest(value):
    return hashlib.sha256(str(value).encode('utf-8')).hexdigest()[:16]


def _assert_attempt(run, attempt):
    """Fence delayed writers out of a replacement attempt of the same logical run.

    Omitted attempt means attempt 1 for older callers. It can never mutate a retry;
    callers continuing a run must echo `attempts` from their successful begin.
    """
    if (not isinstance(attempt, int) or isinstance(attempt, bool)
            or attempt != run['attempts']):
        raise RecurringError('stale or missing attempt: echo attempts from the admitted run')


def _refresh_reason(scope, added, removed, moved):
    """Why a refresh is as wide as it is, in the caller's own words.

    A refresh over the *same* set is the case "only changed inputs" was written for. A refresh
    over a *different* set is not: a source that was never read, or one that has gone, can change
    a synthesis across notes whose own revisions did not move. The wide scope is therefore owed
    and named, rather than left for the caller to infer from a list of paths that looks like any
    other list of paths.
    """
    if scope == 'partial':
        return ('Only ' + ', '.join(moved) + ' changed since the last run, so the outputs that do '
                'not depend on it can be kept as they are.')
    if added or removed:
        parts = []
        if added:
            parts.append('new since the last run: ' + ', '.join(added))
        if removed:
            parts.append('no longer among its inputs: ' + ', '.join(removed))
        return ('The inputs are not the set the last run read (' + '; '.join(parts) + '). A '
                'source that was never read, or one that is gone, can change a synthesis across '
                'notes whose own revisions did not move, so every output is rebuilt rather than '
                'the part that changed.')
    if moved:
        return ('A full refresh was asked for, so every output is rebuilt; ' + ', '.join(moved) +
                ' had also changed since the last run.')
    return ('A full refresh was asked for, so the outputs are rebuilt even though no input '
            'revision moved. Unchanged inputs are not a guarantee: a changed taxonomy or a new '
            'source can reach notes whose text did not move.')


def _last_seen(run, label):
    """The latest moment this run is known to have been alive, in epoch seconds.

    Two stamps say it: `started` and `heartbeat`. A stamp is usable only as a whole number —
    `None` is not a stamp, and a running record carrying neither is *not* a run that may be
    skipped: skipping it is exactly the silence that never ends, so it is refused by name. The
    later of the two is the evidence, because a heartbeat can only move forward; a record whose
    heartbeat sits behind its start is read at the start rather than at a clock pushed backwards.
    """
    stamps = [run[key] for key in ('started', 'heartbeat')
              if isinstance(run.get(key), int) and not isinstance(run.get(key), bool)]
    if not stamps:
        raise RecurringError(
            f'run {label!r} is recorded as running but carries no usable start or heartbeat '
            'stamp; it cannot be judged, so nothing was reconciled')
    return max(stamps)


def _cap(caps):
    """The number of runs in flight a caller will allow, or `None` when it set no ceiling.

    An unknown key is refused rather than ignored: a host that asked for a token ceiling and got a
    run anyway would be spending against a budget it believes is protected, and a cap silently
    dropped is worse than one refused.
    """
    if caps is None:
        return None
    if not isinstance(caps, dict):
        raise RecurringError('caps must be an object such as {"running": 2}')
    unknown = sorted(set(caps) - {'running'})
    if unknown:
        raise RecurringError(
            'the only ceiling `caps` carries is "running", a count of runs in flight; it does '
            'not know ' + ', '.join(repr(key) for key in unknown) + ' — a token or dollar '
            'ceiling is asked for in `budget`, which names the figures it can add up — and a cap '
            'dropped in silence is worse than one refused')
    value = caps.get('running')
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise RecurringError('caps["running"] must be a whole number of runs, at least one')
    return value


def _figure(value):
    """A spend figure the ledger can add up: a finite, non-negative number.

    `bool` is an int in Python and `float('nan')` passes every `<`/`>=` comparison, so a ceiling
    written naively admits a NaN as spend and then never sees it cross: the gate measured
    `usage={'tokens': nan}` admitted against a 100-token ceiling and the sum read NaN, which is
    never greater than the ceiling. Nonfinite and non-numeric values are therefore *unmeasured* —
    the deferral that keeps a ceiling honest — rather than counted as zero or as a figure.
    """
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value >= 0)


def _budget(value):
    """The cost ceiling a caller asks for, or `None` when it asked for none.

    A ceiling sums only the figures the caller *names* (`tokens`, `usd`) out of each run's own
    `usage`, so the ledger never has to guess what a host's usage shape means — the objection that
    kept this out of the ledger until now. An unknown key is refused for the same reason `_cap`
    refuses one: a ceiling silently dropped is spend the caller believes is protected.

    `window` is required and has no default. A ceiling without a period is either a lifetime budget
    this record was never asked to hold or one that resets at a moment nobody stated, and either
    would defer against a number no reader could check.
    """
    if value is None:
        return None
    if not isinstance(value, dict):
        raise RecurringError(
            'budget must be an object such as {"tokens": 20000, "window": "day"}')
    unknown = sorted(set(value) - {'tokens', 'usd', 'window'})
    if unknown:
        raise RecurringError(
            'a budget can only cap figures this ledger can add up; it does not know ' +
            ', '.join(repr(key) for key in unknown) + ', and a ceiling dropped in silence is '
            'worse than one refused')
    window = value.get('window')
    if window not in WINDOWS:
        raise RecurringError(
            'budget["window"] must be one of ' + ', '.join(WINDOWS) + ': a ceiling without a '
            'period is either a lifetime budget or one that resets at a moment nobody stated')
    caps = {key: value[key] for key in ('tokens', 'usd') if key in value}
    if not caps:
        raise RecurringError('a budget must cap at least one of "tokens" and "usd"')
    for key, amount in caps.items():
        if not _figure(amount):
            raise RecurringError(
                f'budget[{key!r}] must be a finite figure of zero or more; a ceiling no spend can '
                'ever reach bounds nothing')
    return dict(caps, window=window)


class RunLedger:
    """One JSON record per definition, holding every run the ledger has seen.

    `root` is a directory the host owns; nothing here touches the vault. The file is replaced
    atomically and every write happens under one process-wide lock, so two threads asking for the
    same slot cannot both be told they are `new`.
    """

    def __init__(self, root):
        self.root = Path(root)

    def path(self, definition):
        return self.root / f'{_slug(definition)}.json'

    def _read(self, definition):
        return self._read_file(self.path(definition), str(definition))

    def _read_file(self, path, label):
        """One record, validated before any field of it is read as permission to run.

        Keyed by path and labelled by the caller because the *whole ledger* is read when a ceiling
        is enforced: a neighbour's corrupt file must be named as itself, and there must be one
        reader for it rather than a second, laxer one that counts runs.
        """
        if not path.exists():
            return {'definition': label, 'runs': {}, 'written': []}
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError) as exc:
            raise RecurringError(
                f'the recurring record for {label!r} could not be read ({exc}); '
                'it is not an empty ledger, so nothing was started') from exc
        if not isinstance(data, dict) or not isinstance(data.get('runs'), dict):
            raise RecurringError(
                f'the recurring record for {label!r} is not a ledger; nothing was started')
        data.setdefault('written', [])
        if not isinstance(data['written'], list):
            raise RecurringError(
                f'the recurring record for {label!r} does not hold its written paths as a '
                'list; nothing was started')
        # A run is read as *permission to run again* unless it is checked, so every record is
        # validated here: an unknown state or a malformed field must not authorize work.
        for key, run in data['runs'].items():
            if not isinstance(run, dict):
                raise RecurringError(
                    f'run {key!r} of {label!r} is not a record; nothing was started')
            if run.get('state') not in STATES:
                raise RecurringError(
                    f'run {key!r} of {label!r} is recorded in state '
                    f'{run.get("state")!r}, which this ledger does not write; '
                    'nothing was started')
            if not isinstance(run.get('inputs'), dict):
                raise RecurringError(
                    f'run {key!r} of {label!r} does not hold its inputs as an object; '
                    'nothing was started')
            if not isinstance(run.get('outputs'), list):
                raise RecurringError(
                    f'run {key!r} of {label!r} does not hold its outputs as a list; '
                    'nothing was started')
            if 'checkpoints' in run:
                # A checkpoint is what a resume reads as *where the work got to*, so a malformed
                # one is not a record to skip past: it would resume a run from a stage nobody
                # recorded. Validated here with the rest, before any field authorizes work.
                marks = run.get('checkpoints')
                if not isinstance(marks, list) or not all(
                        isinstance(mark, dict)
                        and isinstance(mark.get('at'), int)
                        and not isinstance(mark.get('at'), bool) for mark in marks):
                    raise RecurringError(
                        f'run {key!r} of {label!r} does not hold its checkpoints as a list of '
                        'stamped records; a resume reads them as where the work got to, so '
                        'nothing was started')
                # Recover provenance from records written before checkpoints contributed
                # to `written`. Inspection remains read-only; the next mutation persists it.
                for mark in marks:
                    paths = mark.get('done', [])
                    if not isinstance(paths, list) or not all(
                            isinstance(p, str) and p.strip() for p in paths):
                        raise RecurringError('checkpoint done must contain path strings')
                    data['written'] = sorted(set(data['written']) | set(paths))
            if 'attempts_usage' in run and not isinstance(run.get('attempts_usage'), list):
                raise RecurringError(
                    f'run {key!r} of {label!r} does not hold its per-attempt usage as a list; '
                    'a ceiling cannot be summed over a record it cannot read, so nothing was '
                    'started')
            if not isinstance(run.get('attempts'), int) or isinstance(run.get('attempts'), bool):
                raise RecurringError(
                    f'run {key!r} of {label!r} does not record how often it was attempted; '
                    'nothing was started')
            if 'priority' in run and (not isinstance(run.get('priority'), int)
                                      or isinstance(run.get('priority'), bool)):
                raise RecurringError(
                    f'run {key!r} of {label!r} records a priority that is not a whole number; '
                    'nothing was started')
            if run.get('state') == 'running':
                _last_seen(run, f'{key!r} of {label!r}')  # refuses a run with no usable clock
            for stamp in ('started', 'heartbeat'):
                if run.get(stamp) is not None and (not isinstance(run.get(stamp), int)
                                                   or isinstance(run.get(stamp), bool)):
                    raise RecurringError(
                        f'run {key!r} of {label!r} records a {stamp} stamp that is not epoch '
                        'seconds; nothing was started')
        return data

    def in_flight(self):
        """Every run the ledger holds as `running`, across every definition it stores.

        A ceiling is a property of the machine, not of one workflow, so it is counted over the
        whole store: one definition deferring because another is busy is the point. Every file is
        read through `_read_file`, so a neighbour's corrupt record raises by name instead of
        under-counting — a filtered count would admit work against a ceiling that is already met.
        """
        runs = []
        for path in sorted(self.root.glob('*.json')):
            data = self._read_file(path, path.stem)
            runs.extend({'definition': data.get('definition') or path.stem, 'run_id': key,
                         'priority': int(run.get('priority') or 0)}
                        for key, run in data['runs'].items() if run.get('state') == 'running')
        return runs

    def _spend(self, data, at, keys, window, origin):
        """What this definition has already spent inside the budget window `at` falls in.

        Only the figures a cap names are added, and only out of runs that *finished*: a run in
        flight has not reported what it used, and inventing a zero for it is the direction that
        overspends. A finished run whose `usage` carries no usable figure for one of the capped keys
        is named as unmeasured rather than counted as nothing — a ceiling cannot be certified out of
        spend nobody measured. `usage` itself keeps whatever shape the caller passes it, because the
        caller named the keys to add.
        """
        current = slot(at, window, origin)
        spent = {key: 0 for key in keys}
        unmeasured = []
        for run_id, run in sorted(data['runs'].items()):
            started = run.get('started')
            entries = run.get('attempts_usage')
            if not isinstance(entries, list):
                entries = []
            if not entries and run.get('state') != 'running':
                # A record written before per-attempt accounting kept only its last figure.
                entries = [{'at': started if isinstance(started, int) else None,
                            'usage': run.get('usage')}]
            # Each attempt is counted in the window *it* started in, and a record that is running
            # again still carries the attempts that already finished: skipping those (the gate's
            # round-two finding) let a refresh hide spend it had already made.
            counted = [entry for entry in entries
                       if isinstance(entry, dict) and isinstance(entry.get('at'), int)
                       and not isinstance(entry.get('at'), bool)
                       and slot(entry['at'], window, origin) == current]
            if not counted:
                continue
            missing = any(not isinstance(entry.get('usage'), dict)
                          or any(not _figure(entry['usage'].get(key)) for key in keys)
                          for entry in counted)
            if missing:
                unmeasured.append(run_id)
                continue
            for entry in counted:
                for key in keys:
                    spent[key] += entry['usage'][key]
        return {'window': current, 'spent': spent, 'unmeasured': sorted(unmeasured)}

    def _cost_deferral(self, data, at, when, run_id, limit, origin, priority):
        """The `deferred` answer a cost ceiling owes, or `None` when the slot may start."""
        keys = [key for key in ('tokens', 'usd') if key in limit]
        reading = self._spend(data, at, keys, limit['window'], origin)
        over = [key for key in keys if reading['spent'][key] >= limit[key]]
        if not over and not reading['unmeasured']:
            return None
        if over:
            reason = (
                'This workflow has spent ' + ', '.join(
                    f'{reading["spent"][key]:g} {key}' for key in over) + ' in the ' +
                limit['window'] + ' that began ' + reading['window'] + ', so the ' +
                ', '.join(f'{limit[key]:g} {key}' for key in over) +
                ' budget it was given is used up. Nothing was written, so the slot is still owed, '
                'and the ceiling resets when this ' + limit['window'] + ' ends.')
        else:
            reason = (
                'The ' + limit['window'] + ' that began ' + reading['window'] + ' holds ' +
                ', '.join(reading['unmeasured']) + ', which recorded no ' + '/'.join(keys) +
                ' figure this budget could add up. Nothing was written and the slot is still '
                'owed: spending against a ceiling that unmeasured work may already have reached '
                'is the direction that matters. That deferral ends when the window turns.')
        return {'run_id': run_id, 'slot': when, 'status': 'deferred', 'attempts': 0,
                'changed': [], 'added': [], 'removed': [], 'scope': 'none', 'outputs': [],
                'priority': priority, 'spent': reading['spent'],
                'cap': {key: limit[key] for key in keys},
                'budget_window': reading['window'], 'unmeasured': reading['unmeasured'],
                'reason': reason}

    def _write(self, definition, data):
        self.root.mkdir(parents=True, exist_ok=True)
        path = self.path(definition)
        body = json.dumps(data, indent=1, sort_keys=True)
        handle, temp = tempfile.mkstemp(dir=str(self.root), prefix='.recurring-', suffix='.json')
        try:
            with os.fdopen(handle, 'w', encoding='utf-8') as out:
                out.write(body)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, path)
        except BaseException:
            try:
                os.unlink(temp)
            except OSError:
                pass
            raise

    def runs(self, definition):
        """Every run the ledger holds for this definition, oldest slot first."""
        data = self._read(definition)
        return sorted((dict(run, run_id=key) for key, run in data['runs'].items()),
                      key=lambda run: (run.get('slot') or '', run['run_id']))

    def begin(self, definition, at, every, inputs, origin=0, full=False, priority=0, caps=None,
              budget=None, occurrence=None):
        """Decide what this slot owes, and record that it has started.

        `inputs` maps a dependency's identity (a path, usually) to the revision it is at now. The
        return value's `status` is one of `new`, `retry`, `refresh`, `unchanged`, `refused` or
        `deferred`, and every non-`new` status carries the reason in its own words.

        `occurrence` optionally names a host's scheduled occurrence independently of `at`.
        It is stable through catch-up and retries, while `at` remains the accounting clock.
        Without it, the calendar window still supplies the identity. Mutating callers echo
        the admitted `attempts` as `attempt`; a delayed earlier attempt is refused.

        `caps` may carry a ceiling on the runs in flight across the whole ledger (`{'running': n}`)
        and `priority` says what this run is worth relative to others (higher runs first). At the
        ceiling a slot that would start answers `deferred` and **nothing is written**, so the slot
        is still owed; a slot that owes nothing still answers `unchanged`, because a ceiling governs
        spending and not arithmetic.

        `budget` may carry a *cost* ceiling — one or more of `tokens`/`usd` and the `window` it
        covers (`{'tokens': 20000, 'window': 'day'}`). Those figures are summed out of the finished
        runs of this definition whose start falls in the window `at` is in, and a slot whose window
        has reached the ceiling answers `deferred` with the spend, the ceiling and the window named,
        writing nothing. A finished run in that window with no usable figure for a capped key defers
        the slot as well, naming the run: unmeasured spend cannot certify a ceiling, and it is the
        direction that overspends. A run still in flight is not in the sum.

        `scope` says how much owes a re-read: `full` when the input set is not the one the last
        run read, when the run is new or a retry, or when `full=True`; `partial` when only
        revisions on a stable set moved; `none` when nothing is owed. `changed` is the union kept
        for callers that only ask what differs — `added` and `removed` name the set change, and
        whatever remains of `changed` once those are taken out is the revisions that moved. A new
        or dropped source is not a revision that moved, and only `added`/`removed` tell them
        apart; `changed` alone cannot.

        A `retry` also carries `resume`: the interrupted attempt's checkpoints, the stage it
        reached and which attempt recorded them, so a host can continue rather than repeat work
        already written. `resume` is `None` for every other status — a refresh is a new look at new
        inputs, and resuming a partial write across it would be a different run wearing this id.
        """
        if not isinstance(inputs, dict) or not all(isinstance(k, str) for k in inputs):
            raise RecurringError('inputs must map each dependency to the revision it is at')
        if not isinstance(priority, int) or isinstance(priority, bool):
            raise RecurringError('priority must be a whole number; higher runs first')
        ceiling = _cap(caps)
        limit = _budget(budget)
        when = slot(at, every, origin)
        if occurrence is not None and (not isinstance(occurrence, str)
                                       or not occurrence.strip() or len(occurrence) > 200):
            raise RecurringError('occurrence must be a non-empty identity of at most 200 characters')
        # The clock is for accounting; a host's scheduled occurrence is the retry identity.
        # They differ during catch-up, and several cron occurrences may fall in one hour.
        run_id = when if occurrence is None else f'occurrence:{occurrence}'
        fingerprints = {path: _digest(value) for path, value in sorted(inputs.items())}
        with locked(self.root):
            data = self._read(definition)
            runs = data['runs']
            # An output of this workflow is never an input to it: that is the loop, refused here.
            # `written` is cumulative, so a slot whose outputs were replaced by a later refresh
            # still refuses the path its earlier attempt wrote.
            written = sorted(set(data['written']) |
                             {out for run in runs.values() for out in run.get('outputs') or []})
            looped = sorted(set(fingerprints) & set(written))
            if looped:
                return {'run_id': run_id, 'slot': when, 'status': 'refused', 'attempts': 0,
                        'changed': [], 'added': [], 'removed': [], 'scope': 'none', 'reason':
                        'This workflow writes ' + ', '.join(looped) +
                        ', so it cannot be started by its own output. A workflow that reacts to '
                        'what it produces runs without end.'}
            previous = runs.get(run_id)
            if previous is not None and previous.get('state') == 'running':
                return {'run_id': run_id, 'slot': when, 'status': 'refused',
                        'attempts': previous.get('attempts', 1), 'changed': [], 'added': [],
                        'removed': [], 'scope': 'none', 'reason':
                        'That slot is already running. Wait for it to finish or record it as '
                        'failed before starting it again.'}
            added, removed = [], []
            if previous is not None and previous.get('state') == 'completed':
                was = previous.get('inputs') or {}
                moved = sorted(path for path, value in fingerprints.items()
                               if path in was and was[path] != value)
                added = sorted(path for path in fingerprints if path not in was)
                removed = sorted(path for path in was if path not in fingerprints)
                changed = moved + added + removed
                if not changed and not full:
                    return {'run_id': run_id, 'slot': when, 'status': 'unchanged',
                            'attempts': previous.get('attempts', 1), 'changed': [], 'added': [],
                            'removed': [], 'scope': 'none',
                            'outputs': list(previous.get('outputs') or []), 'reason':
                            'Nothing this workflow reads has changed since it last ran, so there '
                            'is nothing to refresh.'}
                status = 'refresh'
                scope = 'partial' if not added and not removed and not full else 'full'
                reason = _refresh_reason(scope, added, removed, moved)
            elif previous is not None:
                status, scope, reason = 'retry', 'full', ''
                changed = sorted(fingerprints)
            else:
                status, scope, reason = 'new', 'full', ''
                changed = sorted(fingerprints)
            if ceiling is not None:
                in_flight = self.in_flight()
                if len(in_flight) >= ceiling:
                    lowest = min(in_flight, key=lambda run: (run['priority'], run['run_id']))
                    return {'run_id': run_id, 'slot': when, 'status': 'deferred',
                            'attempts': 0, 'changed': [], 'added': [], 'removed': [],
                            'scope': 'none', 'outputs': [], 'priority': priority,
                            'in_flight': len(in_flight), 'ceiling': ceiling,
                            'reason': f'{len(in_flight)} runs are already in flight and this '
                            f'ledger admits at most {ceiling} at once, so {definition!r} has not '
                            f'started. The lowest-priority run in flight is '
                            f'{lowest["definition"]!r} at priority {lowest["priority"]}; this one '
                            f'asked for {priority}. Nothing was written, so the slot is still owed.'}
            if limit is not None:
                deferred = self._cost_deferral(data, at, when, run_id, limit, origin, priority)
                if deferred is not None:
                    return deferred
            attempts = int(previous.get('attempts', 0)) + 1 if previous else 1
            # Persist the union *before* the slot is replaced. A ledger written before `written`
            # existed keeps its outputs only on the run records, so replacing one would drop the
            # only record of a path this workflow wrote — the gate's second-round finding.
            data['written'] = written
            # Every attempt's figure is kept: a refresh replaces this record, and a ceiling that
            # read only the last one would be reset by refreshing (the gate's first finding).
            history = previous.get('attempts_usage') if previous is not None else None
            if not isinstance(history, list) or not history:
                history = ([] if previous is None or previous.get('usage') is None else
                           [{'at': previous.get('started'), 'usage': previous['usage']}])
            # Resume is valid only for the same inputs. Refreshes start fresh even when their
            # source revisions match: the user explicitly asked to rebuild that work.
            marks = previous.get('checkpoints') if previous is not None else None
            can_resume = (status == 'retry' and previous.get('inputs') == fingerprints)
            carried = [mark for mark in marks if isinstance(mark, dict)] \
                if can_resume and isinstance(marks, list) else []
            resume = None
            if status == 'retry' and carried:
                last = carried[-1]
                resume = {'run_id': run_id, 'interrupted_attempt': max(attempts - 1, 1),
                          'stage': last.get('stage') or '', 'at': last.get('at'),
                          'checkpoints': carried,
                          'reason': 'The attempt this retries recorded where it got to, and its '
                                    'checkpoints are carried on this attempt, so a host can resume '
                                    'from the stage it reached instead of repeating work already '
                                    'written.'}
            reading = self._spend(data, at, [k for k in ('tokens', 'usd') if limit and k in limit], limit['window'], origin) if limit else None
            remaining = {k: max(0, limit[k] - amount) for k, amount in reading['spent'].items()} if reading else {}
            runs[run_id] = {'slot': when, 'state': 'running', 'inputs': fingerprints,
                            'outputs': [], 'attempts': attempts, 'started': int(at),
                            'heartbeat': int(at), 'finished': None, 'usage': None,
                            'attempts_usage': list(history), 'checkpoints': carried,
                            'reason': '', 'scope': scope, 'priority': priority}
            self._write(definition, data)
        return {'run_id': run_id, 'slot': when, 'status': status, 'attempts': attempts,
                'changed': changed, 'added': added, 'removed': removed, 'scope': scope,
                'outputs': [], 'reason': reason, 'resume': resume, 'remaining': remaining}

    def finish(self, definition, run_id, outputs=(), usage=None, failed=False, reason='', attempt=1):
        """Record the outcome of a begun run. A run the ledger does not hold is refused.

        `outputs` is what the run wrote, and it is what the loop guard reads on the next `begin`;
        `usage` is passed through untouched (a measured figure is the caller's to state).
        """
        with locked(self.root):
            data = self._read(definition)
            run = data['runs'].get(str(run_id))
            if run is None:
                raise RecurringError(
                    f'no run {run_id!r} is recorded for {definition!r}; call begin first')
            if run.get('state') != 'running':
                raise RecurringError(
                    f'run {run_id!r} was already recorded as {run.get("state")}; '
                    'a finished run is not rewritten')
            _assert_attempt(run, attempt)
            run['state'] = 'failed' if failed else 'completed'
            run['outputs'] = sorted({str(out) for out in outputs or ()})
            recorded = run.get('attempts_usage')
            attempt_at = run.get('started')
            run['attempts_usage'] = (list(recorded) if isinstance(recorded, list) else []) + [
                {'at': attempt_at if isinstance(attempt_at, int) else None, 'usage': usage}]
            run['usage'] = usage
            run['finished'] = int(time.time())
            run['reason'] = str(reason or '')
            data['written'] = sorted(set(data['written']) | set(run['outputs']))
            self._write(definition, data)
        return dict(run, run_id=str(run_id))

    def checkpoint(self, definition, run_id, stage=None, at=None, note='', done=(), attempt=1):
        """Record where a *running* run got to, so an interrupted attempt can be resumed.

        A checkpoint is progress, not an outcome: the run stays `running`, its outputs and attempts
        are untouched, and `finish` is still the only thing that settles it. A settled run refuses
        one for the same reason `finish` refuses a second `finish` — a finished run is not rewritten.

        It is also evidence of life, so it refreshes the same `heartbeat` clock `reconcile` measures
        silence against: one reading of when a run was alive, written by two callers, rather than a
        second stamp every sweep would have to learn.

        Only the newest `KEEP_CHECKPOINTS` marks are kept, and the reply says how many older ones
        were dropped, so a long run's record cannot grow without bound.
        """
        if stage is not None and (not isinstance(stage, str) or not stage.strip()):
            raise RecurringError('stage must be a non-empty name for the step this run reached')
        if not isinstance(note, str):
            raise RecurringError('note must be text')
        # A bare string is iterable, so it would be recorded one character at a time — the same
        # defect `finish` is guarded against on `outputs`, refused here on `done`.
        if isinstance(done, str) or not isinstance(done, (list, tuple)):
            raise RecurringError(
                'done must be a list of the paths this run has written so far; a bare string '
                'would be recorded one character at a time')
        paths = []
        for item in done:
            if not isinstance(item, str) or not item.strip():
                raise RecurringError('every entry of done must be a non-empty path string')
            if item not in paths:
                paths.append(item)
        moment = int(time.time() if at is None else at)
        with locked(self.root):
            data = self._read(definition)
            run = data['runs'].get(str(run_id))
            if run is None:
                raise RecurringError(
                    f'no run {run_id!r} is recorded for {definition!r}; call begin first')
            if run.get('state') != 'running':
                raise RecurringError(
                    f'run {run_id!r} was already recorded as {run.get("state")}; '
                    'a finished run is not rewritten, and a checkpoint is not an outcome')
            _assert_attempt(run, attempt)
            marks = run.get('checkpoints')
            marks = list(marks) if isinstance(marks, list) else []
            marks.append({'at': moment, 'attempt': int(run.get('attempts') or 1),
                          'stage': (stage or '').strip(), 'note': note, 'done': paths})
            dropped = max(0, len(marks) - KEEP_CHECKPOINTS)
            run['checkpoints'] = marks[dropped:]
            run['heartbeat'] = moment
            # Paths already written stay provenance even if this attempt crashes, its
            # checkpoints age out, or the retry must discard progress after an input change.
            data['written'] = sorted(set(data['written']) | set(paths))
            self._write(definition, data)
            result: dict = dict(run, run_id=str(run_id))
        result['dropped'] = dropped
        return result

    def written(self, definition):
        """Every path any run of this definition has written, oldest first, cumulatively."""
        data = self._read(definition)
        return sorted(set(data['written']) |
                      {out for run in data['runs'].values() for out in run.get('outputs') or []})

    def heartbeat(self, definition, run_id, at=None, attempt=1):
        """Say that the run `run_id` is still being worked on, at `at` (epoch seconds).

        The stamp is what `reconcile` measures silence against, so a host that runs a workflow for
        longer than the window it reconciles with must call this while it works — a heartbeat that
        is never sent is indistinguishable from a process that died.
        """
        moment = int(time.time() if at is None else at)
        with locked(self.root):
            data = self._read(definition)
            run = data['runs'].get(str(run_id))
            if run is None:
                raise RecurringError(
                    f'no run {run_id!r} is recorded for {definition!r}; call begin first')
            if run.get('state') != 'running':
                raise RecurringError(
                    f'run {run_id!r} was already recorded as {run.get("state")}; '
                    'a finished run is not rewritten')
            _assert_attempt(run, attempt)
            run['heartbeat'] = moment
            self._write(definition, data)
        return dict(run, run_id=str(run_id))

    def reconcile(self, at, stale_after, definition=None):
        """Record runs nobody is working on any more as `failed`, so their slots are owed again.

        `at` is the caller's clock and `stale_after` the window it will tolerate: a run whose last
        heartbeat (or, in a record written before heartbeats, its start) is *older than* that window
        is recorded `failed` with the silence in seconds, and its slot answers `retry` on the next
        `begin`. A run that already finished is never rewritten, and no usage is invented for one
        that did not — the silence is the whole evidence.

        `definition` narrows the sweep to one workflow; the default reads the whole store, because
        a crash matters through the ceiling it holds as much as through its own slot. Returns the
        reconciled runs, oldest first.
        """
        if not isinstance(stale_after, int) or isinstance(stale_after, bool) or stale_after < 0:
            raise RecurringError(
                'stale_after must be a whole number of seconds the caller will wait before '
                'treating a silent run as dead')
        moment = int(time.time() if at is None else at)
        reconciled = []
        with locked(self.root):
            if definition is None:
                paths = sorted(self.root.glob('*.json')) if self.root.exists() else []
                targets = [(path, path.stem) for path in paths]
            else:
                targets = [(self.path(definition), str(definition))]
            for path, label in targets:
                data = self._read_file(path, label)
                changed = False
                for run_id, run in data['runs'].items():
                    if run.get('state') != 'running':
                        continue
                    silence = moment - _last_seen(run, f'{data.get("definition") or label}: {run_id}')
                    if silence <= stale_after:
                        continue
                    run['state'] = 'failed'
                    run['finished'] = moment
                    # The interrupted attempt has no measured figure, and a sum that silently
                    # omitted it would read as though it had cost nothing.
                    run['attempts_usage'] = list(run.get('attempts_usage') or []) + [
                        {'at': _last_seen(run, f'{data.get("definition") or label}: {run_id}'),
                         'usage': None}]
                    run['reason'] = (
                        f'No heartbeat for {silence} seconds, longer than the {stale_after} second '
                        'window this sweep was given, so the run is recorded as interrupted. Its '
                        'outputs are unknown and no usage was recorded; the slot is owed again.')
                    changed = True
                    reconciled.append({
                        'definition': data.get('definition') or label,
                        'run_id': run_id, 'slot': run.get('slot'), 'silent': silence,
                        'stale_after': stale_after, 'attempts': run.get('attempts', 1),
                        'reason': run['reason']})
                if changed:
                    self._write(data.get('definition') or label, data)
        return sorted(reconciled, key=lambda run: (run.get('slot') or '', run['run_id']))
