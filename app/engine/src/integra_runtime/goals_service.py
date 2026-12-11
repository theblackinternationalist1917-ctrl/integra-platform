"""Shared generation policy for dedicated Goals requests and the assistant's checked planner.

The caller owns cancellation, accounting and persistence. Downloaded models keep the measured small
pipeline; Apple may fall back to a configured provider; hosted models keep whole-plan generation.
"""
from . import goals, goals_apple
from .providers import provider_capabilities


def run(config, op, message, make_provider, progress, cancel_check=lambda: None):
    cancel_check()
    if config.apple_goals:
        from . import apple
        try:
            return goals_apple.run(op, message, apple.shared(), progress, cancel_check=cancel_check)
        except goals_apple.Fallback as why:
            cancel_check()
            if not provider_capabilities(config)['configured']:
                raise RuntimeError(str(why)) from None
            progress(f'{why}. Using {config.model} instead.')
    if config.provider == 'local':
        from .small_local import LocalSmallModel
        try:
            cancel_check()
            return goals_apple.run(op, message, LocalSmallModel(config.local_model_path), progress, cancel_check=cancel_check)
        except goals_apple.Fallback as why:
            raise RuntimeError(str(why)) from None
    cancel_check()
    return goals.run(op, message, make_provider(), progress, cancel_check=cancel_check)
