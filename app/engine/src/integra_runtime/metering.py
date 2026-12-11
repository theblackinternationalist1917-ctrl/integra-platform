"""What every model request costs, wherever it is made from.

`meter()` wraps a provider's `complete` in place, so the turn loop, `create_plan`'s planner, Goals and
courses all report the same `accounting` row per request — failures included, which before left no
trace (a reset connection looked like a free run). The wrapped method keeps the original's signature
(`functools.wraps`), so streaming detection (`engine.accepts`) and `provider.max_tokens` are unchanged.

Dollars are computed only for a model with a price (`RuntimeConfig.prices`); otherwise `usd` stays
None and a turn's total says `cost_complete: false`. A subscription has no per-token price, so its
tokens are reported and never turned into a number they are not. Fewer tokens is not lower cost:
cached input is priced separately, so the row keeps the split.
"""
from __future__ import annotations

import functools
import time

#: List prices per million tokens, at the peak rate, checked at api-docs.deepseek.com/quick_start/pricing
#: on 2026-10-15. DeepSeek halves them off-peak, so a dollar figure from these is an upper bound.
#: A model named in `RuntimeConfig.prices` uses that entry instead.
LIST_PRICES = {
    'deepseek-flash': {'input': 0.30, 'cached_input': 0.006, 'output': 1.20},
    'deepseek-v4-pro': {'input': 1.32, 'cached_input': 0.044, 'output': 3.96},
}


def price(config, model):
    """The per-million-token prices for `model`, or None when it has none."""
    table = {**LIST_PRICES, **(getattr(config, 'prices', None) or {})}
    return table.get(model)


def usd(prices, input_tokens, cached_input_tokens, output_tokens):
    """Dollars for one request; cached input at its own rate. None without prices."""
    if not prices:
        return None
    cached = min(cached_input_tokens or 0, input_tokens or 0)
    return ((input_tokens - cached) * prices['input'] + cached * prices['cached_input']
            + output_tokens * prices['output']) / 1e6


def meter(provider, config, emit, source='reasoning', totals=None, before=None):
    """Report each `provider.complete` through `emit('accounting', ...)`. Returns the provider.

    `totals` (a callable giving the current `Totals`) counts requests still running, so a turn that
    ends with one in flight — cancelled, its row never delivered — does not claim a complete cost."""
    inner = getattr(provider, 'complete', None)
    if inner is None or getattr(inner, 'metered', False):
        return provider

    @functools.wraps(inner)
    def complete(*args, **kwargs):
        if before: before()
        started = time.monotonic()
        requested = getattr(provider, 'model', None)
        running = totals() if totals else None
        if running: running.in_flight += 1
        try:
            response = inner(*args, **kwargs)
        except Exception as exc:
            if running: running.in_flight -= 1
            emit('accounting', source=source, model=requested, ok=False, usd=None,
                 latency_ms=round((time.monotonic() - started) * 1000),
                 error_type=type(exc).__name__, http_status=getattr(exc, 'status', None))
            raise
        if running: running.in_flight -= 1
        model = requested or getattr(response, 'model', '')
        prices = price(config, model) or price(config, getattr(response, 'model', ''))
        tokens_complete = getattr(response, 'tokens_complete', True)
        emit('accounting', source=source, model=getattr(response, 'model', '') or model, ok=True,
             tokens_complete=tokens_complete,
             input_tokens=response.input_tokens, output_tokens=response.output_tokens,
             cached_input_tokens=response.cached_input_tokens,
             reasoning_output_tokens=response.reasoning_output_tokens,
             usd=usd(prices, response.input_tokens, response.cached_input_tokens, response.output_tokens) if tokens_complete else None,
             latency_ms=round((time.monotonic() - started) * 1000))
        return response

    complete.metered = True
    try:
        provider.complete = complete
    except (AttributeError, TypeError):
        pass                                    # a provider that cannot be wrapped stays unmetered
    return provider


class Totals:
    """A request's spend, summed by source from its `accounting` rows."""

    def __init__(self):
        self.sources = {}
        self.cost_complete = True
        self.tokens_complete = True
        self.in_flight = 0

    def add(self, row):
        source = self.sources.setdefault(row.get('source') or 'unknown', {
            'requests': 0, 'failed': 0, 'input_tokens': 0, 'cached_input_tokens': 0,
            'output_tokens': 0, 'latency_ms': 0, 'usd': 0.0})
        source['requests'] += 1
        if row.get('ok') is False:
            source['failed'] += 1
        if row.get('ok') is False or row.get('tokens_complete') is False:
            self.tokens_complete = False
        for key in ('input_tokens', 'cached_input_tokens', 'output_tokens', 'latency_ms'):
            source[key] += row.get(key) or 0
        if row.get('usd') is None:
            # Unpriced, or a failed request whose billing is unknown (a stream cut mid-way may be billed).
            self.cost_complete = False
        else:
            source['usd'] += row['usd']

    def summary(self):
        known = sum(s['usd'] for s in self.sources.values())
        return {'by_source': {k: {**v, 'usd': round(v['usd'], 6)} for k, v in self.sources.items()},
                **({'tokens_complete': False} if not self.tokens_complete else {}),
                'usd_known': round(known, 6), 'cost_complete': self.cost_complete and not self.in_flight,
                **({'in_flight': self.in_flight} if self.in_flight else {})}
