"""Dual-Specialist Router (`Red` + `Blue`) & Per-Request Multi-LoRA `llama-server` Shaper.

Supports running BOTH specialists live simultaneously on a single 4B base GGUF (8 GB M1 / 16 GB CPU):
- `Red`  (slot 1, lora id 0): Marxist theory, empirical research, OSINT verification, SWE, analytical Studio tools.
- `Blue` (slot 2, lora id 1): Productivity, Plans, Curricula, spaced-repetition pedagogy, reading workflows.
Includes per-specialist KV-slot isolation (`id_slot`) and dynamic thinking budget (`0` vs `<=320` tokens).
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SpecialistProfile:
    id: str                       # "red" | "blue" | "base"
    lora_index: int | None        # index in llama-server --lora list, or None for base
    slot_id: int                  # dedicated KV-cache slot preventing adapter bleed!
    default_thinking_budget: int  # 0 for instant turns, 320 for deep analytical turns
    system_preamble: str


OPENUI_COMPACT_HINT = (
    " Inline animated graphics: when charts, comparisons, timelines, KPIs, tabs, or diagrams clarify verified data, "
    "emit a fenced ```openui block declaring `root = Stack([...])` first using ONLY local OpenUI Lang components: "
    "Stack(children), Columns(children), Card(title,description,children), Header(title,subtitle), Text(text), "
    "Callout(variant,title,text), Metric(label,value,detail), Sparkline(label,value,delta,values), "
    "Progress(label,value,max,detail), Table(columns,rows), Series(name,values), BarChart(title,labels,values_or_series), "
    "LineChart(title,labels,series), AreaChart(title,labels,series), DonutChart(title,labels,values), PieChart(title,labels,values), "
    "Timeline(title,items) [TimelineItem(date,title,detail)], Tabs(items) [TabItem(label,children)], "
    "Accordion(items) [AccordionItem(title,children)], FlowDiagram(title,nodes,edges), FollowUp(label,prompt). "
    "Never invent numbers or use HTML/expressions."
)

DEFAULT_SPECIALISTS: dict[str, SpecialistProfile] = {
    "red": SpecialistProfile(
        id="red",
        lora_index=0,
        slot_id=1,
        default_thinking_budget=320,
        system_preamble=(
            "You are Red, Integra's Marxist-mediated empirical researcher, OSINT verifier, STEM generalist, "
            "and polyglot SWE agent. Verify claims strictly against leased sources, cite exact URIs and line ranges, "
            "abstain when evidence is missing, and use studio_emit for live custom tools."
            + OPENUI_COMPACT_HINT
        ),
    ),
    "blue": SpecialistProfile(
        id="blue",
        lora_index=1,
        slot_id=2,
        default_thinking_budget=160,
        system_preamble=(
            "You are Blue, Integra's collective productivity, planning, and educational pedagogy specialist. "
            "Build clear portable Plans, structured Curricula, active-recall exercises, and study schedules "
            "grounded strictly in the user's leased materials."
            + OPENUI_COMPACT_HINT
        ),
    ),
    "base": SpecialistProfile(
        id="base",
        lora_index=None,
        slot_id=0,
        default_thinking_budget=0,
        system_preamble=(
            "You are Integra's local workspace assistant. Cite leased sources faithfully."
            + OPENUI_COMPACT_HINT
        ),
    ),
}

BLUE_SURFACES = frozenset({"plans", "plan", "curricula", "curriculum", "learning", "schedule", "reminders"})
BLUE_KEYWORDS = re.compile(
    r"\b(curriculum|lesson|study guide|flashcard|quiz|spaced repetition|milestone|study plan|schedule|habit|roadmap|pedagogy)\b",
    re.I,
)
DEEP_REASONING_HINTS = re.compile(
    r"\b(analy[sz]e|audit|verify|osint|contradict|prove|derive|compare|critique|debug|refactor|synthesi[sz]e|reproduction|profit rate)\b",
    re.I,
)


class SpecialistRouter:
    """Deterministically chooses Red, Blue, or Escalation without wasting tokens on an extra LLM hop."""

    def __init__(self, profiles: dict[str, SpecialistProfile] | None = None) -> None:
        self.profiles = dict(profiles or DEFAULT_SPECIALISTS)

    def route(
        self,
        prompt: str,
        *,
        surface: str = "chat",
        explicit: str | None = None,
        available_specialists: set[str] | None = None,
    ) -> tuple[SpecialistProfile, int]:
        """Return `(SpecialistProfile, thinking_budget)` for this turn."""
        avail = available_specialists if available_specialists is not None else set(self.profiles)
        chosen = explicit.lower().strip() if explicit else None

        if not chosen:
            if re.search(r"(^|\s)@blue\b", prompt, re.I):
                chosen = "blue"
            elif re.search(r"(^|\s)@red\b", prompt, re.I):
                chosen = "red"
            elif surface.lower() in BLUE_SURFACES or BLUE_KEYWORDS.search(prompt):
                chosen = "blue"
            else:
                chosen = "red"

        if chosen not in avail or chosen not in self.profiles:
            chosen = "red" if "red" in avail and "red" in self.profiles else "base"

        profile = self.profiles[chosen]
        deep = bool(DEEP_REASONING_HINTS.search(prompt)) or len(prompt) > 220
        budget = profile.default_thinking_budget if deep else 0
        return profile, budget


def build_llama_payload(
    *,
    model: str,
    messages: list[dict[str, Any]],
    profile: SpecialistProfile,
    thinking_budget: int = 0,
    tools: list[dict[str, Any]] | None = None,
    json_schema: dict[str, Any] | None = None,
    max_tokens: int = 2048,
    temperature: float = 0.2,
) -> dict[str, Any]:
    """Build an OpenAI-compatible `llama-server` payload with per-request Multi-LoRA + KV-slot isolation."""
    # Qwen 3.5 rejects non-initial system roles; convert any mid-conversation system turns cleanly.
    shaped_messages = [
        m if (m.get("role") != "system" or i == 0)
        else {**m, "role": "user", "content": "[Context]\n" + str(m.get("content", ""))}
        for i, m in enumerate(messages)
    ]

    payload: dict[str, Any] = {
        "model": model,
        "messages": shaped_messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "id_slot": profile.slot_id,
        "cache_prompt": True,
        "chat_template_kwargs": {"enable_thinking": thinking_budget > 0},
    }
    if thinking_budget > 0:
        payload["reasoning_budget"] = thinking_budget
    if profile.lora_index is not None:
        payload["lora"] = [{"id": profile.lora_index, "scale": 1.0}]
    else:
        payload["lora"] = []
    if tools:
        payload["tools"] = tools
    if json_schema is not None:
        payload["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "integra_structured", "schema": json_schema},
        }
        payload["temperature"] = 0.0
    return payload
