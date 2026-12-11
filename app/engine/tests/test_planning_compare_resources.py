"""A failed benchmark startup must not leave a model process or log open."""
from unittest.mock import Mock

import pytest

import planning_local_compare as bench


@pytest.mark.parametrize('failure', ['spawn', 'monitor'])
def test_startup_failure_reaps_owned_process_and_closes_log(tmp_path, monkeypatch, failure):
    model = tmp_path / 'small.gguf'
    model.write_bytes(b'GGUF')
    output = Mock()
    log = output.with_suffix.return_value.open.return_value
    server = Mock()
    server.poll.return_value = None
    monkeypatch.setattr(bench, 'free_percent', lambda: 100)
    monkeypatch.setattr(bench.subprocess, 'Popen', Mock(side_effect=OSError('spawn failed')) if failure == 'spawn'
                        else Mock(return_value=server))
    monkeypatch.setattr(bench, 'Watch', Mock(side_effect=RuntimeError('memory monitor failed')))
    result = bench.run(model, output, 10)
    assert 'failed' in result['aborted']
    assert result['finished'] and result['rows'] == []
    log.close.assert_called_once()
    if failure == 'monitor':
        server.kill.assert_called_once()
        server.wait.assert_called_once()
    else:
        server.kill.assert_not_called()
