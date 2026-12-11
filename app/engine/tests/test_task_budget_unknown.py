from types import SimpleNamespace
import pytest
from integra_runtime.tasks import TaskRun, BudgetExhausted
from integra_runtime.metering import Totals
from integra_runtime.config import RuntimeConfig


def task(budget, model='fixture', prices=None):
    session = SimpleNamespace(turn_id='t', config=RuntimeConfig(model=model, prices=prices or {}))
    return TaskRun(session, {'id': 'budget', 'budget': budget}, 'question')


def test_dollar_cap_refuses_an_unpriced_first_request():
    run = task({'max_usd': 1})
    with pytest.raises(BudgetExhausted, match='unpriced'): run.check_budget(Totals())


def test_unknown_token_receipt_prevents_another_capped_request():
    totals = Totals(); totals.add({'source': 'reasoning', 'tokens_complete': False, 'input_tokens': 0, 'output_tokens': 0, 'usd': None})
    assert totals.summary()['tokens_complete'] is False
    run = task({'max_tokens': 100})
    with pytest.raises(BudgetExhausted, match='unknown'): run.check_budget(totals)
    run.record = {'usage': {'tokens_complete': False}}
    with pytest.raises(BudgetExhausted, match='unknown'): run.check_budget(Totals())


def test_per_run_budget_and_period_remaining_are_not_free_on_resume():
    run = task({'max_tokens': 50})
    run.spent['tokens'] = 50
    with pytest.raises(BudgetExhausted, match='reached'): run.check_budget(Totals())


def test_budget_admission_precedes_provider_dispatch_and_creates_no_fake_usage():
    from integra_runtime.metering import meter
    calls, rows = [], []
    def denied(): raise BudgetExhausted('Stop before dispatch')
    provider = SimpleNamespace(model='fixture', complete=lambda *a: calls.append('sent'))
    meter(provider, RuntimeConfig(), lambda *a, **k: rows.append(k), before=denied)
    with pytest.raises(BudgetExhausted): provider.complete([])
    assert calls == [] and rows == []


def test_budget_admission_also_fences_remote_checker_requests():
    from integra_runtime.judgments import Judgments
    calls = []
    transport = SimpleNamespace(backend='fixture', send=lambda *a, **k: calls.append('sent'))
    def emit(kind, **data):
        if kind == 'before_request': raise BudgetExhausted('Stop before checker')
    judge = Judgments(RuntimeConfig(), emit, transport)
    with pytest.raises(BudgetExhausted): judge.transport.send({}, {}, 'fixture')
    assert calls == []
