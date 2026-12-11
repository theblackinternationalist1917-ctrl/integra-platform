"""A judgement backend for any OpenAI-compatible endpoint, so a key nobody can get is not
a prerequisite for using the plane.

`transport.LiveTransport` speaks TypeSafe/Jev, which is what every threshold in
`policy.THRESHOLDS` was fitted on and what the triage gate measured. That is fine for this
repo and useless for anyone the owner hands the free tier to: the free tier is
bring-your-own-key, and nobody in the audience can obtain a Jev key. So the plane gets a
second backend that talks chat-completions to whatever endpoint the owner already pays for.

**Three things this backend deliberately does not do.**

1. **It does not weaken the boundary.** It returns an *answer-shaped dict*, exactly like a
   recorded fixture does, so `batch.normalize()` and `batch.validate_answers()` run on it
   unchanged. A model that names a choice outside its criteria, invents a question id or
   skips one is refused as a `BadResponse` carrying the call's own cost — the same guard,
   the same failure, one layer below the policy. A second backend with its own weaker
   validation would be a second contract, and then nothing in this repo would be true of
   "the plane".
2. **It does not invent confidence.** Jev returns a *native* distribution: `confidence` is
   a property of the model's own probabilities. A chat model's confidence is a number it
   wrote down, which is a different kind of evidence. The schema therefore makes the
   distribution a required output, and `parse_answers` refuses an answer with no usable
   distribution rather than defaulting to certainty — a defaulted `confidence` of 1.0 would
   sail through `accept_min_confidence = 0.60` and quietly turn the plane into a rubber
   stamp, which is the single most dangerous way this backend could fail.
3. **It does not price itself.** `usd` is Jev's published rate multiplied by input tokens.
   Applying that arithmetic to somebody else's endpoint would print a dollar figure that is
   not a fact about their invoice. So the backend declares no price, `BatchResult.priced`
   goes False, and the trace and the wire say "unpriced" instead of "$0.000000" — a zero
   that reads as free.

**Labelled by evidence, not by reputation.** `reliability` says what is *known* about this
backend's answers in this repo, which is nothing: they have not been compared with Jev's,
the thresholds were not fitted on them, and no gate has measured them. Calling that
"less reliable" would be an unmeasured claim about quality; calling it `unmeasured` is a
statement of fact about evidence, and it is the one a reader can act on.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable

#: (url, headers, payload, timeout) -> (status, body bytes). The one seam tests replace, so
#: the whole backend is exercised offline and keyless. Mirrors `demo_agent.providers`, which
#: the plane must not import — the plane is installable without the demo host.
HttpPost = Callable[[str, dict[str, str], dict[str, Any], float], "tuple[int, bytes]"]

DEFAULT_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL = "gpt-4o-mini"
#: Not urllib's default: several gateways reject `Python-urllib/3.x` outright.
USER_AGENT = "decision-plane/0.1"
KEY_ENV = "OPENAI_API_KEY"
BASE_URL_ENV = "OPENAI_BASE_URL"
MODEL_ENV = "OPENAI_MODEL"


class BackendError(RuntimeError):
    """The endpoint refused, or could not be reached. Carries the status when there was one."""

    def __init__(self, status: int, body: str, *, model: str = "") -> None:
        where = model or "backend"
        if status == 0:
            super().__init__(f"transport failure from {where}: {body}")
        else:
            super().__init__(f"HTTP {status} from {where}: {body}")
        self.status = status
        self.body = body


class AnswerShapeError(ValueError):
    """The completion arrived and answered nothing usable. Refused, never defaulted."""


def answers_schema(questions: dict[str, dict]) -> dict[str, Any]:
    """A JSON Schema for one battery's answers, derived from the battery itself.

    Derived rather than written by hand, and that is the point: a hand-written schema would
    be a second statement of what a battery is, free to drift from `QuestionSpec`. This
    reads the same specs the wire does, so a new question cannot be asked without also being
    required in the reply.

    `additionalProperties: false` and a full `required` list at every level, which is what
    strict structured-output modes want; the choice enum is the question's own criteria and
    the score range is its own level count.
    """
    properties: dict[str, Any] = {}
    for qid, q in questions.items():
        kind = q.get("type")
        if kind == "noul":
            properties[qid] = {
                "type": "object",
                "properties": {
                    "type": {"const": "noul"},
                    "noul": {"type": "number", "minimum": 0, "maximum": 1},
                },
                "required": ["type", "noul"],
                "additionalProperties": False,
            }
        elif kind == "choice":
            options = list((q.get("criteria") or {}).keys())
            if not options:
                raise AnswerShapeError(f"choice question {qid!r} has no criteria to choose from")
            properties[qid] = {
                "type": "object",
                "properties": {
                    "type": {"const": "choice"},
                    "choice": {"type": "string", "enum": options},
                    # Required, because a chat model's confidence is a number it writes down
                    # and a one-hot invented here would be certainty it never claimed.
                    "probabilities": {
                        "type": "object",
                        "properties": {o: {"type": "number", "minimum": 0, "maximum": 1} for o in options},
                        "required": options,
                        "additionalProperties": False,
                    },
                },
                "required": ["type", "choice", "probabilities"],
                "additionalProperties": False,
            }
        elif kind == "score":
            levels = list(q.get("criteria") or [])
            if len(levels) < 2:
                raise AnswerShapeError(f"score question {qid!r} has fewer than two levels")
            properties[qid] = {
                "type": "object",
                "properties": {
                    "type": {"const": "score"},
                    "score": {"type": "number", "minimum": 0, "maximum": len(levels) - 1},
                    "probabilities": {
                        "type": "object",
                        "properties": {
                            str(i): {"type": "number", "minimum": 0, "maximum": 1}
                            for i in range(len(levels))
                        },
                        "required": [str(i) for i in range(len(levels))],
                        "additionalProperties": False,
                    },
                },
                "required": ["type", "score", "probabilities"],
                "additionalProperties": False,
            }
        else:
            raise AnswerShapeError(f"question {qid!r} has unknown type {kind!r}")
    return {
        "type": "object",
        "properties": properties,
        "required": sorted(properties),
        "additionalProperties": False,
    }


def render_state(state: dict[str, Any]) -> str:
    """The state as the model sees it: canonical JSON, once."""
    return json.dumps(state, sort_keys=True, indent=2, default=str)


def render_questions(questions: dict[str, dict]) -> str:
    """The battery as the model sees it — the same instructions and criteria the wire carries.

    The wording is not re-phrased for this backend. A judgment asked in different words is a
    different judgment, and then the two backends could not be compared at all.
    """
    lines: list[str] = []
    for qid, q in questions.items():
        kind = q.get("type")
        lines.append(f"- {qid} ({kind}): {q.get('instructions', '')}")
        criteria = q.get("criteria")
        if isinstance(criteria, dict):
            for option, description in criteria.items():
                lines.append(f"    * {option}: {description}")
        elif isinstance(criteria, list):
            for i, level in enumerate(criteria):
                lines.append(f"    * {i}: {level}")
        if kind == "noul":
            lines.append('    (answer with a probability in [0, 1] as "noul")')
        elif kind == "choice":
            lines.append('    (pick one option as "choice", and give a probability for every option)')
        else:
            lines.append('    (give the level you judge as "score", and a probability for every level)')
    return "\n".join(lines)


SYSTEM_PROMPT = (
    "You are a structured judgment engine. You are given a STATE as JSON and a list of "
    "QUESTIONS about it. Answer every question exactly as its instructions state, using only "
    "the STATE and the criteria given. Do not explain, do not add questions, and do not omit "
    "any: reply with one JSON object matching the provided schema, keyed by question id. "
    "For a yes/no question return a probability, not a bare true/false. For a choice, pick "
    "one option and give a probability for every option that reflects how the STATE reads."
)


class OpenAICompatTransport:
    """Chat-completions over plain HTTP, behind the plane's `Transport` seam.

    Same shape as any other transport: `send(state, questions, model) -> raw`, where `raw` is
    an answer-bearing dict. Everything above this line is unchanged, which is what
    pluggable means here — no policy, no spec and no test in this repo knows which backend
    answered.
    """

    #: What answered, and what is known about it here. Read by `batch.ask` onto the
    #: `BatchResult` so the trace and the wire carry it to a reader.
    backend = "openai-compatible"
    reliability = "unmeasured"
    reliability_note = (
        "answers from a chat model with no native distribution: not compared with Jev's, no "
        "threshold fitted on them, no gate measured them. The probabilities are self-reported."
    )
    #: No price: `usd` is Jev's rate applied to input tokens, and applying it here would
    #: print a dollar figure that is not a fact about this endpoint's invoice.
    usd_per_input_token = None

    def __init__(
        self,
        model: str | None = None,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        http_post: HttpPost | None = None,
        timeout: float = 120.0,
        temperature: float = 0.0,
        max_tokens: int | None = None,
    ) -> None:
        import os

        self.model = model or os.environ.get(MODEL_ENV) or DEFAULT_MODEL
        self.base_url = (base_url or os.environ.get(BASE_URL_ENV) or DEFAULT_BASE_URL).rstrip("/")
        self.api_key = api_key if api_key is not None else os.environ.get(KEY_ENV, "")
        self._post = http_post or _default_http_post
        self.timeout = timeout
        # Zero by default: a judgment asked twice should not answer differently because of
        # sampling, and a plane whose decisions move run to run cannot be measured at all.
        self.temperature = temperature
        self.max_tokens = max_tokens

    def is_local(self) -> bool:
        """A model served on this machine (llama.cpp, LM Studio, MLX) needs no key."""
        from urllib.parse import urlsplit

        return (urlsplit(self.base_url).hostname or "") in ("localhost", "127.0.0.1", "::1")

    def headers(self) -> dict[str, str]:
        base = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
        if self.api_key:
            return {**base, "Authorization": f"Bearer {self.api_key}"}
        if self.is_local():
            return base
        raise RuntimeError(
            f"{KEY_ENV} is not set and no api_key was passed. This backend is live-only, and a "
            "remote endpoint needs a key; tests must inject `http_post` and never reach this path."
        )

    def payload(self, state: dict, questions: dict, model: str) -> dict[str, Any]:
        schema = answers_schema(questions)
        body: dict[str, Any] = {
            "model": model or self.model,
            "temperature": self.temperature,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"STATE:\n{render_state(state)}\n\n"
                        f"QUESTIONS:\n{render_questions(questions)}\n\n"
                        "Answer every question id. Reply with JSON only."
                    ),
                },
            ],
            # Structured output where the endpoint supports it. A gateway that ignores this
            # still gets the shape asked for in the prompt, and either way the answer is
            # validated by `batch.validate_answers` before any policy sees it.
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "judgments", "strict": True, "schema": schema},
            },
        }
        if self.max_tokens is not None:
            body["max_tokens"] = self.max_tokens
        return body

    def send(self, state: dict, questions: dict, model: str) -> dict[str, Any]:
        headers = self.headers()
        body = self.payload(state, questions, model)
        try:
            status, raw = self._post(
                f"{self.base_url}/chat/completions", headers, body, self.timeout
            )
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise BackendError(0, f"{type(exc).__name__}: {exc}") from exc
        if 300 <= status < 400:
            raise BackendError(status, 'Endpoint redirect refused; use the final API URL', model=body['model'])
        if status >= 400:
            raise BackendError(status, raw.decode(errors="replace")[:400], model=body["model"])
        data = json.loads(raw)
        usage = data.get("usage") or {}
        model_used = data.get("model") or body["model"]
        tokens = int(usage.get("prompt_tokens") or 0)
        try:
            answers = parse_completion(data, questions)
        except AnswerShapeError as exc:
            # **The refusal travels instead of being raised from here.** `ask()` can only
            # attach a call's cost to a `BadResponse`, and it can only do that if the
            # response came back at all. Raising from the transport would lose the tokens of
            # a call that has already been paid for — F-015's lesson arriving through a new
            # door, and the substituted backend is the door. An empty answer set is refused
            # by `validate_answers` for every asked question, and `unusable` carries the
            # reason so the plane can put it in the error rather than dropping it.
            return {
                "model": model_used,
                "answers": {},
                "unusable": str(exc),
                "usage": {"input_tokens": tokens},
            }
        return {
            "model": model_used,
            "answers": answers,
            "usage": {"input_tokens": tokens},
        }


def parse_completion(data: dict[str, Any], questions: dict[str, dict]) -> dict[str, dict]:
    """One completion -> the plane's answer shape, normalised and refused if unusable."""
    choices = data.get("choices") or [{}]
    message = choices[0].get("message") or {}
    content = message.get("content")
    if content is None:
        refused = (choices[0].get("message") or {}).get("refusal")
        raise AnswerShapeError(f"the completion carried no content (refusal: {refused!r})")
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError as exc:
        raise AnswerShapeError(f"the completion was not JSON: {exc}: {str(content)[:200]}") from exc
    if not isinstance(parsed, dict):
        raise AnswerShapeError(f"expected a JSON object of judgments, got {type(parsed).__name__}")
    return parse_answers(parsed, questions)


def parse_answers(parsed: dict[str, Any], questions: dict[str, dict]) -> dict[str, dict]:
    """Loosely-shaped judgments -> the documented wire shape, or a refusal.

    **No default is supplied for a missing distribution**, but the rule is narrower than it
    first looks and the first version of this function got that wrong: it demanded
    `probabilities` from every kind, which refused every **noul** answer — a noul's value
    *is* its probability (`AnswerView.confidence` returns None for one, by design) and the
    schema does not ask for a distribution there. The requirement belongs to Choice and
    Score, which are the primitives that carry one.

    Why it matters at all: an answer with no usable distribution could be handed back as a
    one-hot at confidence 1.0, and that answer would then clear
    `accept_min_confidence = 0.60` on every call — a rubber stamp wearing the plane's clothes.
    So an unusable distribution raises, and the plane refuses the response as a paid call it
    cannot use, which is what every other unusable response gets.
    """
    out: dict[str, dict] = {}
    for qid, q in questions.items():
        kind = q.get("type")
        answer = parsed.get(qid)
        if not isinstance(answer, dict):
            # Left out entirely rather than raised on. `validate_answers` compares what was
            # asked against what came back and refuses the omission *by name* — a better
            # error than one raised here, from the single place that decides what a usable
            # answer is. It also means an unanswered question reaches the same guard as a
            # live response with one missing, instead of a second, weaker contract.
            continue
        if kind == "noul":
            value = answer.get("noul")
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                # Refused rather than dug out of a nested shape — guessing at a model's
                # nesting is how a wrong number gets read as a right one.
                raise AnswerShapeError(
                    f"{qid!r} is a noul and its answer carried no number. A noul's value is "
                    f"its probability; there is nothing here to default to."
                )
            out[qid] = {"type": "noul", "noul": _clamp(float(value))}
        elif kind in ("choice", "score"):
            probabilities = answer.get("probabilities")
            if not isinstance(probabilities, dict) or not probabilities:
                raise AnswerShapeError(
                    f"{qid!r} came back with no probabilities. A distribution cannot be "
                    f"defaulted: a one-hot here would be certainty the model never stated, "
                    f"and it would clear the confidence thresholds on every call."
                )
            if kind == "choice":
                options = list((q.get("criteria") or {}).keys())
                choice = answer.get("choice")
                if choice not in options:
                    # Passed through as the model gave it, with an *empty* distribution — which
                    # is not an invented one — so `validate_answers` refuses it with its own
                    # message naming the option it chose. Repairing it here would be inventing
                    # a judgment; refusing it here would hide the boundary's reason.
                    out[qid] = {
                        "type": "choice",
                        "choice": str(choice),
                        "probabilities": {},
                        "confidence": 0.0,
                    }
                    continue
                normalised = _normalise(probabilities, options, qid)
                out[qid] = {
                    "type": "choice",
                    "choice": choice,
                    "probabilities": normalised,
                    "confidence": normalised.get(choice, 0.0),
                }
            else:
                levels = [str(i) for i in range(len(q.get("criteria") or []))]
                normalised = _normalise(probabilities, levels, qid)
                value = answer.get("score")
                if isinstance(value, str):
                    try:
                        value = json.loads(value)
                    except json.JSONDecodeError:
                        raise AnswerShapeError(
                            f"{qid!r} scored {value!r}, which is not a number"
                        ) from None
                if not isinstance(value, (int, float)) or isinstance(value, bool):
                    raise AnswerShapeError(f"{qid!r} is a score and its answer carried no number")
                top = max(normalised, key=lambda k: normalised[k])
                out[qid] = {
                    "type": "score",
                    "score": _clamp(float(value), 0.0, float(len(levels) - 1)),
                    "probabilities": normalised,
                    "legend": {str(i): lv for i, lv in enumerate(q.get("criteria") or [])},
                    "confidence": normalised[top],
                }
        else:
            raise AnswerShapeError(f"{qid!r} has unknown type {kind!r}")
    return out


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _normalise(probabilities: dict[str, Any], keys: list[str], qid: str) -> dict[str, float]:
    """Renormalise a self-reported distribution over the question's own options.

    A chat model's numbers do not necessarily sum to 1 and nothing in JSON Schema can make
    them. Dividing by the sum is the honest repair — it keeps the *relative* reading the
    model gave and produces the shape `AnswerView.probability` promises — where a scale-up of
    the largest value alone would invent a distribution. A distribution that sums to zero is
    not repaired at all.
    """
    values: dict[str, float] = {}
    for key in keys:
        raw = probabilities.get(key)
        if raw is None:
            raw = 0.0
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            # Refused rather than dug out of a nested shape: guessing at a model's nesting is
            # how a wrong number gets read as a right one, and the refusal names the value.
            raise AnswerShapeError(f"{qid!r} gave {key!r} a non-numeric probability: {raw!r}")
        values[key] = max(0.0, float(raw))
    total = sum(values.values())
    if total <= 0:
        raise AnswerShapeError(
            f"{qid!r}: the probabilities over {keys} sum to zero, so there is no distribution "
            f"to read — the model answered nothing"
        )
    return {k: round(v / total, 6) for k, v in values.items()}


def _default_http_post(url: str, headers: dict[str, str], payload: dict, timeout: float):
    """The real network call. Duplicated from `demo_agent.providers` on purpose: the plane
    must not import the demo host, and eight lines of stdlib are cheaper than the coupling."""
    body = json.dumps(payload).encode()
    from ..http_security import open_model_request, read_model_body
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with open_model_request(req, timeout) as resp:
            return resp.status, read_model_body(resp)
    except urllib.error.HTTPError as exc:  # a 4xx body carries the real reason
        with exc: return exc.code, read_model_body(exc)


__all__ = [
    "OpenAICompatTransport", "BackendError", "AnswerShapeError", "answers_schema",
    "parse_answers", "parse_completion", "render_questions", "render_state",
    "SYSTEM_PROMPT", "DEFAULT_BASE_URL", "DEFAULT_MODEL", "KEY_ENV", "BASE_URL_ENV",
    "MODEL_ENV", "USER_AGENT",
]
