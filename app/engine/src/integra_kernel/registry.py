"""Locked Minimal Tool Contract (7 Core Tools ~550 tokens) + Dynamic BM25 Tool Search.

Replaces the legacy ~3,800-token flat tool dump (including 1,000-token spiral canvas instructions)
so local 4B specialists (`Red-4B` and `Blue-4B`) keep maximum attention and KV budget while
scaling seamlessly across Plans, Atlas, News, Curricula, Browser, OSINT, Calls, and Forge.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]
    pack: str = "core"
    tags: tuple[str, ...] = ()

    def to_wire(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


CORE_TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec(
        name="ws_browse",
        description="List leased items under a URI prefix across Solo, Subnets, Global Inbox, Plans, Atlas, News, Curricula, or Chats.",
        parameters={
            "type": "object",
            "properties": {
                "prefix": {"type": "string", "description": "URI prefix (e.g. solo://, subnet://, global://)."},
                "kind": {"type": "string", "description": "Optional filter: note, file, plan, atlas, curriculum, news_set, chat, widget."},
                "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            },
        },
        tags=("browse", "list", "files", "vault", "network", "inbox"),
    ),
    ToolSpec(
        name="ws_search",
        description="BM25 FTS5 search across all permitted content (.md, .docx, .pdf, .xlsx, .csv, Plans, Atlas, News, Curricula, Chats).",
        parameters={
            "type": "object",
            "required": ["query"],
            "properties": {
                "query": {"type": "string"},
                "scope": {"type": "string", "description": "Optional URI prefix filter."},
                "kind": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 30},
            },
        },
        tags=("search", "grep", "fts", "find", "pdf", "docx", "xlsx"),
    ),
    ToolSpec(
        name="ws_read",
        description="Read a line range, structural outline, or ephemeral buf:// slice of any leased resource.",
        parameters={
            "type": "object",
            "required": ["uri"],
            "properties": {
                "uri": {"type": "string"},
                "mode": {"type": "string", "enum": ["range", "outline", "image"]},
                "startLine": {"type": "integer", "minimum": 1},
                "endLine": {"type": "integer", "minimum": 1},
            },
        },
        tags=("read", "open", "outline", "buffer", "image", "pdf"),
    ),
    ToolSpec(
        name="ws_propose",
        description="Stage an atomic, reviewable ChangeSet (create/patch/replace/delete/publish) for explicit user approval with undo.",
        parameters={
            "type": "object",
            "required": ["summary", "ops"],
            "properties": {
                "summary": {"type": "string"},
                "ops": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "required": ["op", "uri"],
                        "properties": {
                            "op": {"type": "string", "enum": ["create", "patch", "replace", "delete", "publish"]},
                            "uri": {"type": "string"},
                            "expected_sha256": {"type": "string"},
                            "content": {"type": "string"},
                        },
                    },
                },
            },
        },
        tags=("edit", "write", "create", "propose", "publish", "save"),
    ),
    ToolSpec(
        name="studio_emit",
        description="Create or hot-reload a zero-trust real-time Integra Studio canvas widget (SVG/Canvas/WebGL animation, chart, OSINT graph, interactive tool) with optional read-only data bindings.",
        parameters={
            "type": "object",
            "required": ["widgetId", "title"],
            "properties": {
                "widgetId": {"type": "string"},
                "title": {"type": "string"},
                "html": {"type": "string"},
                "css": {"type": "string"},
                "js": {"type": "string"},
                "bindings": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "required": ["name", "uri"],
                        "properties": {
                            "name": {"type": "string"},
                            "uri": {"type": "string"},
                            "startLine": {"type": "integer"},
                            "endLine": {"type": "integer"},
                        },
                    },
                },
                "action": {"type": "string", "enum": ["render", "clear"]},
            },
        },
        tags=("canvas", "studio", "graphics", "animation", "chart", "tool", "widget", "svg"),
    ),
    ToolSpec(
        name="swarm_dispatch",
        description="Spawn parallel read-only subagent workers (Red or Blue) locally or across online peer laptops on the network mesh.",
        parameters={
            "type": "object",
            "required": ["tasks"],
            "properties": {
                "placement": {"type": "string", "enum": ["local", "mesh", "auto"]},
                "tasks": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "required": ["id", "goal"],
                        "properties": {
                            "id": {"type": "string"},
                            "goal": {"type": "string"},
                            "specialist": {"type": "string", "enum": ["red", "blue", "auto"]},
                            "read_uris": {"type": "array", "items": {"type": "string"}},
                        },
                    },
                },
            },
        },
        tags=("subagent", "workers", "parallel", "swarm", "mesh", "distribute"),
    ),
    ToolSpec(
        name="tool_search",
        description="Search and attach specialized domain tool packs on demand (plans, atlas, curricula, news, browser, osint, python sandbox, network publish, forge).",
        parameters={
            "type": "object",
            "required": ["query"],
            "properties": {"query": {"type": "string"}},
        },
        tags=("tools", "search", "load", "pack"),
    ),
)

DOMAIN_PACKS: dict[str, tuple[ToolSpec, ...]] = {
    "plans": (
        ToolSpec(
            name="plan_update",
            description="Propose structured updates to branches, milestones, or dependencies in a portable Integra Plan package.",
            parameters={"type": "object", "required": ["uri", "operations"], "properties": {"uri": {"type": "string"}, "operations": {"type": "array"}}},
            pack="plans",
            tags=("plan", "goals", "milestone", "schedule", "productivity", "blue"),
        ),
    ),
    "curricula": (
        ToolSpec(
            name="curriculum_author",
            description="Propose lessons, spaced-repetition study cards, or diagnostic exercises in a portable Integra Curriculum package.",
            parameters={"type": "object", "required": ["uri", "module"], "properties": {"uri": {"type": "string"}, "module": {"type": "object"}}},
            pack="curricula",
            tags=("curriculum", "study", "course", "lesson", "education", "pedagogy", "blue"),
        ),
    ),
    "atlas": (
        ToolSpec(
            name="atlas_layer_query",
            description="Filter rows, coordinates, or annotations inside an Integra Atlas package.",
            parameters={"type": "object", "required": ["uri"], "properties": {"uri": {"type": "string"}, "layer": {"type": "string"}, "filter": {"type": "string"}}},
            pack="atlas",
            tags=("atlas", "map", "geo", "layer", "coordinates", "osint"),
        ),
    ),
    "osint_web": (
        ToolSpec(
            name="osint_fetch",
            description="Fetch a URL inside the session's CapGate research domain allowlist and archive its provenance snapshot.",
            parameters={"type": "object", "required": ["url"], "properties": {"url": {"type": "string"}, "archive": {"type": "boolean"}}},
            pack="osint_web",
            tags=("osint", "web", "url", "sec", "archive", "verify", "browser", "red"),
        ),
    ),
    "py_sandbox": (
        ToolSpec(
            name="py_eval",
            description="Run deterministic, offline, read-only Python analysis (math, stats, CSV/JSON verification) over leased data slices.",
            parameters={"type": "object", "required": ["code"], "properties": {"code": {"type": "string"}, "inputs": {"type": "object"}}},
            pack="py_sandbox",
            tags=("python", "math", "statistics", "verify", "calculate", "data", "code"),
        ),
    ),
    "network_commons": (
        ToolSpec(
            name="commons_publish_proposal",
            description="Stage a signed .integra package snapshot (plan, atlas, curriculum, drop, widget, skill) for Subnet, Global Network, or Public Commons publishing.",
            parameters={"type": "object", "required": ["kind", "title", "targetScope", "sourceUris"], "properties": {
                "kind": {"type": "string"}, "title": {"type": "string"}, "targetScope": {"type": "string"}, "sourceUris": {"type": "array", "items": {"type": "string"}},
            }},
            pack="network_commons",
            tags=("network", "subnet", "global", "commons", "publish", "package", "export", "drop"),
        ),
    ),
    "forge": (
        ToolSpec(
            name="forge_skill_draft",
            description="Draft a reusable hash-pinned Integra/Skill from a verified workflow for user approval.",
            parameters={"type": "object", "required": ["name", "instructions"], "properties": {"name": {"type": "string"}, "instructions": {"type": "string"}}},
            pack="forge",
            tags=("forge", "skill", "dream", "lora", "train", "improve"),
        ),
    ),
    "studio_debug": (
        ToolSpec(
            name="studio_diagnostics",
            description="Read runtime console logs and errors captured from a Zero-Trust Integra Studio sandbox widget for self-repair.",
            parameters={"type": "object", "required": ["widgetId"], "properties": {"widgetId": {"type": "string"}}},
            pack="studio_debug",
            tags=("studio", "canvas", "debug", "error", "console", "repair", "widget"),
        ),
    ),
}


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9_]+", text.lower())


@dataclass
class ToolRegistry:
    """Starts with ONLY the 7 core tools and dynamically attaches domain packs via BM25 `tool_search`."""

    loaded_packs: set[str] = field(default_factory=set)

    def active_specs(self) -> list[ToolSpec]:
        specs = list(CORE_TOOLS)
        for pack_name in sorted(self.loaded_packs):
            specs.extend(DOMAIN_PACKS.get(pack_name, ()))
        return specs

    def active_wire_schemas(self) -> list[dict[str, Any]]:
        return [s.to_wire() for s in self.active_specs()]

    def search_and_load(self, query: str, top_k: int = 2) -> list[dict[str, Any]]:
        """BM25-like lexical scoring over domain packs; attaches the top matching packs."""
        q_toks = set(_tokens(query))
        if not q_toks:
            return []
        docs: list[tuple[str, list[str]]] = []
        for pack_name, tools in DOMAIN_PACKS.items():
            bag: list[str] = _tokens(pack_name)
            for t in tools:
                bag.extend(_tokens(t.name))
                bag.extend(_tokens(t.description))
                bag.extend(t.tags)
            docs.append((pack_name, bag))

        n_docs = len(docs)
        df = {tok: sum(1 for _, bag in docs if tok in bag) for tok in q_toks}
        scored: list[tuple[float, str]] = []
        for pack_name, bag in docs:
            score = 0.0
            for tok in q_toks:
                tf = bag.count(tok)
                if tf:
                    idf = math.log(1.0 + (n_docs - df[tok] + 0.5) / (df[tok] + 0.5))
                    score += idf * (tf * 2.2) / (tf + 1.2)
            if score > 0:
                scored.append((score, pack_name))

        scored.sort(key=lambda x: (-x[0], x[1]))
        matched: list[dict[str, Any]] = []
        for _, pack_name in scored[:top_k]:
            self.loaded_packs.add(pack_name)
            matched.append({
                "pack": pack_name,
                "tools": [t.name for t in DOMAIN_PACKS[pack_name]],
            })
        return matched

    def json_schema_for_tool(self, tool_name: str) -> dict[str, Any] | None:
        """Return exact JSON-schema for llama-server grammar-constrained argument decoding."""
        for spec in self.active_specs():
            if spec.name == tool_name:
                return spec.parameters
        return None
