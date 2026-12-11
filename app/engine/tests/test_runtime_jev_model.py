"""The model of record is configuration, and a judgment says which model answered.

`decision_plane.batch` fires every request at the moving `jev-latest` alias, so before this a
judgment's receipt named whatever the backend chose and the assistant could not be pinned to an
evaluated version at all — increment 8's *"add configurable evaluated Jev versions rather than
depending on a moving alias"*. The pin is now `RuntimeConfig.jev_model`, and the half that makes
it honest is the second test: a backend that answers with a different model is still usable, and
it is *named*, so a receipt cannot present the alias's judgment as the pinned version's.
"""
import pytest

from integra_runtime.config import RuntimeConfig
from integra_runtime.judgments import Judgments

ANSWERS = lambda questions: {'answers': {k: {'type': 'noul', 'noul': .99} for k in questions},
                             'usage': {'input_tokens': 10}}


def judged(model_key=None):
    """(Judgments, events, seen) over a transport that records the model it was asked for."""
    events, seen = [], []

    class Transport:
        def send(self, state, questions, model):
            seen.append(model)
            answer = ANSWERS(questions)
            if model_key is not None:
                answer['model'] = model_key
            return answer

    def emit(name, **fields):
        events.append((name, fields))

    return Judgments(RuntimeConfig(jev_model=PIN), emit, transport=Transport()), events, seen


PIN = 'jev-2026-08'
CLAIM = 'Friday is the deadline [e1111111111111111].'
SOURCES = [{'id': 'e1111111111111111', 'text': 'The deadline is Friday.'}]


def test_a_pinned_version_is_the_model_the_request_names_and_the_receipt_records():
    judge, events, seen = judged()
    assert judge.model == PIN and judge.pinned is True
    assert judge.answer(CLAIM, SOURCES) is True
    # The behavior, not only the bookkeeping: the request itself carried the pinned version.
    assert seen == [PIN]
    rows = [fields for name, fields in events if name == 'decision']
    assert rows and rows[-1]['model'] == PIN
    assert rows[-1]['model_requested'] == PIN
    assert rows[-1]['model_pinned'] is True
    assert rows[-1]['model_matches_requested'] is True
    assert rows[-1]['model_note'] == ''
    accounting = [fields for name, fields in events if name == 'accounting']
    assert accounting and accounting[-1]['model_requested'] == PIN
    assert accounting[-1]['model_matches_requested'] is True


def test_a_backend_serving_another_model_is_named_not_read_as_the_pin():
    judge, events, seen = judged(model_key='jev-latest')
    # The judgment is still usable — the policy did not change — but it is not the pinned one.
    assert judge.answer(CLAIM, SOURCES) is True
    assert seen == [PIN]
    row = [fields for name, fields in events if name == 'decision'][-1]
    assert row['model'] == 'jev-latest'
    assert row['model_requested'] == PIN
    assert row['model_matches_requested'] is False
    assert PIN in row['model_note'] and 'jev-latest' in row['model_note']
    assert judge.model_note(type('R', (), {'model': 'jev-latest'})) == (
        f'the judgment was computed by jev-latest, not the model of record {PIN}')
    assert judge.model_note(type('R', (), {'model': PIN})) == ''


def test_no_pin_means_the_alias_and_a_malformed_pin_is_refused_at_the_config():
    judge = Judgments(RuntimeConfig(), lambda *a, **k: None,
                      transport=type('T', (), {'send': lambda *a: {}})())
    assert RuntimeConfig().jev_model == ''
    assert judge.model == 'jev-latest' and judge.pinned is False
    assert RuntimeConfig.from_dict({'jev_model': PIN}).jev_model == PIN
    for bad in ('  jev-2026-08', 'jev 2026 08', '-jev', 'x' * 65, 'jev\n2026'):
        with pytest.raises(ValueError):
            RuntimeConfig.from_dict({'jev_model': bad})
