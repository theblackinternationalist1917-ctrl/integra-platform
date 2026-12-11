"""The inline adapter: one line, prefix preserved, roster untouched.

These are the three claims that make the plane usable *under* an agent rather than a
framework an agent has to adopt, so they are asserted against the real prompt rather than
described. The loop integration test at the bottom is the one that matters commercially:
plane-off and plane-on system prompts must differ by exactly one line.
"""

from __future__ import annotations

import pytest

from decision_plane import TURN_START, DecisionPlane, FakeTransport, project_turn_start, turn_start_policy
from decision_plane.adapters import inline
from decision_plane.adapters.inline import PREFIX, added_lines, apply, preserves_cached_prefix, render
from demo_agent.loop import AgentLoop, GUIDANCE_PREFIX
from demo_agent.providers import Response, StubProvider
from demo_agent.tools import demo_registry


def a_decision():
    plane = DecisionPlane(FakeTransport()).register(turn_start_policy())
    return plane.evaluate(TURN_START, project_turn_start(
        user_message="Make me a deck for the board meeting.",
        roster={"pptx-author": "Create new PowerPoint presentations"},
        candidates=[{"id": "p1", "text": "Board decks are due quarterly."}],
    )).only


BASE_PROMPT = "You are a careful agent.\nTools: read_file, search"


# --- the three properties -------------------------------------------------------------


def test_exactly_one_line_is_added_whatever_the_decision_says():
    adapted = apply(BASE_PROMPT, a_decision())
    added = added_lines(BASE_PROMPT, adapted)
    assert len(added) == 1, f"the adapter added {len(added)} lines: {added}"
    assert added[0].startswith(PREFIX)


def test_the_original_prompt_is_still_a_prefix():
    """This is the cache property: append, never interleave."""
    adapted = apply(BASE_PROMPT, a_decision())
    assert preserves_cached_prefix(BASE_PROMPT, adapted)
    assert adapted.startswith(BASE_PROMPT)


def test_the_tool_roster_is_byte_identical():
    """A suggestion is advisory. The adapter must not reorder, filter or reword the roster."""
    roster_before = demo_registry().names
    adapted = apply(BASE_PROMPT, a_decision())
    roster_line_before = [ln for ln in BASE_PROMPT.splitlines() if ln.startswith("Tools:")]
    roster_line_after = [ln for ln in adapted.splitlines() if ln.startswith("Tools:")]
    assert roster_line_after == roster_line_before
    assert inline.roster_is_untouched(roster_before, demo_registry().names) is True
    # ...and the helper can actually detect a change (review R-003: it was only ever called
    # with two already-equal lists).
    assert inline.roster_is_untouched(["a", "b"], ["b", "a"]) is False
    assert inline.roster_is_untouched(["a", "b"], ["a"]) is False


def test_nothing_to_say_means_nothing_added():
    assert render(None) is None
    assert apply(BASE_PROMPT, None) == BASE_PROMPT
    assert added_lines(BASE_PROMPT, apply(BASE_PROMPT, None)) == []


def test_the_line_is_a_single_line_even_for_a_multi_line_summary():
    class Chatty:
        def summary(self) -> str:
            return "route=single_tool\n   skill=pptx-author\n\tescalate"

    line = render(Chatty())
    assert line is not None and "\n" not in line and "\t" not in line
    assert line == f"{PREFIX} route=single_tool skill=pptx-author escalate"


def test_the_line_cannot_drift_from_the_decision_fields():
    """It renders `summary()` exactly, so the decision stays the one place meaning lives.
    Containment was too weak: arbitrary extra guidance would have passed."""
    d = a_decision()
    assert render(d) == f"{PREFIX} {d.summary()}"


def test_a_non_append_change_is_reported_rather_than_hidden():
    """If an adapter ever rewrites instead of appending, `added_lines` must say so."""
    assert added_lines("a\nb", "a\nc\nd")[0] == "<not an append>"


# --- integration with the loop --------------------------------------------------------


def test_the_loop_delegates_to_the_shipped_adapter(monkeypatch):
    """Output equality is not delegation (review R-003): a duplicated renderer would satisfy
    the old assertion. Replace the adapter's `render` and require the loop to use it."""
    from decision_plane.adapters import inline as inline_mod

    monkeypatch.setattr(inline_mod, "render", lambda decision, **kw: "SENTINEL-FROM-ADAPTER")
    loop = AgentLoop(StubProvider(Response(text="hi")), demo_registry())
    assert loop.adapter(a_decision()) == "SENTINEL-FROM-ADAPTER"
    assert GUIDANCE_PREFIX == PREFIX, "the prefix must come from the adapter, not a copy"


def test_the_prompts_the_provider_actually_received_differ_by_exactly_one_line():
    """Inspect what was SENT, never a prompt reconstructed afterwards (review R-003).

    The first version of this test rebuilt the plane-on prompt from `record.guidance` and
    compared it to `system_prompt(None)`. The reviewer showed a loop that discarded the
    guidance while building its *real* request still passed — so the test was measuring the
    adapter against itself. These are the system messages the two providers actually got.
    """
    off_provider = StubProvider(Response(text="done"))
    AgentLoop(off_provider, demo_registry()).run("Make me a deck")

    on_provider = StubProvider(Response(text="done"))
    record = AgentLoop(
        on_provider, demo_registry(),
        plane=DecisionPlane(FakeTransport()).register(turn_start_policy()),
    ).run("Make me a deck")

    sent_off = off_provider.calls[0]["messages"][0]["content"]
    sent_on = on_provider.calls[0]["messages"][0]["content"]

    added = added_lines(sent_off, sent_on)
    assert len(added) == 1, f"the provider received {len(added)} extra lines: {added}"
    assert added[0] == record.guidance
    assert preserves_cached_prefix(sent_off, sent_on), "the plane broke the prompt cache"
    roster = "Tools: " + ", ".join(demo_registry().names)
    assert roster in sent_off and roster in sent_on


def test_the_record_survives_the_adapter_being_replaced():
    """A host with its own adapter gets the same record shape."""
    seen: list[str] = []

    def host_adapter(decision):
        seen.append(decision.summary())
        return None  # this host chooses to ignore the plane's advice

    record = AgentLoop(
        StubProvider(Response(text="done")), demo_registry(),
        plane=DecisionPlane(FakeTransport()).register(turn_start_policy()),
        adapter=host_adapter,
    ).run("Make me a deck")

    assert seen and record.guidance is None, "the host declined and the record says so"
    assert record.decisions == seen, "the decision is still recorded for the benchmark"
    assert record.finished


def test_an_empty_or_newline_terminated_prompt_still_adds_exactly_one_line():
    """R-002: `apply` used to prepend a blank line to an empty prompt and double the
    separator on a newline-terminated one -- two added lines while claiming one."""
    d = a_decision()
    for prompt in ("", "base", "base\n"):
        adapted = apply(prompt, d)
        assert adapted.startswith(prompt)
        assert "\n\n" not in adapted, f"double separator for {prompt!r}: {adapted!r}"
        added = added_lines(prompt, adapted)
        assert len(added) == 1 and added[0].startswith(PREFIX), (prompt, adapted)


def test_a_multiline_prefix_is_refused_rather_than_quietly_producing_two_lines():
    with pytest.raises(ValueError, match="one line"):
        render(a_decision(), prefix="Plane:\nguidance:")


def test_a_decision_that_cannot_describe_itself_is_refused_not_rendered():
    """R-001: `render({})` used to produce `Plane guidance: {}` -- plausible guidance from a
    malformed decision, which is the silent-failure mode this project treats as a defect."""
    with pytest.raises(TypeError, match="summary"):
        render({})
    with pytest.raises(TypeError, match="summary"):
        render(42)

    class Silent:
        def summary(self):
            return None

    assert render(Silent()) is None, "an empty summary is defined silence, not a bug"
    assert apply("base", Silent()) == "base"
