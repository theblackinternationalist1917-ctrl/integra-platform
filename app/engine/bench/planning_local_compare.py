#!/usr/bin/env python3
"""Fresh paired local planning observations. Requires an existing model; never downloads or pays.

One pair per subject is exploratory, not a reliability estimate. Same model/server and source inputs;
whole-plan output allowance and the staged 4096-token fit window remain their real algorithm budgets.
"""
import argparse
import hashlib
import json
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))
from integra_runtime import goals, goals_apple
from integra_runtime.providers import LocalProvider
from integra_runtime.small_local import LocalSmallModel
from local_live import SERVER, Watch, free_percent
from local_pipeline import Fixed
from planning_compare import diagnose
from small_suite import SUBJECTS


def run(model, output, seconds):
    if not model.is_file() or model.suffix != '.gguf': raise ValueError('Select an already downloaded GGUF')
    if free_percent() < 30: raise RuntimeError('Less than 30% memory free; model was not loaded')
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0)); port = listener.getsockname()[1]
    output.parent.mkdir(parents=True, exist_ok=True)
    command = [str(SERVER), '-m', str(model), '--host', '127.0.0.1', '--port', str(port), '-c', '16384',
               '-ngl', '99', '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '--parallel', '1',
               '--jinja', '--reasoning-budget', '0']
    record = {'kind': 'fresh local paired exploratory observations', 'started': datetime.now(timezone.utc).isoformat(),
              'model': model.name, 'server_context': 16384, 'staged_fit_window': 4096, 'deadline_seconds': seconds,
              'inference_usd': 0, 'rows': [], 'limits': ['One pair per subject, no statistical quality claim.',
              'Different algorithm output budgets; runtime comparison is descriptive only.',
              'Content presence and source labels do not prove semantic correctness.'],
              'source_sha256': {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
                                for p in sorted((ROOT / 'src/integra_runtime').glob('*.py'))}}
    log = output.with_suffix('.server.log').open('w')
    server = watch = timer = None
    deadline = threading.Event()
    def expire():
        deadline.set()
        if server.poll() is None: server.kill()
    try:
        server = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
        watch = Watch(server)
        timer = threading.Timer(seconds, expire)
        timer.daemon = True; timer.start()
        for _ in range(120):
            if server.poll() is not None: raise RuntimeError('Local server stopped while loading')
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=1) as response:
                    if response.status == 200: break
            except OSError: time.sleep(.5)
        else: raise RuntimeError('Local server failed to start')
        small = LocalSmallModel(model, server=Fixed(port))
        provider = LocalProvider(model='local', api_key='', base_url=f'http://127.0.0.1:{port}/v1', timeout=120, max_tokens=8192)
        for index, subject in enumerate(SUBJECTS):
            request = {'request': subject['plan'], 'horizon_days': 28, 'today': '2026-10-16', 'problem_sets': True,
                       'sources': [{'name': subject['name'], 'text': subject['text']}]}
            # Alternate which algorithm runs first; keep each complete output and each failure.
            for arm in (('whole', 'staged') if index % 2 == 0 else ('staged', 'whole')):
                if server.poll() is not None: raise RuntimeError('Local server stopped (deadline or memory guard)')
                started = time.monotonic()
                row = {'arm': arm, 'subject': subject['name'], 'input': request, 'progress': []}
                print(arm, subject['name'], 'started', flush=True)
                try:
                    result = (goals.run('goals.plan', request, provider, row['progress'].append) if arm == 'whole'
                              else goals_apple.run('goals.plan', request, small, row['progress'].append))
                    row.update(ok=True, value=result, diagnostics=diagnose(result['plan'], subject['name']))
                except Exception as exc: row.update(ok=False, error=f'{type(exc).__name__}: {exc}')
                row['seconds'] = round(time.monotonic() - started, 3)
                record['rows'].append(row)
                output.write_text(json.dumps(record, indent=2) + '\n')
                print(arm, subject['name'], row['ok'], row['seconds'], flush=True)
    except Exception as exc:
        record['aborted'] = str(exc)
    finally:
        if timer: timer.cancel()
        if server is not None:
            if server.poll() is None: server.kill()
            server.wait()
        log.close()
        if deadline.is_set(): record.setdefault('aborted', 'Benchmark deadline reached')
        record.update(finished=datetime.now(timezone.utc).isoformat(), deadline_reached=deadline.is_set(),
                      peak_bytes=watch.peak if watch else None,
                      lowest_free_percent=watch.lowest if watch else None,
                      memory_guard_tripped=watch.tripped if watch else False)
        output.write_text(json.dumps(record, indent=2) + '\n')
    return record


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--seconds', type=int, default=480)
    args = parser.parse_args()
    if args.seconds < 1: parser.error('--seconds must be positive')
    result = run(args.model, args.output, args.seconds)
    sys.exit(1 if result.get('aborted') or len(result['rows']) != 6 else 0)
