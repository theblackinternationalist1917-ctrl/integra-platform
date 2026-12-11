"""Read, temporarily update, run and restore the existing private Chutes identity.

All deployments explicitly reject new deployment fees. Never creates an identity
or accepts a top-up. Uses the private management key without printing it.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

STATE = Path.home() / '.local/share/integra-chutes'
PILOT = STATE / 'lfm3-pilot'
EXPECTED = '43954014-b231-5783-b52f-1f8f8e49a319'


class APIError(RuntimeError):
    def __init__(self, status, detail):
        self.status = status
        super().__init__(f'Chutes HTTP {status}: {str(detail)[:400]}')


def request(method, path, data=None, *, text=False, binary=False):
    if not path.startswith('/') or '://' in path:
        raise ValueError('Only the fixed Chutes API host is allowed')
    key = os.environ.get('CHUTES_MANAGEMENT_KEY') or (STATE / 'management.key').read_text().strip()
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **kw):
            return None
    req = urllib.request.Request('https://api.chutes.ai' + path, method=method,
        data=None if data is None else json.dumps(data).encode(),
        headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json',
                 'X-Chutes-Version': '0.6.9'})
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=40) as response:
            content = response.read()
        if binary:
            return content
        raw = content.decode()
        return raw if text else json.loads(raw)
    except urllib.error.HTTPError as exc:
        # Do not log arbitrary server responses, which can contain credentials.
        detail = f'HTTP {exc.code}; response body withheld'
        raw = exc.read()
        save_private(PILOT / 'last-api-error.json', {'status': exc.code,
                     'path': path, 'body': raw.decode(errors='replace')[:50000]})
        if exc.code in (402, 429):
            try:
                body = json.loads(raw)
                raw_detail = str(body.get('detail', ''))
                if any(term in raw_detail.lower() for term in ('quota', 'deployment fee', 'balance')):
                    detail = raw_detail
            except Exception:
                pass
        raise APIError(exc.code, detail) from None


def save_private(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.write_text(json.dumps(value, indent=2))
    path.chmod(0o600)


def payload(source):
    spec = importlib.util.spec_from_file_location(source.stem, source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    app = module.chute
    app = getattr(app, 'chute', app)
    return {'name': app.name, 'tagline': app.tagline, 'readme': app.readme,
        'logo_id': None, 'image': app.image if isinstance(app.image, str) else app.image.uid,
        'public': False, 'standard_template': app.standard_template,
        'node_selector': app.node_selector.model_dump(), 'filename': source.name,
        'ref_str': f'{source.stem}:chute', 'code': source.read_text(),
        'concurrency': app.concurrency, 'max_instances': app.max_instances,
        'scaling_threshold': app.scaling_threshold, 'shutdown_after_seconds': app.shutdown_after_seconds,
        'allow_external_egress': app.allow_external_egress, 'encrypted_fs': app.encrypted_fs,
        'tee': app.tee, 'lock_modules': app.lock_modules, 'revision': app.revision,
        'cords': [{'method': c._method, 'path': c.path, 'public_api_path': c.public_api_path,
                   'public_api_method': c._public_api_method, 'stream': c._stream,
                   'function': c._func.__name__, 'input_schema': c.input_schema,
                   'output_schema': c.output_schema, 'output_content_type': c.output_content_type,
                   'minimal_input_schema': c.minimal_input_schema, 'passthrough': c._passthrough}
                  for c in app._cords],
        'jobs': [{'ports': [p.model_dump() for p in job.ports], 'timeout': job.timeout,
                  'name': job.name, 'upload': job.upload} for job in app._jobs]}


def identity():
    ident = str(uuid.UUID(json.loads((STATE / 'deployment.json').read_text())['chute_id']))
    if ident != EXPECTED:
        raise RuntimeError('The configured deployment is not the reviewed Integra deployment')
    return ident


def snapshot():
    ident = identity()
    current = request('GET', '/chutes/' + ident)
    if not current.get('disabled') or current.get('hot'):
        raise RuntimeError('Existing deployment must be disabled and cold before the pilot')
    if (PILOT / 'rollback.json').exists():
        rollback = json.loads((PILOT / 'rollback.json').read_text())
        matches = False
        for attempt in range(8):
            if request('GET', '/chutes/code/' + ident, text=True) == rollback['code']:
                matches = True
                break
            if attempt < 7:
                time.sleep(5)  # source reads can retain the provider's 30-second cache
        if not matches:
            raise RuntimeError('Deployment source changed since snapshot; review before reusing the rollback')
        return current
    source = request('GET', '/chutes/code/' + ident, text=True)
    PILOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    original = PILOT / 'original.py'
    original.write_text(source); original.chmod(0o600)
    original_payload = payload(original)
    if original_payload['name'] != current['name']:
        raise RuntimeError('Snapshot identity mismatch')
    save_private(PILOT / 'rollback.json', original_payload)
    save_private(PILOT / 'original-state.json', current)
    return current


def deploy(data):
    ident = identity()
    original = json.loads((PILOT / 'rollback.json').read_text())
    if data['name'] != original['name'] or data['public'] is not False:
        raise RuntimeError('Refusing a new or public deployment identity')
    answer = request('POST', '/chutes/?accept_fee=false', data)
    if answer.get('chute_id') != ident:
        raise RuntimeError('Chutes returned an unexpected deployment identity')
    request('PUT', '/chutes/' + ident, {'disabled': True})
    return answer


def run(source):
    current = snapshot()
    ident = identity()
    if current['name'] != 'huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated':
        raise RuntimeError('Unexpected existing model alias')
    training_payload = payload(source)
    save_private(PILOT / 'training-payload.json', training_payload)
    job_id, changed = None, False
    record = {'existing_chute_id': ident, 'new_fee_accepted': False,
              'mode': 'two-step infrastructure smoke; not a completed model fine-tune'}
    try:
        balance = request('GET', '/users/me').get('balance')
        record['balance_before'] = balance
        if balance is None or balance < 1:
            raise RuntimeError('Need at least $1 existing balance for this bounded smoke')
        # Mark before dispatch: a lost response may still have changed the deployment.
        changed = True
        deploy(training_payload)
        print('Updated existing deployment; new fee acceptance remained false.', flush=True)
        job = request('POST', f'/jobs/{ident}/train', {'smoke': True, '_disk_gb': 20})
        job_id = job.get('job_id')
        if not job_id:
            raise RuntimeError('Chutes did not return a job identifier')
        record['job_id'] = job_id
        print('Training smoke job submitted:', job_id, flush=True)
        deadline = time.monotonic() + 720  # includes a bounded wait for allocation
        last_status = None
        while time.monotonic() < deadline:
            state = request('GET', '/jobs/' + job_id)
            save_private(PILOT / 'job-state.json', state)
            # Current JobResponse omits its internal status field. finished_at is
            # set only after the job's artifact-upload finalization.
            status = 'finished' if state.get('finished_at') else 'active' if state.get('active') else 'pending'
            if status != last_status:
                print('Job status:', status, 'active:', state.get('active'), flush=True)
                last_status = status
            if state.get('finished_at'):
                record['result'] = state.get('result')
                result = state.get('result')
                good = isinstance(result, dict) and result.get('status') == 'completed'
                record['final_status'] = 'complete' if good else 'failed'
                destination = Path('build/lfm3-finetune/results') / str(uuid.UUID(job_id))
                for file_id, info in (state.get('output_files') or {}).items():
                    name = Path(info['filename'])
                    if name.is_absolute() or '..' in name.parts or not info.get('uploaded'):
                        raise RuntimeError('Job output contains an invalid path or incomplete upload')
                    target = destination / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(request('GET', f'/jobs/{job_id}/download/{file_id}', binary=True))
                record['download_directory'] = str(destination)
                return
            time.sleep(10)
        raise TimeoutError('GPU job did not complete within the bounded pilot window')
    except Exception as exc:
        record['error'] = str(exc)
        print(type(exc).__name__ + ': ' + str(exc), flush=True)
    finally:
        if job_id:
            try:
                state = request('GET', '/jobs/' + job_id)
                save_private(PILOT / 'job-state.json', state)
                if not state.get('finished_at'):
                    request('DELETE', '/jobs/' + job_id)
                    record['cancelled_pending_job'] = True
            except Exception as exc:
                record['job_cleanup_error'] = str(exc)
        if changed:
            try:
                deploy(json.loads((PILOT / 'rollback.json').read_text()))
                state = request('GET', '/chutes/' + ident)
                record['restored_disabled'] = bool(state.get('disabled'))
                record['restored_jobs'] = state.get('jobs')
                print('Original Qwen configuration restored; disabled:', state.get('disabled'), flush=True)
            except Exception as exc:
                record['restore_error'] = str(exc)
                print('RESTORE NEEDS ATTENTION:', str(exc), flush=True)
        try:
            record['balance_after'] = request('GET', '/users/me').get('balance')
        except Exception:
            pass
        save_private(PILOT / 'run.json', record)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('action', choices=['snapshot', 'inspect', 'run', 'restore'])
    ap.add_argument('--source', type=Path, default=Path('build/lfm3-finetune/lfm3_training.py'))
    args = ap.parse_args()
    if args.action == 'snapshot':
        state = snapshot()
        print(json.dumps({'chute_id': state['chute_id'], 'disabled': state['disabled'], 'snapshot': str(PILOT)}))
    elif args.action == 'inspect':
        data = payload(args.source)
        print(json.dumps({k: v for k, v in data.items() if k not in ('code', 'cords')}, indent=2))
    elif args.action == 'restore':
        deploy(json.loads((PILOT / 'rollback.json').read_text()))
        print('Original deployment restored and disabled.')
    else:
        run(args.source)
        record = json.loads((PILOT / 'run.json').read_text())
        if record.get('error') or record.get('restore_error') or record.get('job_cleanup_error'):
            raise SystemExit(1)
        if record.get('final_status') not in ('complete', 'completed', 'done'):
            raise SystemExit(1)
