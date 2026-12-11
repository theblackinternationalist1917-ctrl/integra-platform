"""Increment 7's ledger over the wire: what a slot owes, reachable by a host.

The ledger (`recurring.py`) decides identity, refresh scope, the ceiling and reconciliation, but
until this module existed **nothing outside a test could call it**, so a host had no way to ask what
a recurring workflow owes and no run of it had ever been driven by a real client. These ops are that
surface: `recurring.begin` / `finish` / `heartbeat` / `checkpoint` / `reconcile` / `inspect`.

Three decisions worth stating, because each is a way this could have been wrong:

* **Server-level, not session-level.** `in_flight()` counts runs across the *whole* store, because
  the ceiling "is a property of the machine, not of one workflow" — so the ledger cannot belong to
  one chat session's vault without making the ceiling disagree with itself. These ops therefore sit
  beside `search.status` and `credentials.*`, before `session.open`, and need no session.

* **The store root is configuration, not a wire argument.** A `root` accepted from the message would
  let any host write the ledger anywhere on the machine. It comes from `INTEGRA_RECURRING_DIR`
  (absolute only, matching `embed.py` and `nli.py`) or `<data_root>/recurring`.

* **Nothing is defaulted into a wrong answer.** `begin` defaults only its clock, to now; `every`,
  `definition` and `reconcile`'s `stale_after` are the caller's, because only the host knows how long
  one of its own runs takes. A missing window or a missing window-width raises rather than picking one.
"""
from __future__ import annotations

import os
import time
from pathlib import Path

from . import recurring

OPS = ('recurring.begin', 'recurring.finish', 'recurring.heartbeat',
       'recurring.checkpoint', 'recurring.reconcile', 'recurring.inspect')


def store_root():
    """The directory the ledger keeps its records in. Configuration, never a wire argument."""
    named = os.environ.get('INTEGRA_RECURRING_DIR')
    if named and Path(named).is_absolute():
        return Path(named)
    from .platform_paths import data_root
    return data_root() / 'recurring'


def ledger():
    return recurring.RunLedger(store_root())


def dispatch(server, op, message, ident):
    """Answer a `recurring.*` op off the reader loop. Returns False for any other op."""
    if not op.startswith('recurring.'):
        return False
    if op not in OPS:
        raise recurring.RecurringError('Unknown recurring operation')
    def command():
        try:
            server.reply(ident, run(op, message))
        except Exception as exc:
            server.error(ident, exc)
    server.start_worker(command)
    return True


def _definition(message):
    value = message.get('definition')
    if not isinstance(value, str) or not value.strip():
        raise recurring.RecurringError(
            'definition must name the workflow this run belongs to; the ledger keys every record '
            'by it, so an unnamed ledger file would be one no caller could find again')
    return value


def _moment(message, key='at'):
    value = message.get(key)
    if value is None:
        return int(time.time())
    if not isinstance(value, int) or isinstance(value, bool):
        raise recurring.RecurringError(f'{key} must be a whole number of epoch seconds')
    return value


def _run_id(message):
    value = message.get('run_id')
    if value is None or str(value).strip() == '':
        raise recurring.RecurringError('run_id must name the run this answers')
    return str(value)


def _paths(value, key):
    """A sequence of path names — never a bare string, in either field that takes one.

    A string is iterable, so `finish` would record its characters as paths and report the run
    completed. The loop guard reads that record, so a malformed request would both corrupt output
    provenance and let the workflow be triggered by its own output (measured: `outputs:
    "Drafts/review.md"` recorded `['.', '/', 'D', …]` and the next slot answered `refresh`). The
    refusal happens before the ledger is written, so the run is not settled either — a rejected
    request must not leave the slot looking finished. `done` on a checkpoint is the same class: a
    resume would read one character per path it thought was finished.
    """
    if value is None:
        return ()
    if isinstance(value, str) or not isinstance(value, (list, tuple)):
        raise recurring.RecurringError(
            f'{key} must be a list of the paths this run wrote; a bare string would be recorded '
            'one character at a time, which corrupts what the loop guard reads')
    clean = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise recurring.RecurringError(
                f'every entry of {key} must be a non-empty path string')
        clean.append(item)
    return clean


def _outputs(message):
    """The paths this run wrote, as a sequence of names — never a bare string."""
    return _paths(message.get('outputs'), 'outputs')


def run(op, message):
    """One ledger call, as the reply body. Pure apart from the ledger's own file writes."""
    led = ledger()
    # `reconcile` deliberately does not require a definition: its default is the whole store, and
    # that is the sweep that matters most, because a dead run holds a ceiling slot the others wait on.
    if op == 'recurring.reconcile':
        stale = message.get('stale_after')
        if stale is None:
            raise recurring.RecurringError(
                'stale_after is required: only the host knows how long one of its own runs takes, '
                'and a window this module guessed would either retire a live run or keep a dead one '
                'holding a ceiling slot')
        narrowed = message.get('definition')
        if narrowed is not None:
            narrowed = _definition(message)
        reconciled = led.reconcile(_moment(message), stale, definition=narrowed)
        return {'reconciled': reconciled, 'in_flight': led.in_flight()}

    definition = _definition(message)
    if op == 'recurring.begin':
        every = message.get('every')
        if not isinstance(every, str) or not every.strip():
            raise recurring.RecurringError(
                'every must name the window this workflow recurs on; the slot a retry lands in is '
                'computed from it, so a default would silently move every run')
        origin = message.get('origin')
        return {'run': led.begin(definition, _moment(message), every,
                                 message.get('inputs') if message.get('inputs') is not None else {},
                                 origin=0 if origin is None else origin,
                                 full=bool(message.get('full')),
                                 priority=message.get('priority', 0) or 0,
                                 caps=message.get('caps'),
                                 budget=message.get('budget'),
                                 occurrence=message.get('occurrence')),
                'in_flight': led.in_flight()}
    if op == 'recurring.finish':
        return {'run': led.finish(definition, _run_id(message),
                                  outputs=_outputs(message),
                                  usage=message.get('usage'),
                                  failed=bool(message.get('failed')),
                                  reason=message.get('reason') or '',
                                  attempt=message.get('attempt', 1))}
    if op == 'recurring.heartbeat':
        return {'run': led.heartbeat(definition, _run_id(message),
                                     at=message.get('at'), attempt=message.get('attempt', 1))}
    if op == 'recurring.checkpoint':
        stage = message.get('stage')
        if stage is not None and (not isinstance(stage, str) or not stage.strip()):
            raise recurring.RecurringError(
                'stage must name the step this run reached; an empty name records a checkpoint '
                'nobody can locate the work by')
        note = message.get('note')
        if note is not None and not isinstance(note, str):
            raise recurring.RecurringError('note must be text')
        return {'run': led.checkpoint(definition, _run_id(message), stage=stage,
                                      at=_moment(message), note=note or '',
                                      done=_paths(message.get('done'), 'done'),
                                      attempt=message.get('attempt', 1))}
    # recurring.inspect — read-only, and the only op that writes nothing.
    return {'definition': definition, 'runs': led.runs(definition),
            'written': led.written(definition), 'in_flight': led.in_flight()}
