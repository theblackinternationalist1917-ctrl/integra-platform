"""A denied or finished training job must restore the user's deployment."""
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('lfm3_remote', ROOT / 'training/lfm3/remote.py')
remote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote)


def setup(monkeypatch, tmp_path):
    pilot = tmp_path / 'private'
    pilot.mkdir()
    original = {'name': 'original', 'public': False}
    (pilot / 'rollback.json').write_text(json.dumps(original))
    monkeypatch.setattr(remote, 'PILOT', pilot)
    monkeypatch.setattr(remote, 'identity', lambda: remote.EXPECTED)
    monkeypatch.setattr(remote, 'snapshot', lambda: {
        'name': 'huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated'})
    monkeypatch.setattr(remote, 'payload', lambda source: {'name': 'training'})
    deployed = []
    monkeypatch.setattr(remote, 'deploy', lambda data: deployed.append(data))
    return pilot, original, deployed


def test_zero_job_quota_restores_disabled_configuration(monkeypatch, tmp_path):
    pilot, original, deployed = setup(monkeypatch, tmp_path)

    def request(method, path, *args, **kwargs):
        if path == '/users/me':
            return {'balance': 4.57}
        if path.startswith('/jobs/'):
            assert method == 'POST'
            raise remote.APIError(429, 'Daily job quota exceeded: job_quota=0 and total_quota=0')
        if path.startswith('/chutes/'):
            return {'disabled': True, 'jobs': []}
        raise AssertionError((method, path))

    monkeypatch.setattr(remote, 'request', request)
    remote.run(tmp_path / 'source.py')
    record = json.loads((pilot / 'run.json').read_text())
    assert deployed == [{'name': 'training'}, original]
    assert record['restored_disabled'] is True
    assert record['balance_before'] == record['balance_after'] == 4.57
    assert 'job_id' not in record
    assert '429' in record['error']


def test_finished_at_without_status_completes_and_does_not_cancel(monkeypatch, tmp_path):
    pilot, original, deployed = setup(monkeypatch, tmp_path)
    job_id = '806750b2-ac26-4d39-a343-2b0123d50f03'

    def request(method, path, *args, **kwargs):
        assert method != 'DELETE', 'A completed job must not be cancelled'
        if path == '/users/me':
            return {'balance': 4.57}
        if path.startswith('/jobs/') and method == 'POST':
            return {'job_id': job_id}
        if path == '/jobs/' + job_id:
            return {'finished_at': '2026-10-28T20:00:00Z', 'active': False,
                    'result': {'status': 'completed'}, 'output_files': {}}
        if path.startswith('/chutes/'):
            return {'disabled': True, 'jobs': []}
        raise AssertionError((method, path))

    monkeypatch.setattr(remote, 'request', request)
    remote.run(tmp_path / 'source.py')
    record = json.loads((pilot / 'run.json').read_text())
    assert record['final_status'] == 'complete'
    assert record['restored_disabled'] is True
    assert deployed[-1] == original
