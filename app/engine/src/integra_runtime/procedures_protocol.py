"""Increment 10's procedure store over the wire: propose, compare, adopt, reject, roll back.

`procedures.py` decides everything increment 10 asks for — versioned candidates, provenance,
matched comparisons including the failures, an evidence-backed verdict before adoption, and a
rollback that restores the displaced version byte-identically. Until this module existed **nothing
outside a test could call it**: `Procedures` keeps its state in memory and leaves persistence to its
caller (`to_dict`/`from_dict`), so a second call would have begun from an empty store and every
adoption would have been a *first* adoption — the one bar in this codebase that is absolute because
there is no prior procedure to beat.

Three decisions, each a way this could have been wrong:

* **Server-level, not session-level.** A procedure is shared across the vaults one person works in,
  and its evidence is what says a variant may take over everywhere it applies. Sitting these ops
  before `session.open` is the same choice `recurring.*` and `search.status` make.

* **The store root is configuration, never a wire argument.** A `root` taken from the message would
  let any host write a procedure history anywhere on the machine. It comes from
  `INTEGRA_PROCEDURES_DIR` (absolute only, matching `embed.py`, `nli.py` and `recurring_protocol`) or
  `<data_root>/procedures`.

* **A store that cannot be read is refused, not treated as empty.** Starting from `{}` on a corrupt
  file would silently drop a procedure's whole history and make the next candidate a first version —
  adoptable on the *absolute* bar rather than against the version that is actually running. The
  read raises with the file's own name and the reason, so a host can tell "nothing recorded yet"
  from "what was recorded can no longer be read".

Writes are atomic (a sibling temp file, then `os.replace`), so a crash mid-write leaves the previous
history intact rather than a truncated file that the rule above would then refuse forever. Reads
write nothing at all: `procedures.inspect` on a machine with no store answers an empty history and
creates no directory.
"""
from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path

try:
    import fcntl
except ImportError:  # Windows: a byte-range lock on the same sibling file (see `_lock`)
    fcntl = None
    import msvcrt

from . import procedures

OPS = ('procedures.propose', 'procedures.compare', 'procedures.adopt',
       'procedures.reject', 'procedures.rollback', 'procedures.inspect', 'procedures.evaluate')


class ProceduresError(Exception):
    """A request this surface refuses before it reaches the store, or a store it cannot read."""


def store_root():
    """The directory the procedure store keeps its history in. Configuration, never an argument."""
    named = os.environ.get('INTEGRA_PROCEDURES_DIR')
    if named and Path(named).is_absolute():
        return Path(named)
    from .platform_paths import data_root
    return data_root() / 'procedures'


def store_path():
    return store_root() / 'procedures.json'


def load():
    """The store as it stands on disk. A file that exists and cannot be read raises."""
    path = store_path()
    if not path.exists():
        return procedures.Procedures()
    try:
        data = json.loads(path.read_text('utf-8'))
    except (OSError, ValueError) as exc:
        # Not empty, and not recoverable by guessing: adopting a variant as a first version because
        # the history could not be read is exactly the silent upgrade this store exists to prevent.
        raise ProceduresError(
            'the procedure store at %s could not be read (%s: %s); refusing rather than starting '
            'from an empty history, because a first version is adoptable on a weaker bar than the '
            'version actually in use' % (path.name, type(exc).__name__, exc))
    if not isinstance(data, dict):
        raise ProceduresError(
            'the procedure store at %s does not hold a record (%s); refusing rather than starting '
            'from an empty history' % (path.name, type(data).__name__))
    # A decoded dictionary is not yet a store: `from_dict` defaults a missing or null collection to
    # empty, so `{"procedures": null}` would hand back a clean empty history for a file that has
    # lost the versions it was holding — the same silent reset as unreadable JSON, one layer in.
    # The gate's round-2 finding, and the reason this is validated here rather than trusted.
    histories = data.get('procedures')
    recorded = data.get('evidence')
    if not isinstance(histories, dict) or not isinstance(recorded, list):
        raise ProceduresError(
            'the procedure store at %s does not carry a history (`procedures` is %s, `evidence` is '
            '%s); refusing rather than reading a damaged file as an empty history'
            % (path.name, type(histories).__name__, type(recorded).__name__))
    for name, versions in histories.items():
        if not isinstance(versions, list) or not all(isinstance(v, dict) for v in versions):
            raise ProceduresError(
                'the procedure store at %s holds a damaged history for %r; refusing rather than '
                'reading part of it' % (path.name, name))
    return procedures.Procedures.from_dict(data)


def save(store):
    """Replace the store in one step, so an interrupted write leaves the previous history whole."""
    path = store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(store.to_dict(), ensure_ascii=False), 'utf-8')
    os.replace(tmp, path)


def lock_path():
    return store_root() / 'procedures.lock'


@contextlib.contextmanager
def transaction():
    """One load-modify-save, with no second writer inside it.

    The reviewer's reproduction (`ops/reviews/review-20261022T084403Z.md`, blocking finding 1) read
    the store in two threads, both got the same empty history, both answered `proposed`, and the
    second save overwrote the first — `persisted: {'alpha': 1, 'beta': 0}` from two successful
    replies. Serialising the save alone does not fix it: the loss happens between the read and the
    write. So the lock covers the whole transaction.

    `fcntl.flock` on a sibling lock file, not on the store: the store is replaced by `os.replace`,
    which swaps the inode, so a lock held on the old inode would guard nothing that the next writer
    opens. A lock file that is never replaced keeps the same inode for the life of the store, and it
    is advisory across **processes** as well as threads, which is the engine's own shape (one server,
    many worker threads; more than one engine on a machine can share the root).

    Reads are not serialised: `os.replace` means a reader sees either the whole previous history or
    the whole new one, never a torn file, and a read that took this lock would let one op hold the
    store for the duration of a `to_dict` of a long history.
    """
    path = lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = open(path, 'a+')
    try:
        _lock(handle)
        store = load()
        yield store
        save(store)
    finally:
        _unlock(handle)
        handle.close()


def _lock(handle):
    if fcntl is not None:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        return
    # msvcrt's blocking lock gives up after ~10 s; flock waits, so keep waiting.
    while True:
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            return
        except OSError:
            continue


def _unlock(handle):
    if fcntl is not None:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        return
    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    except OSError:
        pass  # never locked: the body raised before `_lock` returned


def dispatch(server, op, message, ident):
    """Answer a `procedures.*` op off the reader loop. Returns False for any other op."""
    if not op.startswith('procedures.'):
        return False
    if op not in OPS:
        # A reply, not a raise: an exception here would leave the reader loop and the host would
        # never see why its request was dropped. An unknown name is a request, and it is answered.
        server.error(ident, ProceduresError('Unknown procedures operation'))
        return True

    def command():
        try:
            if op == 'procedures.evaluate':
                from .procedure_evaluation import evaluate
                from .config import RuntimeConfig
                from . import credentials
                config = RuntimeConfig.from_dict({**server.config.public(), **message.get('settings', {})})
                credentials.load([config.key_env])
                result = evaluate(_text(message, 'candidate', 'the candidate to test'),
                                  message.get('cases'), config, cancelled=lambda: server.stopping)
            else:
                result = run(op, message)
            server.reply(ident, result)
        except Exception as exc:
            server.error(ident, exc)

    server.start_worker(command)
    return True


# -- request shapes ---------------------------------------------------------------------------

def _text(message, key, why):
    """A required name. A blank or non-string one raises, because it would key nothing."""
    value = message.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ProceduresError('%s must be %s' % (key, why))
    return value.strip()


def _optional_dict(message, key):
    value = message.get(key)
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ProceduresError('%s must be a record, not %s' % (key, type(value).__name__))
    return value


def _whole(message, key, default):
    value = message.get(key)
    if value is None:
        return default
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ProceduresError('%s must be a whole number, never negative' % key)
    return value


def _cases(message):
    """The measured cases, as a list of records.

    A bare string is refused here rather than in the store: `str` is iterable, so a message carrying
    `"cases": "case-one"` would reach the matcher as a sequence of characters and come back as a
    comparison of nothing — evidence recorded with `cases: 0`, verdict `insufficient`, and a caller
    left reading a policy refusal where the request was malformed.
    """
    value = message.get('cases')
    if isinstance(value, str) or not isinstance(value, (list, tuple)):
        raise ProceduresError(
            'cases must be a list of {case, baseline, candidate} records; a bare string would be '
            'read one character at a time and compared as no cases at all')
    if not value:
        raise ProceduresError('cases must hold at least one measured case to compare')
    return list(value)


def run(op, message):
    """One store call, as the reply body."""
    if op == 'procedures.inspect':
        if 'procedure' not in message:
            # The store has to be visible to a caller that has not been told its contents: every
            # other read here keys on a procedure, so a surface that would show a person what
            # exists had no way to ask. An *explicit* null is not this request — it is a name that
            # failed to arrive — and `_text` below refuses it, so a caller's empty variable cannot
            # read as "show me everything" while its absent one does.
            return load().index()
        procedure = _text(message, 'procedure',
                          'the procedure whose history is asked for; the store keys every version by it')
        store = load()
        adopted = store.adopted(procedure)
        return {'procedure': procedure,
                'adopted': adopted,
                'versions': store.versions(procedure),
                'lessons': store.lessons(procedure),
                'evidence': store.evidence(procedure)}

    args = _shape(op, message)          # before the lock: a malformed request writes nothing
    with transaction() as store:
        return _mutate(op, args, store)


def _shape(op, message):
    """Everything a request has to get right before the store is touched at all.

    Kept apart from the call itself because a malformed request must not create the store
    directory: `with transaction()` opens a lock file, and the reading that matters is that a
    refused proposal leaves no `procedures/` behind on a machine that had none.
    """
    if op == 'procedures.propose':
        procedure = _text(message, 'procedure', 'the name of the procedure this variant belongs to')
        if 'body' not in message:
            raise ProceduresError(
                'body is required: a proposal with no body is a version whose digest nothing can '
                'check, and the store answers `no_body` rather than minting one')
        provenance = _optional_dict(message, 'provenance')
        if provenance is None:
            raise ProceduresError(
                'provenance is required: an unlabelled variant is indistinguishable from one '
                'somebody typed in, which is what a later reader cannot check')
        return {'procedure': procedure, 'body': message['body'], 'provenance': provenance,
                'applicability': _optional_dict(message, 'applicability')}
    if op == 'procedures.compare':
        return {'candidate': _text(message, 'candidate', 'the candidate whose cases these are'),
                'cases': _cases(message),
                'min_cases': _whole(message, 'min_cases', procedures.MIN_CASES),
                'max_regressions': _whole(message, 'max_regressions', 0)}
    if op == 'procedures.adopt':
        decision = _optional_dict(message, 'decision')
        if decision is None:
            raise ProceduresError(
                'decision is required: adoption is the act that changes what the assistant follows, '
                'and a call naming no decider cannot be told apart from an improvement loop adopting '
                'on its own — the store refuses `no_decision` rather than taking one')
        return {'candidate': _text(message, 'candidate', 'the candidate this evidence covers'),
                'decision': decision,
                'evidence_id': _text(
                    message, 'evidence_id',
                    'the evidence the comparison returned; adoption is only ever on a verdict this '
                    'store recorded')}
    if op == 'procedures.reject':
        return {'candidate': _text(message, 'candidate', 'the candidate being rejected'),
                'reason': message.get('reason')}
    decision = _optional_dict(message, 'decision')
    if decision is None:
        raise ProceduresError(
            'decision is required: rolling back is the second call that changes what the assistant '
            'follows, and a call naming no decider cannot be told apart from an improvement loop '
            'reverting on its own — the store refuses `no_decision` rather than taking one')
    return {'procedure': _text(message, 'procedure',
                               'the procedure whose adopted version goes back'),
            'decision': decision, 'expected_candidate': message.get('expected_candidate')}


def _mutate(op, args, store):
    """One mutating call, inside `transaction()`. Returns the reply body."""
    if op == 'procedures.propose':
        return store.propose(args['procedure'], args['body'], args['provenance'],
                             args['applicability'])
    if op == 'procedures.compare':
        return store.compare(args['candidate'], args['cases'],
                             min_cases=args['min_cases'], max_regressions=args['max_regressions'])
    if op == 'procedures.adopt':
        return store.adopt(args['candidate'], args['evidence_id'],
                           args['decision'])
    if op == 'procedures.reject':
        return store.reject(args['candidate'], args['reason'])
    current = store.adopted(args['procedure'])
    if ('expected_candidate' in args and args['expected_candidate'] is not None
            and (current or {}).get('candidate') != args['expected_candidate']):
        return {'status': 'refused', 'reason': 'stale_baseline'}
    return store.rollback(args['procedure'], args['decision'])
