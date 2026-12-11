"""Small protocol adapter; serializes workflows per vault without consuming the chat transcript."""
import threading

from . import workorders


def dispatch(server, session, op, message, ident):
    if not op.startswith('workflow.'): return False
    # Created lazily under the server's existing worker lock, shared across engine sessions.
    with server.workers_lock:
        if not hasattr(server, 'workflow_jobs'): server.workflow_jobs = {}
    key = (session.vault, message.get('workflow_id'))
    if op == 'workflow.run':
        # Pausing stops the runner, not the request already in flight: a stopped request is accounted
        # and never published, so the next workflow must wait for it rather than run beside it.
        if workorders.in_flight():
            raise ValueError('An earlier assignment request is still finishing; wait for it before starting another workflow')
        with server.workers_lock:
            if server.workflow_jobs: raise ValueError('A research workflow is already running')
            if not session.lock.acquire(blocking=False): raise ValueError('Wait for the interactive task or stop it first')
            cancel = threading.Event(); server.workflow_jobs[key] = cancel
        def run():
            emit = lambda kind, **data: server.send({'type': kind, 'session_id': session.id, **data})
            acknowledged = False
            def started(record):
                nonlocal acknowledged
                acknowledged = True
                server.reply(ident, {'started': record['state'] == 'running', 'workflow_id': record['id'],
                                     'revision': record['revision'], 'state': record['state']})
            try: workorders.Runner(session, message.get('workflow_id'), cancel, emit).run(started)
            except Exception as exc:
                if not acknowledged: server.error(ident, exc)
                emit('workflow_progress', workflow_id=message.get('workflow_id'), state='interrupted', error=str(exc))
            finally:
                with server.workers_lock: server.workflow_jobs.pop(key, None)
                session.lock.release()
        try: server.start_worker(run)
        except Exception:
            with server.workers_lock: server.workflow_jobs.pop(key, None)
            session.lock.release()
            raise
        return True
    if op not in ('workflow.create', 'workflow.inspect', 'workflow.control', 'workflow.source_check'): raise ValueError('Unknown workflow operation')
    def command():
        try:
            if op == 'workflow.create': result = workorders.create(session, message)
            elif op == 'workflow.inspect': result = workorders.Journal(session, message.get('workflow_id')).read()
            elif op == 'workflow.source_check':
                from .research_check import check
                return server.reply(ident, {'report': check(session, message)})
            else:
                result = workorders.steer(session, message)
                if message.get('action') in ('pause', 'cancel', 'revise'):
                    with server.workers_lock:
                        if key in server.workflow_jobs: server.workflow_jobs[key].set()
            server.reply(ident, {'workflow': result})
        except Exception as exc: server.error(ident, exc)
    server.start_worker(command); return True
