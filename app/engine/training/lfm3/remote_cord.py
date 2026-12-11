"""Bounded training invocation on the existing deployment's normal cord runtime.

Uses ordinary private-endpoint authorization/billing. Does not override any quota
or entitlement. Restores the disabled original model after success or failure.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import os
import re
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import remote


class EndpointUnavailable(RuntimeError):
    """Provider explicitly reports that it could not dispatch the request."""


def endpoint(slug, path, data, *, stream=False):
    if not re.fullmatch(r'[a-z0-9-]+', slug) or path not in ('/train', '/training_health'):
        raise ValueError('Unexpected private endpoint')
    key = os.environ.get('CHUTES_MANAGEMENT_KEY') or (remote.STATE / 'management.key').read_text().strip()
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    # Existing vLLM identities route streaming cords only when explicitly requested.
    body = {**data, 'stream': True} if stream else data
    headers = {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}
    if stream:
        headers['X-Chutes-Trace'] = 'true'
    request = urllib.request.Request(f'https://{slug}.chutes.ai{path}', data=json.dumps(body).encode(), headers=headers)
    try:
        response = urllib.request.build_opener(NoRedirect).open(request, timeout=40)
    except urllib.error.HTTPError as exc:
        # Keep diagnostics private; never echo arbitrary credential-bearing responses.
        raw = exc.read().decode(errors='replace')
        remote.save_private(remote.PILOT / 'cord-api-error.json', {'status': exc.code,
                            'body': raw[:10000]})
        if raw == '{"detail":"No infrastructure available to serve request"}':
            raise EndpointUnavailable('No infrastructure available to serve request') from None
        raise RuntimeError(f'Private endpoint returned HTTP {exc.code}') from None
    if stream:
        return response
    with response:
        return json.load(response)


def frames(response):
    """Accept the raw SSE endpoint or the provider's standard result envelope."""
    traces = []
    dispatched = False
    for line in response:
        line = line.decode().strip()
        if not line or line.startswith(':') or line == 'data: [DONE]':
            continue
        if line.startswith('data: '):
            line = line[6:]
        value = json.loads(line)
        if isinstance(value, dict) and value.get('trace'):
            if str(value['trace'].get('message', '')).startswith('attempting to query target='):
                dispatched = True
            traces.append(value['trace'])
            remote.save_private(remote.PILOT / 'cord-dispatch-trace.json', traces[-40:])
            continue
        if isinstance(value, dict) and 'error' in value:
            remote.save_private(remote.PILOT / 'cord-stream-error.json', value)
            if not dispatched and value['error'] in ('infra_overload', 'No infrastructure available to serve request'):
                raise EndpointUnavailable('Provider could not dispatch the training request')
            raise RuntimeError('Provider reported a streaming invocation error')
        if isinstance(value, dict) and 'result' in value and 'event' not in value:
            value = value['result']
        if isinstance(value, str):
            value = value.strip()
            if value.startswith('data: '):
                value = value[6:]
            value = json.loads(value)
        if isinstance(value, dict) and value.get('event'):
            yield value


def receive(response, destination, deadline):
    destination.mkdir(parents=True, exist_ok=True)
    artifact = destination / 'artifacts.zip.part'
    metadata, result = None, None
    position, digest = 0, hashlib.sha256()
    last_progress = 0
    with artifact.open('wb') as output:
        for frame in frames(response):
            if time.monotonic() > deadline:
                raise TimeoutError('Bounded training invocation deadline exceeded')
            event = frame['event']
            if event == 'started':
                print('Training function started.', flush=True)
            elif event == 'progress':
                remote.save_private(remote.PILOT / 'cord-progress.json', frame)
                if time.monotonic() - last_progress >= 25:
                    print('Training progress:', frame.get('log_tail', '')[-250:].replace('\r', ' '), flush=True)
                    last_progress = time.monotonic()
            elif event == 'artifact_start':
                if metadata is not None or not 0 <= frame['bytes'] <= 512 * 2**20:
                    raise ValueError('Invalid or repeated artifact header')
                metadata = frame
            elif event == 'artifact_chunk':
                if metadata is None or frame['offset'] != position:
                    raise ValueError('Missing artifact header or out-of-order chunk')
                chunk = base64.b64decode(frame['data'], validate=True)
                if position + len(chunk) > metadata['bytes']:
                    raise ValueError('Artifact larger than announced size')
                output.write(chunk); digest.update(chunk); position += len(chunk)
            elif event == 'complete':
                result = frame['result']
    if metadata is None or result is None or position != metadata['bytes'] or digest.hexdigest() != metadata['sha256']:
        raise ValueError('Incomplete or corrupt training artifacts')
    archive = destination / 'artifacts.zip'
    artifact.replace(archive)
    with zipfile.ZipFile(archive) as z:
        for member in z.infolist():
            path = Path(member.filename)
            if path.is_absolute() or '..' in path.parts:
                raise ValueError('Unsafe artifact path')
        z.extractall(destination / 'outputs')
    return result


def ensure_disabled(ident):
    response = remote.request('PUT', '/chutes/' + ident, {'disabled': True})
    if response.get('disabled') is not True:
        raise RuntimeError('Chutes did not confirm the disable request')
    # A GET can briefly show cached metadata after a successful update.
    for _ in range(5):
        state = remote.request('GET', '/chutes/' + ident)
        if state.get('disabled'):
            return state
        time.sleep(2)
    raise RuntimeError('Could not verify disabled state after the update')


def restore_original(ident):
    original = json.loads((remote.PILOT / 'rollback.json').read_text())
    last_error = None
    for attempt in range(3):
        try:
            ensure_disabled(ident)
            try:
                remote.deploy(original)
            except remote.APIError as exc:
                if exc.status != 409:  # identical source/version is already restored
                    raise
            return ensure_disabled(ident)
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(3)
    raise last_error


def run(source, *, smoke=True, startup_seconds=180):
    state = remote.snapshot()
    ident = remote.identity()
    body = remote.payload(source)
    if body['jobs'] or len(body['cords']) != 2:
        raise ValueError('Expected two normal endpoints and no Job registrations')
    record = {'existing_chute_id': ident, 'transport': 'cord', 'new_fee_accepted': False,
              'smoke': smoke}
    changed = False
    try:
        record['balance_before'] = remote.request('GET', '/users/me').get('balance')
        if record['balance_before'] is None or record['balance_before'] < 1:
            raise RuntimeError('Need at least $1 existing balance for this bounded attempt')
        changed = True
        remote.deploy(body)
        remote.request('PUT', '/chutes/' + ident, {'disabled': False, 'max_instances': 1, 'shutdown_after_seconds': 60})
        print('Existing deployment updated with private training endpoints; no new deployment fee accepted.', flush=True)
        deadline = time.monotonic() + startup_seconds + 600
        provision_deadline = time.monotonic() + startup_seconds
        while True:
            try:
                warmup = remote.request('GET', '/chutes/warmup/' + ident + '?quick=true')
            except (urllib.error.URLError, TimeoutError, OSError):
                if time.monotonic() >= provision_deadline:
                    raise
                print('Transient network error during GPU startup; retrying within the existing deadline.', flush=True)
                time.sleep(3)
                continue
            remote.save_private(remote.PILOT / 'cord-warmup.json', warmup)
            print('GPU startup:', warmup.get('status'), 'instances:', warmup.get('instance_count'), flush=True)
            if warmup.get('status') == 'hot':
                break
            if time.monotonic() >= provision_deadline:
                raise TimeoutError(f'No GPU became ready within the {startup_seconds}-second allocation window')
            time.sleep(15)
        metadata = remote.request('GET', '/chutes/' + ident)
        slug = metadata['slug']
        health = endpoint(slug, '/training_health', {})
        record['environment'] = health
        print('GPU environment:', json.dumps(health), flush=True)
        if not health.get('cuda'):
            raise RuntimeError('Training endpoint has no CUDA GPU')
        destination = Path('build/lfm3-finetune/results') / ('cord-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))
        # A health invocation can briefly occupy the sole dispatch slot after its
        # response. Retry only explicit no-dispatch failures, never an arbitrary
        # disconnect after training could have started.
        time.sleep(3)
        for attempt in range(4):
            try:
                with endpoint(slug, '/train', {'smoke': smoke}, stream=True) as response:
                    result = receive(response, destination, deadline)
                break
            except EndpointUnavailable:
                if attempt == 3:
                    raise
                print('Provider dispatch slot unavailable; retrying in 10 seconds.', flush=True)
                time.sleep(10)
        record.update(result=result, download_directory=str(destination))
        print('Training result:', result.get('status'), flush=True)
    except Exception as exc:
        record['error'] = type(exc).__name__ + ': ' + str(exc)
        print(record['error'], flush=True)
    finally:
        if changed:
            try:
                state = restore_original(ident)
                record['restored_disabled'] = bool(state.get('disabled'))
                record['restored_hot'] = bool(state.get('hot'))
                print('Original configuration restored; disabled:', state.get('disabled'), flush=True)
            except Exception as exc:
                record['restore_error'] = str(exc)
                print('RESTORE NEEDS ATTENTION:', str(exc), flush=True)
        try:
            record['balance_after'] = remote.request('GET', '/users/me').get('balance')
        except Exception:
            pass
        remote.save_private(remote.PILOT / 'cord-run.json', record)
        remote.save_private(remote.PILOT / ('cord-run-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '.json'), record)
    return record


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=Path('build/lfm3-finetune/lfm3_training_cord.py'))
    parser.add_argument('--pilot', action='store_true', help='40 steps rather than the default two-step smoke')
    parser.add_argument('--startup-seconds', type=int, default=180)
    args = parser.parse_args()
    if not 30 <= args.startup_seconds <= 600:
        parser.error('Startup window must be between 30 and 600 seconds')
    record = run(args.source, smoke=not args.pilot, startup_seconds=args.startup_seconds)
    if record.get('error') or record.get('restore_error') or record.get('result', {}).get('status') != 'completed':
        raise SystemExit(1)
