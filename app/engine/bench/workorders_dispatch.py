"""Keyless frozen-engine proof: setup refusal versus failure after HTTP dispatch."""
import hashlib
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from integra_runtime.workorders_store import Store


def main(engine, output):
    output.mkdir(parents=True, exist_ok=True)
    report = {'engine_sha256': hashlib.sha256(engine.read_bytes()).hexdigest(), 'upstream_requests': 0,
              'synthetic_receipts': True, 'passed': False, 'local_http_requests': 0,
              'started_at': datetime.now(timezone.utc).isoformat()}
    child = None
    with tempfile.TemporaryDirectory(prefix='integra-dispatch-') as scratch:
        store = Store(Path(scratch) / 'private')
        records, events = {}, []
        mode = {'fail': False}
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                context = json.loads(body['messages'][-1]['content'])
                report['local_http_requests'] += 1
                if mode['fail']:
                    self.send_response(503); self.end_headers(); self.wfile.write(b'{"error":{"message":"Injected dispatched failure"}}'); return
                answer = {'decision': 'complete', 'reason': 'Scripted dispatch proof', 'uncertainties': [],
                    'artifact': {'name': context['assignment']['criteria']['artifact'], 'content': 'Private fixture draft'},
                    'evidence': [{'path': name, 'revision': source['revision'], 'quote': source['content']}
                                 for name, source in context['sources'].items()]}
                raw = json.dumps({'model': 'deepseek-flash', 'choices': [{'message': {'role': 'assistant',
                    'content': json.dumps(answer)}, 'finish_reason': 'stop'}],
                    'usage': {'prompt_tokens': 10, 'completion_tokens': 5}}).encode()
                self.send_response(200); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        server.daemon_threads = True
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        inbox, sequence = queue.Queue(), 0
        def send(value):
            child.stdin.write(json.dumps({'v': 2, **value}) + '\n'); child.stdin.flush()
        def pump():
            row = inbox.get(timeout=15)
            if row is None: raise RuntimeError('Engine exited during proof')
            if row.get('type') == 'host_request':
                name, args = row['name'], row['arguments']
                if name.startswith('workflow.'): result = store.handle(name, args)
                elif name == 'vault.read': result = {'exists': True, 'content': 'Assigned fixture source.'}
                else: raise AssertionError('Unexpected host operation: ' + name)
                send({'op': 'host_response', 'call_id': row['call_id'], 'session_id': row['session_id'], 'result': result})
            elif row.get('type') == 'response': records[row['id']] = row
            else: events.append(row)
        def command(op, **args):
            nonlocal sequence
            sequence += 1; ident = str(sequence); send({'op': op, 'id': ident, **args})
            while ident not in records: pump()
            reply = records.pop(ident); assert reply['ok'], reply
            return reply['result']
        def terminal(key, start):
            while not any(e.get('type') == 'workflow_progress' and e.get('workflow_id') == key and
                          e.get('state') != 'running' for e in events[start:]): pump()
        def close():
            nonlocal child
            if child is None: return
            child.terminate()
            try: child.wait(timeout=5)
            except subprocess.TimeoutExpired: child.kill(); child.wait(timeout=5)
            child.stdin.close(); child.stdout.close(); child = None
        def open_engine(credential):
            nonlocal child, inbox
            inbox = queue.Queue()
            env = {name: os.environ[name] for name in ('PATH', 'HOME', 'LANG', 'TMPDIR') if name in os.environ}
            env['INTEGRA_CREDENTIAL_BINDINGS'] = json.dumps({'DISPATCH_PROBE_API_KEY': f'127.0.0.1:{server.server_port}'})
            if credential: env['DISPATCH_PROBE_API_KEY'] = 'fixture-only-not-a-secret'
            child = subprocess.Popen([str(engine)], cwd=scratch, env=env, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            stream, target = child.stdout, inbox
            def read():
                for line in stream: target.put(json.loads(line))
                target.put(None)
            threading.Thread(target=read, daemon=True).start()
            command('hello')
            return command('session.open', vault=scratch,
                capabilities=['vault.search', 'vault.read', 'vault.apply', 'workflow.read', 'workflow.write'],
                settings={'provider': 'openai-compatible', 'model': 'deepseek-flash', 'key_env': 'DISPATCH_PROBE_API_KEY',
                    'base_url': f'http://127.0.0.1:{server.server_port}/v1', 'timeout': 5, 'verifier': 'rules'})['session_id']
        spec = {'objective': 'Dispatch accounting proof', 'budget': {'max_requests': 1, 'max_tokens': 100, 'max_usd': 1},
                'orders': [{'id': 'draft', 'question': 'Read assigned source', 'rationale': 'Fixture', 'inputs': ['a.md'],
                            'depends_on': [], 'criteria': {'artifact': 'Draft'}}]}
        try:
            sid = open_engine(False)
            command('workflow.create', session_id=sid, workflow_id='setup', definition=spec)
            start = len(events); command('workflow.run', session_id=sid, workflow_id='setup'); terminal('setup', start)
            before = command('workflow.inspect', session_id=sid, workflow_id='setup')['workflow']
            assert before['state'] == 'interrupted' and before['usage']['requests'] == 0
            assert before['usage']['in_flight'] == [] and before['usage']['tokens_complete'] and before['usage']['cost_complete']
            assert report['local_http_requests'] == 0
            report['setup_refusal'] = before
            close(); sid = open_engine(True)
            start = len(events); command('workflow.run', session_id=sid, workflow_id='setup'); terminal('setup', start)
            resumed = command('workflow.inspect', session_id=sid, workflow_id='setup')['workflow']
            assert resumed['state'] == 'completed' and resumed['usage']['requests'] == 1
            assert resumed['usage']['in_flight'] == [] and report['local_http_requests'] == 1
            report['resumed'] = resumed
            mode['fail'] = True
            command('workflow.create', session_id=sid, workflow_id='network', definition=spec)
            start = len(events); command('workflow.run', session_id=sid, workflow_id='network'); terminal('network', start)
            failed = command('workflow.inspect', session_id=sid, workflow_id='network')['workflow']
            assert failed['state'] == 'interrupted' and failed['usage']['requests'] == 1
            assert not failed['usage']['tokens_complete'] and not failed['usage']['cost_complete']
            report['dispatched_failure'] = failed
            start = len(events); command('workflow.run', session_id=sid, workflow_id='network'); terminal('network', start)
            blocked = command('workflow.inspect', session_id=sid, workflow_id='network')['workflow']
            assert blocked['state'] == 'needs_input' and report['local_http_requests'] == 2
            report.update(blocked_retry=blocked, passed=True)
        finally:
            close(); server.shutdown(); server.server_close(); worker.join(timeout=5)
            report['finished_at'] = datetime.now(timezone.utc).isoformat()
            (output / 'result.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'passed': report['passed'], 'local_http_requests': report['local_http_requests'], 'upstream_requests': 0}))


if __name__ == '__main__': main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
