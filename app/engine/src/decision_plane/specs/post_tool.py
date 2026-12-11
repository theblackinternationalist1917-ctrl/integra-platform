"""The tool-result battery: did that call do what it was for, and if not, what now?

Covers use cases 5 (result verification), 6 (failure triage and recovery routing),
7 (missing information), 8 (post-action checks), and 10 (batching).

**The division of labour, which is the point of this module.** Jev is never asked to
parse an error. A deterministic normalizer pulls every fact a parser can settle — exit
code, exception type, HTTP status, whether output was produced, how many times this call
already ran, whether the arguments changed between attempts — into named fields of a
`FailureEvent`. Jev is then asked only what those facts *mean for what to do next*:

    raw failure  --(code)-->  FailureEvent  --(Jev)-->  significance  --(code)-->  recovery

That is the same shape as the rest of the plane, and it is a much better fit for the
model than handing it a stack trace and asking it to work out what happened. Extraction
is arithmetic and pattern matching; significance is judgment.

    "Asking the model something code can compute exactly" is on the explicit avoid list.
    -- https://docs.typesafe.ai/model-jaggedness/jev-1.13.md
"""

from __future__ import annotations

import re
from typing import Any

from ..questions import Battery, Gate, QuestionSpec

# --- recovery actions ----------------------------------------------------------------
# The plane only ever *suggests* these. Anything that re-runs a tool with side effects
# stays behind the host's own confirmation rules.
RETRY_SAME = "retry_same"
RETRY_NEW_ARGS = "retry_new_args"
DIFFERENT_TOOL = "different_tool"
ASK_USER = "ask_user"
ESCALATE = "escalate_model"
ABORT = "abort"

# --- deterministic normalization -----------------------------------------------------

_HTTP = re.compile(r"\b(?:HTTP[/ ]?[\d.]*\s*)?(4\d\d|5\d\d)\b")
_EXC = re.compile(r"^\s*([A-Za-z_][\w.]*(?:Error|Exception|Timeout|Cancelled|Canceled))\b", re.M)
_TRACE = re.compile(r"^\s*(?:File \"|\s+at |Traceback)", re.M)


def digest(
    stdout: str = "",
    stderr: str = "",
    *,
    exit_code: int | None = None,
    exception: str | None = None,
    status: int | None = None,
    retry_count: int = 0,
    arguments_changed: bool = False,
    recent_actions: list[str] | None = None,
    max_chars: int = 1200,
) -> dict[str, Any]:
    """Raw tool output -> a `FailureEvent` record Jev can reason about.

    Everything a regex or a parser can settle is settled here and passed as a *named
    field*, so no question has to ask the model to find a number in a wall of text. The
    text Jev reads is the head and tail of the output, where the meaningful line almost
    always is — the middle of a traceback is repetition.

    `retry_count` and `arguments_changed` are the two fields that make the difference
    between "retry this" and "stop retrying this": a model cannot know from one payload
    that it is the third identical attempt, but the harness can.
    """
    text = "\n".join(p for p in (stdout.strip(), stderr.strip()) if p)

    if status is None:
        m = _HTTP.search(text)
        status = int(m.group(1)) if m else None
    if exception is None:
        m = _EXC.search(text)
        exception = m.group(1) if m else None

    if len(text) > max_chars:
        half = max_chars // 2
        shown = (
            f"{text[:half].rstrip()}\n"
            f"[... {len(text) - max_chars:,} characters omitted ...]\n"
            f"{text[-half:].lstrip()}"
        )
    else:
        shown = text

    return {
        "text": shown or "(no output)",
        "exit_code": exit_code,
        "exception_type": exception,
        "http_status": status,
        "output_present": bool(stdout.strip()),
        "has_traceback": bool(_TRACE.search(text)),
        "is_empty": not text.strip(),
        "was_truncated": len(text) > max_chars,
        "retry_count": retry_count,
        "arguments_changed": arguments_changed,
        "recent_actions": recent_actions or [],
        # The host's own success criterion, as a fact rather than something each consumer
        # re-derives: `RawResult.ok` is `exit_code in (0, None) and not stderr and
        # status < 400`. Without it the clean-exit rule could not see the one condition
        # that distinguishes a clean run from a failed one (F-019).
        "stderr_present": bool(stderr.strip()),
    }


#: The field set `digest()` always produces. **This is the boundary.** `hooks.
#: project_tool_result` refuses a record that is missing any of these, so the claim "code
#: extracts the facts, Jev judges only what they mean" is enforced rather than documented.
#:
#: Derived from a real call instead of hand-listed, so a field added or renamed here is
#: required at the boundary on the same commit and the two cannot drift apart. `text`
#: alone is not enough: it is the one field Jev reads *and* the one field a caller who
#: skipped normalization would still have, which is why the old membership test passed
#: both a bare `{"text": ...}` and — by substring — a raw string.
DIGEST_FIELDS: frozenset[str] = frozenset(digest())

#: The type of every field `digest()` produces. **The boundary is the field set *and* its
#: types.** Presence alone proves a caller ran *something*: a hand-built mapping with
#: `retry_count="many"` satisfied the membership check and reached transport, where policy
#: code expecting an int either crashes or silently compares by Python's rules —
#: `isinstance(True, int)` is True and `False == 0`, so a bool passes an int check and can
#: reach the clean-exit branch below.
#:
#: `tests/test_hooks.py` asserts this schema covers exactly `DIGEST_FIELDS`, so the two
#: cannot drift.
_OPTIONAL_INT = (int, type(None))
_OPTIONAL_STR = (str, type(None))

DIGEST_TYPES: dict[str, object] = {
    "text": str,
    "exit_code": _OPTIONAL_INT,
    "exception_type": _OPTIONAL_STR,
    "http_status": _OPTIONAL_INT,
    "output_present": bool,
    "has_traceback": bool,
    "is_empty": bool,
    "was_truncated": bool,
    "stderr_present": bool,
    "retry_count": int,
    "arguments_changed": bool,
    "recent_actions": list,
}


def _type_ok(field: str, value: Any) -> bool:
    """Exact types, deliberately: `bool` is an `int` subclass and `False == 0`."""
    want = DIGEST_TYPES[field]
    if isinstance(want, tuple):
        return value is None or any(type(value) is t for t in want)
    if want is int:
        return type(value) is int
    if want is list:
        return type(value) is list and all(type(x) is str for x in value)
    return type(value) is want


def _describe(field: str) -> str:
    want = DIGEST_TYPES[field]
    if isinstance(want, tuple):
        return "/".join(t.__name__ for t in want)
    return want.__name__  # type: ignore[union-attr]


def check_digest(record: dict[str, Any]) -> None:
    """Raise unless every recognised field holds the type `digest()` would have produced.

    Keys outside the schema are left alone: the field *set* is enforced where the record
    enters the plane (`hooks.project_tool_result`), and a caller may carry more than Jev
    reads. This checks the fields that are there.
    """
    wrong = [
        f"{f} is {type(v).__name__}, expected {_describe(f)}"
        for f, v in record.items()
        if f in DIGEST_TYPES and not _type_ok(f, v)
    ]
    if wrong:
        raise ValueError(
            "`result` is not a specs.post_tool.digest() record: "
            + "; ".join(sorted(wrong))
            + ". The boundary is the field set *and* its types — normalize the raw output "
            "first rather than hand-building a mapping with the right keys."
        )



# --- did it work? (use case 5) -------------------------------------------------------

SATISFIES = QuestionSpec(
    id="satisfies",
    kind="choice",
    reads=("call.intent", "result.text"),
    instructions=(
        "How does the tool output in `result.text` relate to what `call.intent` asked for?"
    ),
    criteria={
        "satisfies": "It contains what `call.intent` asked for.",
        # Without this option an empty-but-correct result has nowhere to go: it does not
        # *contain* what was asked for, yet it is not partial, unrelated, or an error. Jev
        # answers the question as written, so omitting the outcome forces it to squeeze a
        # correct result into a wrong box at low confidence.
        # "Include a no-match outcome when nothing may fit."
        # -- https://docs.typesafe.ai/model-jaggedness/jev-1.13.md
        "empty": (
            "The call ran correctly and there was simply nothing to return — an empty "
            "result, no matches, or a clean check with no findings. This is a true answer "
            "to `call.intent`, not a failure."
        ),
        "partial": "It contains some of what `call.intent` asked for, but not all of it.",
        "contradicts": "It shows that something `call.intent` assumed to be true is not true.",
        "unrelated": "It is a real result, but not about what `call.intent` asked for.",
        "error": "It is an error, a refusal, or a failure report rather than a result.",
    },
)

# --- what does the failure mean? (use case 6) ----------------------------------------
# Significance judgments, not parsing. Each is independently useful and composes in code,
# which is the same reason the pre-turn gate is three nouls rather than one "should I?".
#
# All are gated on `satisfies == "error"`: they are still *sent* every time, because a
# second round trip would cost far more than speculative questions do, but they are only
# *read* when their premise actually holds.

_ERR = Gate("satisfies", equals="error")

RETRY_UNCHANGED_HELPS = QuestionSpec(
    id="retry_unchanged_helps",
    kind="noul",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "The call in `call` failed. Could running it again completely unchanged plausibly "
        "succeed, without anything being fixed first? Consider that it has already been "
        "attempted `result.retry_count` times."
    ),
    criteria={
        "true": "The failure is a timeout, a rate limit, or a service that was briefly unavailable.",
        "false": "Something has to change first, or the failure would simply repeat.",
    },
)

NEEDS_DIFFERENT_ARGS = QuestionSpec(
    id="needs_different_args",
    kind="noul",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "The call in `call` failed. Does fixing it require changing the arguments in "
        "`call.args`, such as a wrong path, a misspelled name, or a malformed value?"
    ),
)

WRONG_TOOL = QuestionSpec(
    id="wrong_tool",
    kind="noul",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "The call in `call` failed. Does the failure show that `call.tool` is the wrong "
        "kind of tool for `call.intent`, rather than the right tool used wrongly?"
    ),
    criteria={
        "true": "Even with perfect arguments, this tool could not do what `call.intent` needs.",
        "false": "This tool could do it; the call or the environment was at fault.",
    },
)

NEEDS_PERSON = QuestionSpec(
    id="needs_person",
    kind="noul",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "The call in `call` failed. Does resolving it require a value, a credential, a "
        "permission, or a choice that only the user can supply?"
    ),
)

NEEDS_REASONING = QuestionSpec(
    id="needs_reasoning",
    kind="noul",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "The call in `call` failed. Would deciding what to do next require careful "
        "reasoning about this specific situation, rather than applying a standard "
        "recovery step such as retrying or correcting an argument?"
    ),
)

ACTUALLY_SUCCEEDED = QuestionSpec(
    id="actually_succeeded",
    kind="noul",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "Despite reading like a failure, did the call in `call` actually do its job — "
        "for example by searching correctly and finding nothing, where an empty result is "
        "the true answer to `call.intent`?"
    ),
    criteria={
        "true": "The work completed; there was simply nothing to return.",
        "false": "The work did not complete.",
    },
)

# Kept alongside the significance nouls as an independent read on the same event. It costs
# almost nothing to ask, it is what the triage corpus is labelled with, and disagreement
# between it and the nouls is a genuine signal that the event is ambiguous.
FAILURE_CLASS = QuestionSpec(
    id="failure_class",
    kind="choice",
    reads=("call", "result"),
    gate=_ERR,
    instructions=(
        "The call in `call` failed. Reading `result.text` together with "
        "`result.exception_type`, `result.http_status` and `result.exit_code`, what kind "
        "of failure is it?"
    ),
    criteria={
        "transient": "A timeout, a rate limit, or a service briefly unavailable. The same call could work later.",
        "bad_arguments": "The call itself was wrong — a bad path, a misspelled name, a malformed or missing argument.",
        "wrong_tool": "The call was well-formed, but this tool cannot do the kind of thing `call.intent` needs.",
        "not_permitted": "It was refused for permission, authentication, or policy reasons.",
        "missing_input": "It needs a value that nobody has supplied yet.",
        "upstream_broken": "The system being called is genuinely broken or misconfigured.",
        "found_nothing": "The call worked correctly and simply found no matching results.",
    },
)

# --- ungated checks (use cases 7 and 8) ----------------------------------------------

NEEDS_MORE_INFO = QuestionSpec(
    id="needs_more_info",
    kind="noul",
    reads=("call.intent", "result.text"),
    instructions=(
        "In order to answer `call.intent`, is information needed that is not present in "
        "`result.text`?"
    ),
)

SIDE_EFFECT_UNEXPECTED = QuestionSpec(
    id="side_effect_unexpected",
    kind="noul",
    reads=("call.intent", "result.text"),
    instructions=(
        "Does `result.text` report that something was created, changed, deleted, or sent "
        "that `call.intent` did not ask for?"
    ),
    criteria={
        "true": "It reports a change beyond what was requested.",
        "false": "It reports only what was requested, or reports no change at all.",
    },
)

SIGNIFICANCE = [
    RETRY_UNCHANGED_HELPS,
    NEEDS_DIFFERENT_ARGS,
    WRONG_TOOL,
    NEEDS_PERSON,
    NEEDS_REASONING,
    ACTUALLY_SUCCEEDED,
]


def build() -> Battery:
    return Battery(
        "tool_result",
        [SATISFIES, *SIGNIFICANCE, FAILURE_CLASS, NEEDS_MORE_INFO, SIDE_EFFECT_UNEXPECTED],
    )
