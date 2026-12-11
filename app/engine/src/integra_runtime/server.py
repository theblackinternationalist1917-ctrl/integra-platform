"""V2 multiplexed JSONL server. Reader stays live during inference, callbacks and approvals."""
from __future__ import annotations
import argparse
import json
import os
from pathlib import Path
import queue
import signal
import sys
import threading
import time
import uuid
from . import credentials
from .config import RuntimeConfig
from .engine import Session, carried_history
from .semantic import index_key
from .execution import Cancelled
from .providers import provider_capabilities

CAPABILITIES=['sessions','turns','cancel','host_callbacks','proposals','approvals','general_agent','settings', 'sequential_workflows',
              'credentials','goals','courses','credential_bindings','gui_security_v1','skill_revision_trust','course_jobs','tasks','conversation_state','persistent_instructions','user_skills','plan_revision','plan_checkpoints','recurring','role_settings','knowledge_memory', 'task_children']
# Increment 10's procedure surface (procedures_protocol.py): a host proposes, compares, adopts,
# rejects and rolls back a versioned procedure. Appended so the capability is a line of its own.
CAPABILITIES.extend(['procedures', 'procedure_evaluation', 'research_web'])
# Increment 9's registry surface (workers_protocol.py): a host asks for a bounded worker and reads
# what the fan-out cost. Appended so this capability is a line of its own.
CAPABILITIES.extend(['workers', 'parallel_task_helpers', 'task_steering_v1'])
CAPABILITIES.append('shared_workflows_v1')
CAPABILITIES.extend(['integra_kernel_v2', 'multi_lora_specialists', 'studio_live_canvas'])
#: The Jev key every configuration needs, beside the provider key its `key_env` names.
JEV_KEY='TYPESAFE_API_KEY'
from . import webread
EXPAND_KEY=webread.KEY


class Server:
    def __init__(self, reader, writer, config, *, demo=False):
        self.reader,self.writer,self.config,self.demo=reader,writer,config,demo
        self.planning_active=set()
        self.sessions={}; self.pending={}; self.output_lock=threading.Lock(); self.pending_lock=threading.Lock()
        self.workers=set(); self.workers_lock=threading.Lock(); self.stopping=False

    def start_worker(self, target):
        def work():
            try: target()
            finally:
                with self.workers_lock: self.workers.discard(threading.current_thread())
        worker=threading.Thread(target=work,daemon=True)
        with self.workers_lock:
            if self.stopping: raise RuntimeError('Runtime is shutting down')
            self.workers.add(worker)
            worker.start()

    def shutdown(self):
        """Let cancellation kill shell process groups before interpreter shutdown."""
        self.stopping=True
        for session in list(self.sessions.values()): session.close()
        deadline=time.monotonic()+3
        with self.workers_lock: workers=list(self.workers)
        for worker in workers:
            if worker is not threading.current_thread():
                worker.join(timeout=max(0,deadline-time.monotonic()))
        if not any(worker.is_alive() for worker in workers):
            from .workers_protocol import release_registry
            release_registry(self)

    def send(self, obj):
        obj={'v':2,**obj}
        with self.output_lock:
            self.writer.write(json.dumps(obj,ensure_ascii=False)+'\n'); self.writer.flush()
            if self.config.trace_path:
                self.trace(obj)

    def trace(self,obj):
        path=Path(self.config.trace_path).expanduser().resolve()
        # Trace content is opt-in; metadata never includes note text, commands or errors.
        # Names of tools, actions and failures are metadata too: without them a trace cannot say what a
        # turn did. Arguments, results and error text stay content.
        keys=('v','type','id','session_id','turn_id','request_id','status','source','model','input_tokens',
              'output_tokens','cached_input_tokens','reasoning_output_tokens','usd','latency_ms',
              'event','question_version','policy_version','executed','name','action','finish_reason',
              'error_type','http_status','ok','reason','retry','mechanism','scope','decision','tool','approved','pages',
              'totals','tool_calls','has_text')
        row=obj if self.config.capture_content else {k:obj[k] for k in keys if k in obj}
        path.parent.mkdir(parents=True,exist_ok=True)
        with path.open('a') as file: file.write(json.dumps(row)+'\n')

    def callback(self,sid,name,args,cancel):
        ident=uuid.uuid4().hex; result=queue.Queue(maxsize=1)
        with self.pending_lock: self.pending[ident]=(sid,result)
        self.send({'type':'host_request','session_id':sid,'call_id':ident,'name':name,'arguments':args})
        # Atlas recipes crawl politely (one request a second) and can outlast the usual three minutes.
        deadline=time.monotonic()+(900 if name in ('atlas.dryRun','atlas.check','atlas.propose') else 180)
        try:
            while not cancel.is_set():
                if time.monotonic()>deadline: raise TimeoutError('Host did not answer '+name)
                try: value=result.get(timeout=.05)
                except queue.Empty: continue
                if value.get('error'): raise RuntimeError(value['error'])
                return value.get('result')
            raise Cancelled('Cancelled')
        finally:
            with self.pending_lock: self.pending.pop(ident,None)

    def reply(self, ident, result):
        self.send({'type':'response','id':ident,'ok':True,'result':result})

    def dispatch(self,msg):
        ident=msg.get('id')
        if msg.get('v')!=2: raise ValueError('This runtime requires protocol v2')
        op=msg.get('op')
        if op=='hello':
            return self.reply(ident,{'protocol':2,'capabilities':CAPABILITIES,
                'version':'0.2.0','synthetic':self.demo,'provider':provider_capabilities(self.config)})
        if op=='shared.complete':
            from .shared_ai import dispatch
            return dispatch(self,msg,ident)
        if isinstance(op, str) and op.startswith('kernel.'):
            from integra_kernel.rpc_bridge import dispatch_kernel_op
            if dispatch_kernel_op(self, op, msg, ident):
                return
        if op=='workflows.contract':
            from .shared_workflows import contract
            return self.reply(ident, contract())
        if op=='host_response':
            with self.pending_lock: pending=self.pending.get(msg.get('call_id'))
            if not pending or pending[0]!=msg.get('session_id'):
                raise ValueError('Unknown or expired host callback')
            try: pending[1].put_nowait(msg)
            except queue.Full: raise ValueError('Duplicate host response')
            return
        if op=='search.status':
            from . import embed
            return self.reply(ident,{'ready':embed.ready()})
        if op=='search.prepare':
            # Search by meaning. A released engine carries the model; from source this is a
            # one-time download (~90 MB, kept as ~23 MB), on a worker.
            def prepare():
                from . import embed
                try:
                    embed.prepare(lambda text: self.send({'type':'progress','message':text}))
                    self.reply(ident,{'ready':embed.ready()})
                except Exception as exc: self.error(ident,exc)
            self.start_worker(prepare); return
        if op=='verifier.status':
            from . import nli
            return self.reply(ident,{'local_ready':nli.ready()})
        if op=='verifier.prepare':
            # A released engine carries the model; from source this is a one-time download
            # (~280 MB, kept as ~72 MB), on a worker so the engine stays live.
            def prepare():
                from . import nli
                try:
                    nli.prepare(lambda text: self.send({'type':'progress','message':text}))
                    self.reply(ident,{'local_ready':nli.ready()})
                except Exception as exc: self.error(ident,exc)
            self.start_worker(prepare); return
        if op=='apple.status':
            # Whether Apple Intelligence can take jobs on this Mac, and in words why not (apple.py).
            def status():
                from . import apple
                try: self.reply(ident,apple.shared().status(fresh=True))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(status); return
        if op=='roles.status':
            # Increment 8's role settings: which backend can actually serve orchestration,
            # generation and validation, what is missing when none can, and the limits of whatever
            # is used instead (roles.py). A role label is not proof a model can perform it, so this
            # answer is built from observed facts, not from the settings that name them.
            from . import roles as role_settings
            config=RuntimeConfig.from_dict(msg['settings']) if 'settings' in msg else self.config
            assignments=msg.get('assignments') or {}
            if not isinstance(assignments,dict):
                raise ValueError('assignments must map roles to backends')
            if config.apple_goals or config.apple_build:
                def report():
                    try:
                        from . import apple
                        self.reply(ident,role_settings.resolve(config,assignments=assignments,
                                                              apple=apple.shared().status()))
                    except Exception as exc: self.error(ident,exc)
                self.start_worker(report); return
            return self.reply(ident,role_settings.resolve(config,assignments=assignments))
        if op in ('credentials.status','credentials.set','credentials.delete'):
            return self.credentials(ident,op,msg)
        if op.startswith('recurring.'):
            # The run ledger, over the wire. Server-level rather than per-session because its
            # ceiling counts runs in flight across the whole store (recurring_protocol.py).
            from .recurring_protocol import dispatch as recurring_dispatch
            if recurring_dispatch(self,op,msg,ident): return
        if op.startswith('procedures.'):
            # Increment 10's procedure store over the wire. Server-level: a procedure history is
            # shared across the vaults one person works in (procedures_protocol.py).
            from .procedures_protocol import dispatch as procedures_dispatch
            if procedures_dispatch(self,op,msg,ident): return
        if op.startswith('workers.'):
            # Increment 9's registry over the wire. Server-level, like the ledger: its ceiling
            # counts live workers across the machine, not per session (workers_protocol.py).
            from .workers_protocol import dispatch as workers_dispatch
            if workers_dispatch(self,op,msg,ident): return
        if op=='session.open':
            if type(msg.get('general',False)) is not bool: raise ValueError('general must be boolean')
            sid=uuid.uuid4().hex
            required={'vault.search','vault.read','vault.apply'}
            if not required.issubset(set(msg.get('capabilities',[]))):
                raise ValueError('Host must support vault.search, vault.read and vault.apply')
            settings=msg.get('settings',{})
            config=RuntimeConfig.from_dict({**self.config.public(),**settings})
            credentials.load([n for n in (config.key_env,JEV_KEY,EXPAND_KEY,config.verifier_key_env,
                                          'CHUTES_MANAGEMENT_KEY' if config.chutes_id else '') if n])
            overrides={}
            if self.demo:
                from .demo import DemoProvider, DemoDoubtingJudgments, DemoJudgments
                judge=DemoDoubtingJudgments if os.environ.get('INTEGRA_DEMO_DOUBT')=='1' else DemoJudgments
                overrides={'provider_factory':DemoProvider,'judge_factory':judge}
            session=Session(sid,str(msg.get('vault','')),config,
                lambda name,args,cancel:self.callback(sid,name,args,cancel),self.send,
                demo=self.demo,capabilities=msg.get('capabilities',[]),**overrides)
            session.history=carried_history(msg.get('history'))
            session.general=msg.get('general',False)
            session.index_key=index_key(msg.get('index_key'))
            self.sessions[sid]=session
            if not self.demo: session.start_indexing()
            if config.chutes_id and not self.demo:
                # A private Chutes deployment loads for minutes: start it now, before the first prompt.
                from . import chutes_power
                threading.Thread(target=chutes_power.warm,args=(config,),daemon=True).start()
            return self.reply(ident,{'session_id':sid,'settings':config.public(),'synthetic':self.demo})
        session=self.sessions.get(msg.get('session_id'))
        if not session or session.closed: raise ValueError('Unknown or closed session')
        if op.startswith('workflow.'):
            from .workorders_protocol import dispatch
            if dispatch(self, session, op, msg, ident): return
        if op=='session.close':
            session.close(); return self.reply(ident,{})
        if op == 'cancel':
            session.cancel.set(); session.proposals.clear(); return self.reply(ident,{})
        if op == 'pause':
            def pause():
                try:
                    ready = getattr(session, 'task_ready', None)
                    if ready: ready.wait(5)
                    with session.control_lock:
                        task = session.task
                        if not task or task.id != msg.get('task_id') or not session.accepting_steering or not session.lock.locked(): raise ValueError('This task is not running')
                        task.begin()
                        session.pause_requested = True
                        session.cancel.set(); session.proposals.clear()
                    self.reply(ident, {'paused': True})
                except Exception as exc: self.error(ident, exc)
            self.start_worker(pause); return
        if op=='session.mode':
            if session.lock.locked(): raise ValueError('Cancel or finish the current turn before changing mode')
            mode=msg.get('permissions','sandbox')
            if mode not in ('sandbox','full-access'): raise ValueError('Unknown permission mode')
            if type(msg.get('general',False)) is not bool: raise ValueError('general must be boolean')
            session.general=msg.get('general',False); session.permissions=mode
            return self.reply(ident,{'general':session.general,'permissions':mode})
        if op=='proposal.reject':
            def reject():
                try: session.reject(msg.get('proposal_id')); self.reply(ident,{})
                except Exception as exc: self.error(ident,exc)
            self.start_worker(reject); return
        if op in ('conversation.inspect', 'conversation.forget_rule', 'conversation.update_rule'):
            def conversation():
                if not session.lock.acquire(blocking=False):
                    return self.error(ident, ValueError('Wait for the turn to finish'))
                error=None; result=None
                try:
                    session.cancel=threading.Event(); session.tokens=0
                    session.deadline=time.monotonic()+30
                    state=session.continuity
                    state.load()
                    if op=='conversation.forget_rule': state.forget(str(msg.get('rule_id') or ''))
                    if op=='conversation.update_rule': state.update(str(msg.get('rule_id') or ''), msg.get('text'))
                    result={'rules':[dict(rule) for rule in state.data['rules']], 'edit_count':len(state.data['edits'])}
                except Exception as exc: error=exc
                finally: session.lock.release()
                # An acknowledgement means the next control request may acquire the lock.
                if error is not None: self.error(ident,error)
                else: self.reply(ident,result)
            self.start_worker(conversation); return
        if op == 'task.steer':
            def steer():
                try:
                    import uuid
                    if not isinstance(msg.get('message'), str) or not msg['message'].strip() or len(msg['message']) > 4000: raise ValueError('Give steering text of 1–4000 characters')
                    ready = getattr(session, 'task_ready', None)
                    if ready: ready.wait(5)
                    with session.control_lock:
                        task = session.task
                        if not task or task.id != msg.get('task_id') or not session.lock.locked() or not session.accepting_steering:
                            raise ValueError('This task is not running')
                        task.begin()
                        task.call('task.journal', {'task_id': task.id, 'entry': {
                            'type': 'steer', 'id': uuid.uuid4().hex, 'message': msg.get('message')}})
                    self.reply(ident, {'accepted': True, 'task_id': task.id})
                except Exception as exc: self.error(ident, exc)
            self.start_worker(steer); return
        if op=='task.inspect':
            # Reopens a task without running it: the record, reconciled against the vault (tasks.py).
            def inspect():
                try: self.reply(ident,session.inspect_task(str(msg.get('task_id') or '')[:64]))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(inspect); return
        if op=='proposal.accept':
            def accept():
                try: self.reply(ident,session.accept(msg.get('proposal_id')))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(accept); return
        if op in ('goals.staged', 'goals.resume', 'goals.checkpoint'):
            # Persistent outline/branch stages use host-owned state, never the vault's documents.
            key = (session.vault, str(msg.get('checkpoint_id') or ''))
            exclusive = op != 'goals.checkpoint'
            with self.workers_lock:
                active = exclusive and key in self.planning_active
                if exclusive and not active: self.planning_active.add(key)
            if active: return self.error(ident, ValueError('That planning checkpoint is already running'))
            def staged():
                from . import planning_checkpoints as checkpoints
                progress=lambda text:self.send({'type':'goals_progress','session_id':session.id,'request_id':ident,'message':text})
                spent=lambda kind,**data:self.send({'type':kind,'session_id':session.id,'request_id':ident,**data})
                def model():
                    if session.config.apple_goals:
                        from . import apple
                        small = apple.shared()
                        if small.status()['available']: return small
                        progress('Apple Intelligence is unavailable. Using the selected model instead.')
                    if session.config.provider == 'local':
                        from .small_local import LocalSmallModel
                        return LocalSmallModel(session.config.local_model_path)
                    return checkpoints.CompletionModel(session.provider(emit=spent), progress)
                try: self.reply(ident, checkpoints.run(session, op, msg, model, progress))
                except Exception as exc: self.error(ident, exc)
                finally:
                    if exclusive:
                        with self.workers_lock: self.planning_active.discard(key)
            try: self.start_worker(staged)
            except Exception:
                if exclusive:
                    with self.workers_lock: self.planning_active.discard(key)
                raise
            return
        if op in ('goals.plan','goals.problems','goals.grade'):
            # One completion, no tools and no turn lock: the planner can ask while the assistant works.
            # With apple_goals, Apple Intelligence's own pipeline goes first (goals_apple.py); the main
            # model takes over only when it says it should, and only if one is set up. A downloaded
            # model runs the same pipeline (small_local.py) and has nothing behind it: when the
            # pipeline cannot check its work, the person is told why rather than given unchecked work.
            def plan():
                from . import goals_service
                progress=lambda text:self.send({'type':'goals_progress','session_id':session.id,'request_id':ident,'message':text})
                spent=lambda kind,**data:self.send({'type':kind,'session_id':session.id,'request_id':ident,**data})
                try:
                    self.reply(ident,goals_service.run(session.config,op,msg,
                                                     lambda:session.provider(emit=spent),progress))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(plan); return
        if op in ('goals.coverage','goals.source_check','goals.expand','goals.repair'):
            # Staged planning over a plan that already exists (planning.py): coverage is arithmetic
            # done here, while expand and repair write one branch with the main model and keep every
            # other branch, node id and canvas position the plan already has. The small on-device
            # pipelines still write whole plans; revising one branch needs a larger model.
            def revise():
                from . import goals, planning
                progress=lambda text:self.send({'type':'goals_progress','session_id':session.id,'request_id':ident,'message':text})
                spent=lambda kind,**data:self.send({'type':kind,'session_id':session.id,'request_id':ident,**data})
                try:
                    if op in ('goals.coverage','goals.source_check'): return self.reply(ident,planning.run(op,msg,None,progress))
                    if session.config.provider=='local':
                        raise RuntimeError('Expanding or repairing one branch needs a large model. Choose a provider such as Claude in Settings → AI; the downloaded model can still write a whole plan.')
                    self.reply(ident,goals.run(op,msg,session.provider(emit=spent),progress))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(revise); return
        if op == 'courses.capabilities':
            return self.reply(ident, {'staged': True, 'compact': True, 'visuals': True, 'visualPlans': True, 'readingPages': True, 'animations': True, 'libraries': ['mermaid', 'katex', 'jsxgraph', 'smiles-drawer', 'abcjs', 'integra-svg'], 'learning': 1, 'dynamic': 1})
        if op in ('learning.turn','learning.hint','learning.assess'):
            # Dynamic learning's tutor jobs: one bounded question at a time, so downloaded models can run them.
            def tutor():
                from . import learning
                progress=lambda text:self.send({'type':'goals_progress','session_id':session.id,'request_id':ident,'message':text})
                spent=lambda kind,**data:self.send({'type':kind,'session_id':session.id,'request_id':ident,**data})
                try: self.reply(ident,learning.run(op,msg,session.provider(emit=spent),progress))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(tutor); return
        if op in ('courses.outline','courses.unitOutline','courses.unit','courses.review','courses.reviewText','courses.reading','courses.glossary','courses.lesson','courses.practice','courses.dynamicLesson','courses.dynamicPractice','courses.visual','courses.visualPlan'):
            # Compact jobs can use downloaded models; the former whole-unit formula workload still
            # requires a hosted provider. Provider construction retains accounting and memory guards.
            def write():
                from . import courses
                progress=lambda text:self.send({'type':'goals_progress','session_id':session.id,'request_id':ident,'message':text})
                spent=lambda kind,**data:self.send({'type':kind,'session_id':session.id,'request_id':ident,**data})
                try:
                    if session.config.provider=='local' and (op == 'courses.unit' or msg.get('compact') is not True):
                        raise RuntimeError('Use the compact, lesson-by-lesson course writer with a downloaded model.')
                    self.reply(ident,courses.run(op,msg,session.provider(emit=spent),progress))
                except Exception as exc: self.error(ident,exc)
            self.start_worker(write); return
        if op=='turn':
            text=msg.get('message')
            if not isinstance(text,str) or not text.strip() or len(text)>24000:
                raise ValueError('message must contain 1–24,000 characters')
            if not session.lock.acquire(blocking=False): raise ValueError('A turn is already running')
            tid=uuid.uuid4().hex
            session.prepare(tid)
            self.reply(ident,{'turn_id':tid})
            # Auto's build (`build`: the vault's purpose) with apple_build is Apple Intelligence's
            # (build_apple.py), unless it is unavailable and the main model can build instead.
            build=msg.get('build') if isinstance(msg.get('build'),str) and msg.get('build').strip() else None
            def run():
                if build and session.config.apple_build:
                    from . import apple, build_apple
                    if build_apple.run(session,tid,build.strip()[:4000],apple.shared(),
                                       fallback_ok=provider_capabilities(session.config)['configured']): return
                if build and session.config.provider=='local':
                    # A downloaded model builds the structure the way Apple Intelligence does: its own
                    # build turn with tools ran out of turns or asked for a bigger model (small_suite.py).
                    from . import build_apple, small_local
                    build_apple.run(session,tid,build.strip()[:4000],small_local.LocalSmallModel(session.config.local_model_path),fallback_ok=False)
                    return
                session.run(tid,text,msg.get('active_note'),**({'task':msg['task']} if isinstance(msg.get('task'),dict) else {}))
            self.start_worker(run); return
        raise ValueError('Unknown operation: '+str(op))

    def credentials(self,ident,op,msg):
        """Keys go into the Keychain and never come back: replies carry presence only."""
        names=[self.config.key_env,JEV_KEY,EXPAND_KEY]
        if op=='credentials.status':
            extra=msg.get('names') or []
            if not isinstance(extra,list): raise ValueError('names must be a list')
            asked=names+[credentials.check_name(n) for n in extra]
            # Presence only: a key saved in an earlier launch counts as saved without being read,
            # so opening Settings or the launcher never makes macOS ask for Keychain access.
            return self.reply(ident,{'credentials':credentials.status(asked),'keychain':credentials.available()})
        name=credentials.check_name(msg.get('name'))
        # The host decides which endpoint a key is for (the GUI's main process, never its page).
        url=credentials.jev_url() if name==JEV_KEY else webread.URL if name==EXPAND_KEY else (msg.get('base_url') or self.config.base_url)
        if op=='credentials.set': credentials.store(name,msg.get('value'),url)
        else: credentials.delete(name)
        return self.reply(ident,{'credentials':credentials.status(names+[name])})

    def error(self,ident,exc):
        self.send({'type':'response','id':ident,'ok':False,
                   'error':{'type':type(exc).__name__,'message':str(exc)}})

    def serve(self):
        try:
            for line in self.reader:
                msg={}
                try:
                    if len(line)>4_000_000: raise ValueError('Protocol message too large')
                    msg=json.loads(line)
                    if not isinstance(msg,dict): raise ValueError('Expected a JSON object')
                    self.dispatch(msg)
                except Exception as exc: self.error(msg.get('id') if isinstance(msg,dict) else None,exc)
        finally:
            self.shutdown()


def main():
    parser=argparse.ArgumentParser(description='Integra shared assistant runtime (JSONL v2)')
    parser.add_argument('--config'); parser.add_argument('--demo',action='store_true')
    args=parser.parse_args()
    from decision_plane.env import load_dotenv
    load_dotenv()
    config=RuntimeConfig.load(args.config)
    # Keys are read when a session opens (session.open), not at start: an engine started only to
    # answer Settings or the launcher never reads a secret, so it never causes an access prompt.
    if config.capture_content and config.trace_path:
        path=Path(config.trace_path).expanduser().resolve()
        if any((p/'.git').exists() for p in path.parents):
            parser.error('Content traces must be outside repositories')
    server=Server(sys.stdin,sys.stdout,config,demo=args.demo)
    def stop(signum, frame):
        raise SystemExit(128+signum)
    previous={signum:signal.signal(signum,stop) for signum in (signal.SIGTERM,signal.SIGINT)}
    try: server.serve()
    finally:
        for signum, handler in previous.items(): signal.signal(signum,handler)


if __name__=='__main__': main()
