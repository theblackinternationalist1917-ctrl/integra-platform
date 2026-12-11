"""Streaming training artifacts must be complete and verified before extraction."""
import base64
import hashlib
import importlib.util
import io
import json
import sys
import time
import zipfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parents[1] / 'training/lfm3'
sys.path.insert(0, str(HERE))
import remote_cord


def stream(data, checksum=None):
    frames = [{'event': 'artifact_start', 'bytes': len(data),
               'sha256': checksum or hashlib.sha256(data).hexdigest()},
              {'event': 'artifact_chunk', 'offset': 0, 'data': base64.b64encode(data).decode()},
              {'event': 'complete', 'result': {'status': 'completed'}}]
    return [(f'data: {json.dumps(frame)}\n\n').encode() for frame in frames]


def archive(name='metrics.json'):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as z:
        z.writestr(name, '{"global_step": 2}')
    return buffer.getvalue()


def test_download_checks_hash_and_extracts_real_artifact(tmp_path):
    result = remote_cord.receive(stream(archive()), tmp_path, time.monotonic() + 5)
    assert result['status'] == 'completed'
    assert json.loads((tmp_path / 'outputs/metrics.json').read_text())['global_step'] == 2


def test_corrupt_artifact_is_not_extracted(tmp_path):
    with pytest.raises(ValueError, match='corrupt'):
        remote_cord.receive(stream(archive(), '0' * 64), tmp_path, time.monotonic() + 5)
    assert not (tmp_path / 'outputs').exists()


def test_traversal_artifact_is_rejected(tmp_path):
    with pytest.raises(ValueError, match='Unsafe artifact path'):
        remote_cord.receive(stream(archive('../outside.json')), tmp_path, time.monotonic() + 5)
    assert not (tmp_path.parent / 'outside.json').exists()


def test_streaming_request_sets_flag_required_by_existing_vllm_gateway(monkeypatch):
    monkeypatch.setenv('CHUTES_MANAGEMENT_KEY', 'test-only-not-a-real-key')
    requests = []

    class Opener:
        def open(self, request, **kwargs):
            requests.append(json.loads(request.data))
            return io.BytesIO()

    monkeypatch.setattr(remote_cord.urllib.request, 'build_opener', lambda *a: Opener())
    with remote_cord.endpoint('example-private', '/train', {'smoke': True}, stream=True):
        pass
    assert requests == [{'smoke': True, 'stream': True}]


def test_disable_verification_tolerates_cached_get_then_confirms(monkeypatch):
    observed = iter([{'disabled': True}, {'disabled': False}, {'disabled': True, 'hot': False}])
    monkeypatch.setattr(remote_cord.remote, 'request', lambda *a, **kw: next(observed))
    monkeypatch.setattr(remote_cord.time, 'sleep', lambda *a: None)
    assert remote_cord.ensure_disabled('example-id') == {'disabled': True, 'hot': False}


def test_stream_failure_after_dispatch_is_not_classified_as_safe_to_retry(monkeypatch, tmp_path):
    monkeypatch.setattr(remote_cord.remote, 'PILOT', tmp_path)
    events = [{'trace': {'message': 'attempting to query target=example'}},
              {'error': 'No infrastructure available to serve request'}]
    data = [(f'data: {json.dumps(event)}\n').encode() for event in events]
    with pytest.raises(RuntimeError) as caught:
        list(remote_cord.frames(data))
    assert not isinstance(caught.value, remote_cord.EndpointUnavailable)


def test_busy_response_without_dispatch_can_be_retried(monkeypatch, tmp_path):
    monkeypatch.setattr(remote_cord.remote, 'PILOT', tmp_path)
    data = [b'data: {"error":"infra_overload"}\n']
    with pytest.raises(remote_cord.EndpointUnavailable):
        list(remote_cord.frames(data))
