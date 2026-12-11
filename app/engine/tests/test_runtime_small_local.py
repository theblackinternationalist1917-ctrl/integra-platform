"""The local small model's status and lifetime, measured rather than asserted.

`LocalSmallModel` is the downloaded model behind `apple.AppleModel`'s interface. Its status used to
answer `available: True` unconditionally, so a person whose `.gguf` had been moved — or whose copy of
Integra carried no llama.cpp runtime — was told their model was ready and then had every turn fail
for the reason the status had just denied. The base class asks a running helper what it can do; this
client has nothing to ask, so the facts that decide it are the two the next call will depend on: the
file is on disk and is a `.gguf`, and a runtime binary is present.

Nothing here starts a model: a status that had to load gigabytes to answer would be a lifecycle
defect of its own, and every test below hands a recording server in to prove it was not touched.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))

from integra_runtime import small_local


class Alive:
    """A process that is still running, in the one method the status asks of it."""

    def poll(self):
        return None


class Recorder:
    """A stand-in for `local_server.LocalServer` that records what was asked of it.

    It carries the three attributes `_live()` reads (`process`, `model`, `unloaded`) because a fake
    that lacks a field the new code touches makes the test fail on its first line, and because
    `stop()` here mirrors `stop_locked()`: the real one clears both the process and the model, so a
    fake that left them set would report a model warm after it had been released.
    """

    def __init__(self):
        self.ensured, self.touched, self.stopped = [], 0, 0
        self.process, self.model, self.unloaded = None, None, None

    def ensure(self, model_path):
        self.ensured.append(model_path)
        self.process, self.model = Alive(), Path(str(model_path))
        return 'http://127.0.0.1:9/v1'

    def touch(self):
        self.touched += 1

    def stop(self):
        self.stopped += 1
        self.process, self.model = None, None


def nothing_was_started(server):
    """The claim every status test owes: answering a status does not load a model.

    Asserted against the recorder every time, not only where the test was written to prove it — the
    gate showed that a status which started inference on an invalid file passed all seven tests while
    one of them held a recorder it never read.
    """
    assert server.ensured == [], 'a status call reached ensure() and started a model'
    assert server.touched == 0, 'a status call touched the server as if it had served a request'


@pytest.fixture
def model_file(tmp_path):
    """A file that the status will accept, in the shape the app downloads models in."""
    path = tmp_path / 'qwen-0.8b.gguf'
    path.write_bytes(b'GGUF\x00')
    return path


@pytest.fixture
def runtime(tmp_path, monkeypatch):
    """A runtime that exists, so a test that is about something else is not about the runtime."""
    binary = tmp_path / 'llama-server'
    binary.write_text('#!/bin/sh\nexit 0\n')
    monkeypatch.setenv('INTEGRA_LLAMA_SERVER', str(binary))
    return binary


def test_a_model_that_is_not_on_this_computer_is_unavailable_and_nothing_is_started(tmp_path, runtime):
    server = Recorder()
    client = small_local.LocalSmallModel(str(tmp_path / 'moved.gguf'), server=server)
    status = client.status(fresh=True)
    assert status['available'] is False
    assert status['reason'] == 'unavailable'
    assert 'moved.gguf' in status['message'] and 'Local models' in status['message']
    nothing_was_started(server)


def test_a_file_that_is_not_a_gguf_is_not_read_as_a_model(tmp_path, runtime):
    other = tmp_path / 'notes.txt'
    other.write_text('not a model')
    server = Recorder()
    status = small_local.LocalSmallModel(str(other), server=server).status(fresh=True)
    assert status['available'] is False and status['reason'] == 'unavailable'
    nothing_was_started(server)


def test_no_model_chosen_is_said_in_words_rather_than_answered_available(runtime):
    server = Recorder()
    status = small_local.LocalSmallModel('', server=server).status(fresh=True)
    assert status['available'] is False
    assert status['reason'] == 'unavailable' and 'No local model is chosen' in status['message']
    nothing_was_started(server)


def test_without_a_runtime_the_model_is_unavailable_even_when_the_file_is_there(model_file, tmp_path, monkeypatch):
    # A *named* runtime that does not exist: `server_path()` returns the variable unchecked, so this
    # asserts the reading that catches it rather than the variable's presence.
    monkeypatch.setenv('INTEGRA_LLAMA_SERVER', str(tmp_path / 'absent' / 'llama-server'))
    server = Recorder()
    status = small_local.LocalSmallModel(str(model_file), server=server).status(fresh=True)
    assert status['available'] is False
    assert status['reason'] == 'noHelper' and 'llama.cpp' in status['message']
    nothing_was_started(server)


def test_a_model_on_disk_with_a_runtime_is_available_and_still_starts_nothing(model_file, runtime):
    server = Recorder()
    status = small_local.LocalSmallModel(str(model_file), server=server).status(fresh=True)
    assert status == {'available': True, 'reason': None, 'context': small_local.WINDOW, 'message': None,
                      'warm': False, 'unloaded': None}
    nothing_was_started(server)


def test_the_status_is_cached_until_it_is_asked_fresh(model_file, runtime):
    server = Recorder()
    client = small_local.LocalSmallModel(str(model_file), server=server)
    assert client.status()['available'] is True
    model_file.unlink()
    assert client.status()['available'] is True, 'the cached answer stands for its window'
    # Warmth is not part of that window: it is a fact about the process, so the cached call still
    # reads it fresh. A model this server is holding reads warm while `available` is still cached.
    server.process, server.model = Alive(), model_file
    assert client.status()['warm'] is True, 'a loaded model is warm even inside the cache window'
    server.process = None
    assert client.status()['warm'] is False, 'a released model is not warm just because the answer was cached'
    assert client.status(fresh=True)['available'] is False
    nothing_was_started(server)


def test_stopping_the_model_releases_the_server_it_was_using(model_file, runtime):
    server = Recorder()
    client = small_local.LocalSmallModel(str(model_file), server=server)
    server.process, server.model = Alive(), model_file
    assert client.status(fresh=True)['warm'] is True, 'the reading this test starts from'
    client.stop()
    client.stop()
    assert server.stopped == 2, 'a stop must reach the server each time it is asked, and stay harmless'
    after = client.status()
    assert after['available'] is True, 'a released model still starts on the next call'
    assert after['warm'] is False, 'a stopped model must not read as loaded'
    assert after['unloaded'] is None, 'a plain stop is not an unload for a reason'
