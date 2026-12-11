"""One added line, roster untouched, prompt prefix preserved.

Three properties, and each one is a test rather than a claim:

1. **Exactly one line** is added, whatever the decision says. A decision that produced two
   lines, or a block, would be the plane editing the host's prompt rather than advising it.
2. **The original prompt is a prefix of the adapted one.** That is what keeps a cached prompt
   prefix valid; the line is appended at the very end, after the tool roster.
3. **The tool roster is byte-identical.** The plane never edits the roster — a suggestion is
   advisory. Acting on it is the host's decision, which is what makes this a plane *under* an
   agent instead of a framework to adopt.

`render()` returns `None` when there is nothing worth saying, and `apply()` then returns the
prompt unchanged. Silence is the correct output for an empty decision.
"""

from __future__ import annotations

from typing import Any, Iterable

#: Kept short and stable: it is the one thing a host's prompt template can match on.
PREFIX = "Plane guidance:"


def render(decision: Any, *, prefix: str = PREFIX) -> str | None:
    """The decision as ONE line, or `None` for nothing.

    Uses the decision's own `summary()` so the line cannot drift from the decision's fields —
    an adapter that re-derived the text would be a second place for the meaning to live.

    Both failure modes are loud rather than silent (review R-001): a decision with no callable
    `summary()` is a **bug** and raises, and a multi-line `prefix` would break the one-line
    invariant, so it raises too. A `summary()` that returns `None` or whitespace *is* silence
    and returns `None` — that is a defined outcome, not an accident.
    """
    if decision is None:
        return None
    if "\n" in prefix:
        raise ValueError(
            f"the prefix must be one line; got {prefix!r}. A multi-line prefix would make "
            "`render` return several lines while claiming one."
        )
    summary = getattr(decision, "summary", None)
    if not callable(summary):
        raise TypeError(
            f"{type(decision).__name__} has no callable summary(); refusing to render it. A "
            "decision that cannot describe itself must not become guidance."
        )
    text = summary()
    if text is None or not str(text).strip():
        return None
    return f"{prefix} {' '.join(str(text).split())}"


def apply(prompt: str, decision: Any, *, prefix: str = PREFIX) -> str:
    """Append the line at the END, adding no more than one newline.

    Returning `prompt` unchanged is a valid outcome. The separator is conditional (review
    R-002): an empty prompt returns the bare line rather than a blank first line, and a prompt
    already ending in a newline does not get a second one — either would make `apply` add two
    lines while the module claims exactly one.
    """
    line = render(decision, prefix=prefix)
    if not line:
        return prompt
    if not prompt:
        return line
    if prompt.endswith("\n"):
        return f"{prompt}{line}"
    return f"{prompt}\n{line}"


def added_lines(before: str, after: str) -> list[str]:
    """What changed, as whole lines. Empty means the adapter changed nothing."""
    old, new = before.splitlines(), after.splitlines()
    if new[: len(old)] == old:
        return new[len(old):]
    return ["<not an append>"] + new


def preserves_cached_prefix(before: str, after: str) -> bool:
    """True when `before` is still a prefix of `after`, so a cached prefix stays valid."""
    return after.startswith(before)


def roster_is_untouched(before: Iterable[str], after: Iterable[str]) -> bool:
    """A roster is advisory pipeline input: the adapter must not reorder or filter it."""
    return list(before) == list(after)


__all__ = ["PREFIX", "render", "apply", "added_lines", "preserves_cached_prefix",
           "roster_is_untouched"]
