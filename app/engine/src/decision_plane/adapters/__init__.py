"""Adapters: how a plane decision reaches a host that this library does not own.

The rule every adapter here follows, from the `skill_suggestion` lesson
(`docs/PLAN.md` §Modules): **non-invasive by default.** A decision becomes *one added line*
in a prompt, not a rewritten prompt, not a new message, not a changed tool roster. The
reason is not politeness — it is that a host's prompt prefix is its cache, and an adapter
that restructures the prompt pays for the plane twice.
"""

from .inline import PREFIX, added_lines, apply, preserves_cached_prefix, render

__all__ = ["PREFIX", "render", "apply", "added_lines", "preserves_cached_prefix"]
