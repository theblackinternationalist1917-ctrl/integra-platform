"""A private Chutes deployment switched on by the request that needs it and off when it gives up.

Offline: the chat endpoint is an injected `http_post`, and the switch is a recording stand-in.
"""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from integra_runtime import chutes_power
from integra_runtime.config import RuntimeConfig
from integra_runtime.execution import Cancelled
from integra_runtime.providers import ProviderError

CHUTE = '43954014-b231-5783-b52f-1f8f8e49a319'
BASE = 'https://someone-model.chutes.ai/v1'
COLD = (503, b'{"detail":"No instances available (yet) for chute_id=\'x\'"}')
ANSWER = (200, json.dumps({'model': 'm', 'choices': [{'message': {'content': 'hi'}, 'finish_reason': 'stop'}],
                          'usage': {'prompt_tokens': 1, 'completion_tokens': 1}}).encode())


class Switch:
    def __init__(self): self.calls = []
    def on(self): self.calls.append('on')
    def off(self): self.calls.append('off')
    def touch(self): pass
    def schedule_off(self): pass


def provider(replies, monkeypatch, **hooks):
    monkeypatch.setattr(chutes_power, 'POLL', 0)
    made = chutes_power.ChutesProvider(model='m', api_key='k', base_url=BASE,
                                       http_post=lambda *a: replies.pop(0))
    made.power = Switch(); made.streaming = False
    for name, hook in hooks.items(): setattr(made, name, hook)
    return made


def test_cold_deployment_is_switched_on_and_the_request_answered(monkeypatch):
    loads = []
    made = provider([COLD, COLD, ANSWER], monkeypatch, loading=lambda: loads.append(1))
    assert made.complete([{'role': 'user', 'content': 'hello'}]).text == 'hi'
    assert made.power.calls == ['on', 'on'] and len(loads) == 2


def test_a_start_that_never_comes_is_called_off(monkeypatch):
    monkeypatch.setattr(chutes_power, 'COLD_START_WAIT', -1)
    made = provider([COLD], monkeypatch)
    with pytest.raises(ProviderError, match='switched off'):
        made.complete([{'role': 'user', 'content': 'hello'}])
    assert made.power.calls == ['off']


def test_cancelling_while_it_starts_switches_it_off(monkeypatch):
    made = provider([COLD], monkeypatch, cancelled=lambda: True)
    monkeypatch.setattr(chutes_power, 'POLL', 1)
    with pytest.raises(Cancelled):
        made.complete([{'role': 'user', 'content': 'hello'}])
    assert made.power.calls == ['on', 'off']


def test_other_errors_are_not_mistaken_for_a_cold_start(monkeypatch):
    made = provider([(503, b'{"detail":"overloaded"}')], monkeypatch)
    with pytest.raises(ProviderError, match='overloaded'):
        made.complete([{'role': 'user', 'content': 'hello'}])
    assert made.power.calls == []


def test_chutes_id_only_for_a_chutes_endpoint():
    base = {'provider': 'openai-compatible', 'key_env': 'CHUTES_API_KEY', 'model': 'm'}
    assert RuntimeConfig.from_dict({**base, 'base_url': BASE, 'chutes_id': CHUTE}).chutes_id == CHUTE
    with pytest.raises(ValueError):
        RuntimeConfig.from_dict({**base, 'base_url': 'https://api.deepseek.com', 'chutes_id': CHUTE})
    with pytest.raises(ValueError):
        RuntimeConfig.from_dict({**base, 'base_url': BASE, 'chutes_id': 'not-a-uuid'})


def test_idle_switch_off_respects_use_by_any_process(tmp_path, monkeypatch):
    power = chutes_power.Power(CHUTE, None)
    power.stamp = tmp_path / 'stamp.json'
    offs = []
    monkeypatch.setattr(power, 'off', lambda: offs.append(1))
    monkeypatch.setattr(power, 'schedule_off', lambda: offs.append('later'))
    power.touch(); power.off_if_idle()
    assert offs == ['later']
    power.stamp.write_text(json.dumps({'used': 0})); power.off_if_idle()
    assert offs == ['later', 1]


def test_opening_a_session_warms_the_deployment(monkeypatch):
    calls = []
    monkeypatch.setenv(chutes_power.MANAGEMENT_KEY, 'management-key')
    monkeypatch.setattr(chutes_power.Power, 'on', lambda self: calls.append('on'))
    monkeypatch.setattr(chutes_power.Power, 'schedule_off', lambda self: calls.append('timer'))
    monkeypatch.setattr(chutes_power.Power, 'touch', lambda self: None)
    config = RuntimeConfig.from_dict({'provider': 'openai-compatible', 'key_env': 'CHUTES_API_KEY', 'model': 'm',
                                      'base_url': BASE, 'chutes_id': CHUTE})
    chutes_power.warm(config)
    assert calls == ['on', 'timer']
