"""Judgement backends other than the one the thresholds were fitted on.

Two rules hold for anything in here, and they are what makes pluggable safe rather than
merely convenient:

1. **A backend returns answer-shaped data, never a decision.** `normalize()` and
   `validate_answers()` run on its output exactly as they do on a live Jev response, so the
   boundary is one boundary. A backend that validated its own output would be a second
   contract, and "the plane" would stop naming anything in particular.
2. **A backend declares how its answers were labelled.** `backend` and `reliability` ride
   onto the `BatchResult`, the trace row and the wire line, so a number computed against a
   substituted backend is never mistaken for one computed against the model of record —
   and `reliability` states what is *known* (evidence), not how good the model is.
"""

from .openai_compat import (
    AnswerShapeError,
    BackendError,
    OpenAICompatTransport,
    answers_schema,
    parse_answers,
    parse_completion,
)

__all__ = [
    "OpenAICompatTransport",
    "BackendError",
    "AnswerShapeError",
    "answers_schema",
    "parse_answers",
    "parse_completion",
]
