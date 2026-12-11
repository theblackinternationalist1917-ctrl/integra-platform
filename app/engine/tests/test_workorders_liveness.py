"""A stuck adapter cannot leave its coordinator running forever or cause a duplicate call."""
from dataclasses import replace
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

import pytest

from integra_runtime import workorders as work
from integra_runtime.providers import OpenAICompatibleProvider
from test_workorders import Host, Provider, definition, execute, session


def test_stuck_request_stops_coordinator_but_retains_receipt_and_blocks_duplicate(tmp_path):
    entered, release, finished = threading.Event(), threading.Event(), threading.Event()
    def hold(context, result):
        entered.set(); release.wait(5); return result
    host, provider = Host(tmp_path), Provider(hold)
    s = session(host, provider); s.config = replace(s.config, timeout=.05)
    results = []
    def run():
        try: results.append(execute(s))
        finally: finished.set()
    runner = threading.Thread(target=run)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(1, {'max_requests': 1})})
        runner.start(); assert entered.wait(2)
        assert finished.wait(1), 'coordinator still waits on the stuck provider'
        stopped = results[0]
        assert stopped['state'] == 'interrupted' and 'completion timeout' in stopped['error']
        assert stopped['orders'][0]['result'] is None and stopped['active'] is None
        assert stopped['usage']['requests'] == 1 and len(stopped['usage']['in_flight']) == 1
        assert work.in_flight() and len(provider.calls) == 1
        with pytest.raises(work.Stopped, match='still finishing'): execute(s)
        assert len(provider.calls) == 1
        release.set()
        for _ in range(200):
            if not work.in_flight(): break
            threading.Event().wait(.01)
        assert not work.in_flight()
        settled = work.Journal(s, 'research').read()
        assert settled['state'] == 'interrupted' and settled['orders'][0]['result'] is None
        assert settled['usage']['in_flight'] == [] and settled['usage']['requests'] == 1
        assert settled['usage']['input_tokens'] == 10 and settled['usage']['output_tokens'] == 5
        assert settled['usage']['tokens_complete'] and settled['usage']['cost_complete']
        assert execute(s)['state'] == 'budget_exhausted'
        assert len(provider.calls) == 1
    finally:
        release.set()
        if runner.ident: runner.join(2)
        s.close()


def test_local_request_keeps_its_existing_longer_timeout(tmp_path):
    def slower_than_remote_timeout(context, result):
        threading.Event().wait(.08); return result
    host, provider = Host(tmp_path), Provider(slower_than_remote_timeout)
    s = session(host, provider); s.config = replace(s.config, provider='local', timeout=.02)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(1)})
        assert execute(s)['state'] == 'completed'
        assert len(provider.calls) == 1
    finally: s.close()


def test_trickling_http_response_cannot_keep_workflow_running_past_completion_timeout(tmp_path):
    entered, release = threading.Event(), threading.Event()
    requests = []
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def do_POST(self):
            requests.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
            context = json.loads(requests[-1]['messages'][-1]['content'])
            answer = {'decision': 'complete', 'reason': 'Fixture',
                'artifact': {'name': 'Draft 0', 'content': 'Private draft'},
                'evidence': [{'path': p, 'revision': row['revision'], 'quote': row['content']}
                             for p, row in context['sources'].items()]}
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
            entered.set()
            try:
                # Every socket read makes progress; the configured socket timeout never fires.
                for _ in range(200):
                    self.wfile.write(b' '); self.wfile.flush()
                    if release.wait(.01): break
                self.wfile.write(json.dumps({'choices': [{'message': {'content': json.dumps(answer)}}],
                    'usage': {'prompt_tokens': 10, 'completion_tokens': 5}}).encode())
            except (BrokenPipeError, ConnectionResetError): pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    serving = threading.Thread(target=server.serve_forever); serving.start()
    provider = OpenAICompatibleProvider(model='fixture', api_key='synthetic',
        base_url=f'http://127.0.0.1:{server.server_port}/v1', timeout=.1)
    host = Host(tmp_path); s = session(host, provider); s.config = replace(s.config, timeout=.1)
    results, done = [], threading.Event()
    def run():
        try: results.append(execute(s))
        finally: done.set()
    runner = threading.Thread(target=run)
    try:
        work.create(s, {'workflow_id': 'research', 'definition': definition(1)})
        runner.start(); assert entered.wait(2)
        assert done.wait(1), 'trickling bytes bypassed the completion deadline'
        assert results[0]['state'] == 'interrupted' and len(requests) == 1
        assert work.in_flight() and results[0]['orders'][0]['result'] is None
        release.set()
        for _ in range(200):
            if not work.in_flight(): break
            threading.Event().wait(.01)
        assert not work.in_flight()
        settled = work.Journal(s, 'research').read()
        assert settled['usage']['requests'] == 1 and settled['usage']['in_flight'] == []
        assert settled['usage']['tokens_complete'] and settled['usage']['input_tokens'] == 10
        assert settled['state'] == 'interrupted' and settled['orders'][0]['result'] is None
    finally:
        release.set()
        if runner.ident: runner.join(3)
        s.close(); server.shutdown(); server.server_close(); serving.join(2)
