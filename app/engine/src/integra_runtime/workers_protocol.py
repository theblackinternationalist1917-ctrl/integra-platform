"""Increment 9's worker registry over the wire: a host can ask for a worker, settle it, stop it.

`workers.py` decides identity, ownership, the depth cap, the ceiling, cancellation and usage
aggregation, but until this module existed **nothing outside a test could call it** — so no host
could start a bounded worker and no real client had ever driven the registry. These ops are that
surface: `workers.begin` / `workers.settle` / `workers.cancel` / `workers.inspect`.

Three decisions worth stating, because each is a way this could have been wrong:

* **Server-level, not session-level.** The registry's ceiling counts live workers across the whole
  machine (`Registry.limit`), so it cannot belong to one chat session's vault without making the
  ceiling disagree with itself. These ops sit beside `recurring.*` and `roles.status`, before
  `session.open`, and need no session.

* **The store root is configuration, not a wire argument.** A `root` accepted from the message would
  let any host write the registry anywhere on the machine. It comes from `INTEGRA_WORKERS_DIR`
  (absolute only, matching `recurring_protocol.py` and `embed.py`) or `<data_root>/workers`.

* **A record on disk is from a process that is gone, and it is restored as such.** The registry is
  held in memory for this process's lifetime and written after every mutation, so a crash leaves the
  attempt visible instead of erasing it. It is loaded **once**, on first use: `Registry.restore()`
  marks every worker that was still live `abandoned`, which is right for a previous process and would
  be wrong on every request — restoring per request would abandon the workers this very process just
  started. That is why the load is cached on the server object rather than repeated.

The cached record has one engine owner, enforced by a kernel lease for its lifetime. A second
engine is refused before loading: opening another engine is not proof the first one crashed.
This prevents false abandonment, conflicting admission and lost acknowledged state. It is
containment, not a shared multi-engine dispatcher; hosts needing that must use one owning service.

What this slice does **not** do: `workers.begin`/`settle`/`cancel`/`inspect`/`observe` are decisions
about workers, not executions of them — a host that wants one *run* asks `workers.run`, which drives
the batch runner in `worker_run.py` through an adapter. That op is the one place here where a batch
touches the registry outside a single mutex hold, so that a host can still cancel it (see
`_Serialised`). The mutex is per-process: two engines sharing one store directory are not serialised
against each other, which is why the root defaults to a machine-local data directory rather than a
shared vault.
"""
from __future__ import annotations

import json
import math
import os
import threading
import time
from pathlib import Path

from .workers import Registry

BACKENDS = ('local', 'remote')

OPS = ('workers.begin', 'workers.settle', 'workers.cancel', 'workers.inspect',
       'workers.observe', 'workers.run')

# One mutating op at a time *within this process*: a load-modify-save across threads.
_MUTEX = threading.RLock()


class WorkersError(ValueError):
    """A request the registry cannot act on, refused with its reason rather than a wrong answer."""


def store_root():
    """The directory the registry keeps its record in. Configuration, never a wire argument."""
    named = os.environ.get('INTEGRA_WORKERS_DIR')
    if named and Path(named).is_absolute():
        return Path(named)
    from .platform_paths import data_root
    return data_root() / 'workers'


def _record_path(root):
    return Path(root) / 'registry.json'


def _load(root):
    path = _record_path(root)
    if not path.is_file():
        return Registry()
    try:
        raw = json.loads(path.read_text('utf-8'))
    except ValueError as exc:
        raise WorkersError('the worker registry record is not readable JSON: {0}'.format(exc))
    if not isinstance(raw, dict) or not isinstance(raw.get('workers'), list):
        raise WorkersError('the worker registry record carries no worker list')
    return Registry.restore(raw)


def _save(registry, root):
    """Write the record whole and move it into place, so a reader never sees half a registry."""
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    target = _record_path(root)
    staging = root / 'registry.json.tmp'
    with open(staging, 'w', encoding='utf-8') as handle:
        handle.write(json.dumps(registry.record(), indent=1, sort_keys=True))
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(staging, target)


def registry_for(server):
    """This server's registry, loaded once from disk and then held, mutations included."""
    with _MUTEX:
        held = getattr(server, 'worker_registry', None)
        if held is None:
            from .worker_lease import claim
            if getattr(server, 'stopping', False): raise WorkersError('Runtime is shutting down')
            try: lease = claim(store_root())
            except OSError as exc:
                raise WorkersError('Another engine owns the worker registry; use its worker service or stop it before recovering this record') from exc
            try: held = _load(store_root())
            except BaseException:
                lease.close()
                raise
            server.worker_registry_lease = lease
            server.worker_registry = held
        return held


def dispatch(server, op, message, ident):
    """Answer a `workers.*` op off the reader loop. Returns False for any other op."""
    if not op.startswith('workers.'):
        return False
    if op not in OPS:
        raise WorkersError('Unknown workers operation')
    def command():
        try:
            server.reply(ident, run(server, op, message))
        except Exception as exc:
            server.error(ident, exc)
    server.start_worker(command)
    return True


def run(server, op, message):
    if op == 'workers.run':
        # A batch holds the registry for as long as its adapter takes, so it must not hold the
        # protocol's mutex for that window — `_Serialised` takes it per call instead.
        return _batch(server, message)
    with _MUTEX:
        registry = registry_for(server)
        root = store_root()
        if op == 'workers.inspect':
            # A read still opens the store once, so a host can inspect what a crash left behind.
            return _inspect(registry)
        if op == 'workers.begin':
            result = registry.spawn(_assignment(message), owner=_owner(message),
                                    parent=_parent(message))
            if result.get('status') == 'spawned':
                _save(registry, root)
            return result
        if op == 'workers.settle':
            result = registry.settle(_worker(message), owner=_owner(message),
                                     status=_status(message), usage=_usage(message),
                                     output=message.get('output'),
                                     revision=_text(message, 'revision'))
            if result.get('status') == 'settled':
                _save(registry, root)
            return result
        if op == 'workers.observe':
            # The revision a host saw a path at, whether it read it or another writer moved it.
            # Durable, because a restart that forgot it would hand a stale base a clean settle.
            result = registry.observe(_path(message), _text(message, 'revision'))
            _save(registry, root)
            return result
        if op == 'workers.cancel':
            result = registry.cancel(_worker(message), owner=_owner(message),
                                     reason=_text(message, 'reason'))
            if result.get('status') == 'cancelled':
                _save(registry, root)
            return result
    raise WorkersError('Unknown workers operation')


class _Serialised:
    """The registry, one call at a time, with every change written before the lock is released.

    The registry carries no lock of its own — the protocol's `_MUTEX` is what makes a
    load-modify-save atomic here — so a batch that held that mutex for its whole run would block the
    `workers.cancel` request that is the only way to stop it, and the adapter's `stop()` would never
    see the cancellation. So each call takes the mutex for itself, and a call that changes the record
    writes it before releasing the lock. That is what lets a host cancel a running batch over the
    wire; without it the cancel would wait until there was nothing left to cancel.
    """

    MUTATING = ('spawn', 'settle', 'cancel', 'observe')

    def __init__(self, registry, root):
        self._registry = registry
        self._root = root

    def __getattr__(self, name):
        call = getattr(self._registry, name)
        if not callable(call):
            return call
        mutating = name in type(self).MUTATING

        def serialised(*args, **kwargs):
            with _MUTEX:
                result = call(*args, **kwargs)
                if mutating:
                    _save(self._registry, self._root)
                return result
        return serialised


def _batch(server, message):
    """Run a batch of assignments through this server's worker backend, settling each once."""
    from .worker_run import run as run_batch
    registry = registry_for(server)
    return run_batch(_Serialised(registry, store_root()), _assignments(message),
                     owner=_owner(message), adapter=_adapter(server, message),
                     deadline=_deadline(message), parent=_parent(message))


def _assignments(message):
    value = message.get('assignments')
    if not isinstance(value, list) or not value:
        raise WorkersError('assignments must be a non-empty list of assignments')
    for index, item in enumerate(value):
        if not isinstance(item, dict):
            raise WorkersError('assignment {0} is not an object'.format(index))
    return value


def _deadline(message):
    """The batch's deadline, from a `timeout` in seconds. Absent means no deadline at all."""
    if 'timeout' not in message:
        return None
    value = message.get('timeout')
    if isinstance(value, bool) or not isinstance(value, (int, float)) \
            or not math.isfinite(value) or value <= 0:
        raise WorkersError('timeout is a positive number of seconds')
    return time.time() + float(value)


def _adapter(server, message):
    """The backend this server runs assignments through, as `worker_run`'s adapter contract.

    A host may hand the engine its own adapter (`server.worker_adapter_factory`), which is how a test
    drives the batch with no provider and no spend. Otherwise the batch runs on the model this engine
    is configured with — `settings` in the request overrides that configuration the way it does for
    `session.open` — or, with `settings.backend` naming it, on the optional remote backend.

    **The backend is named, not guessed.** Both backends were library code before this: the hosted one
    was reachable only as "whatever this engine is configured with", and `remote_worker.RemoteWorker`
    was reachable from no host at all, so increment 9's *optional remote backend* could not be chosen
    by anybody. `backend` is one of `BACKENDS`, and it is read here rather than by trying one and
    falling back to the other, because a fallback would run an assignment somewhere the caller did not
    name and record it as if it had.
    """
    factory = getattr(server, 'worker_adapter_factory', None)
    if factory is not None:
        return factory()
    settings = message.get('settings')
    if settings is not None and not isinstance(settings, dict):
        raise WorkersError('settings must be an object')
    settings = dict(settings or {})
    backend = settings.pop('backend', 'local')
    if backend not in BACKENDS:
        raise WorkersError('backend must be one of {0}; got {1!r}'
                           .format(', '.join(BACKENDS), backend))
    if backend == 'remote':
        return _remote(settings)
    from .config import RuntimeConfig
    from .provider_worker import ProviderWorker
    config = server.config
    if settings:
        config = RuntimeConfig.from_dict({**server.config.public(), **settings})
    return ProviderWorker(config).run


def _remote(settings):
    """The remote backend, from the endpoint and credential this request carries.

    The credential is read from `settings` and handed straight to `RemoteWorker`; it is never put in
    a refusal, a record or a reply. A request that names the remote backend without an endpoint or a
    key is refused **before any worker is spawned**, so an unusable backend cannot leave an admitted
    worker behind. `timeout` bounds one request; the batch's own `timeout` is separate.
    """
    from .remote_worker import RemoteWorker
    endpoint = settings.pop('endpoint', None)
    api_key = settings.pop('api_key', None)
    if not isinstance(endpoint, str) or not endpoint.strip():
        raise WorkersError('the remote backend needs an endpoint: an OpenAI-compatible '
                           'chat-completions URL')
    if not isinstance(api_key, str) or not api_key.strip():
        raise WorkersError('the remote backend needs an api_key')
    try:
        return RemoteWorker(endpoint, api_key=api_key, **settings).run
    except TypeError:
        raise WorkersError('the remote backend takes only endpoint, api_key, model and timeout')


def _inspect(registry):
    """What is live, and what a previous process left unfinished — with enough to re-dispatch it.

    Naming an abandoned worker by id alone leaves a host that has just restarted unable to act on
    it: it cannot tell what the interrupted worker was asked to produce, so it can neither resume
    nor re-dispatch and can only report the id. The record the registry kept is what makes the
    accounting usable, so each abandoned worker is returned whole (its task, scope and output).
    `abandoned` is keyed on the status the restore assigned, **not** on `summary()`'s `unaccounted`
    — that collection also carries the live workers, whose cost is pending rather than lost, and
    offering one of those for re-dispatch would start the work twice.
    """
    summary = registry.summary()
    live = registry.live()
    abandoned = [worker for worker in registry.record()['workers'] if worker['status'] == 'abandoned']
    return dict(summary, live=[worker['id'] for worker in live], workers=live, abandoned=abandoned)


def _assignment(message):
    value = message.get('assignment')
    if not isinstance(value, dict):
        raise WorkersError('assignment must be an object naming at least a task')
    task = value.get('task')
    if not isinstance(task, str) or not task.strip():
        raise WorkersError('assignment.task must name the work the worker is given')
    return value


def _owner(message):
    value = message.get('owner')
    if not isinstance(value, str) or not value.strip():
        raise WorkersError('owner must name the caller; an unowned worker could be settled by anyone')
    return value


def _worker(message):
    value = message.get('worker')
    if not isinstance(value, str) or not value.strip():
        raise WorkersError('worker must be the id `workers.begin` answered')
    return value


def _path(message):
    value = message.get('path')
    if not isinstance(value, str) or not value.strip():
        raise WorkersError('path must name the vault path whose revision was seen')
    return value


def _parent(message):
    value = message.get('parent')
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise WorkersError('parent must be a worker id, or absent for a root worker')
    return value


def _status(message):
    value = message.get('status', 'done')
    if value not in ('done', 'failed'):
        raise WorkersError("status settles as 'done' or 'failed'; cancel a worker to stop it")
    return value


def _usage(message):
    value = message.get('usage')
    if value is None:
        return None
    if not isinstance(value, dict):
        raise WorkersError('usage must be an object of token and dollar figures')
    return value


def _text(message, key):
    value = message.get(key)
    if value is None:
        return None
    if not isinstance(value, str):
        raise WorkersError('{0} must be text'.format(key))
    return value


def release_registry(server):
    """Release only after this server has finished its command threads."""
    with _MUTEX:
        lease = getattr(server, 'worker_registry_lease', None)
        if lease is not None:
            lease.close()
            server.worker_registry_lease = None
            server.worker_registry = None
