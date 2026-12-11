"""Unified Clean-Slate Integra Agent Harness (`IntegraHarness`).

Runs identically for Local Agents AND read-only Peer Agents in Subnets/Global Networks:
- Minimal 7-tool baseline + dynamic BM25 `tool_search`
- MemAgent Working Ledger + Context-Folding + Ephemeral `buf://` Slicing
- Simultaneous `Red` + `Blue` Multi-LoRA per-request routing with isolated KV slots
- Native `studio_emit` live canvas + `swarm_dispatch` (local & mesh compute)
- Optional inline grounding verifier pass before returning research syntheses.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Callable

from .context import ContextManager
from .mesh_compute import MeshComputeScheduler, WorkerTask
from .registry import ToolRegistry
from .router import SpecialistRouter, build_llama_payload

ModelCallable = Callable[[dict[str, Any]], dict[str, Any]]
ToolExecutor = Callable[[str, dict[str, Any]], Any]
GroundingFn = Callable[[str, list[str]], dict[str, Any]]


@dataclass
class HarnessResult:
    text: str
    specialist: str
    thinking_budget: int
    loaded_packs: list[str]
    tool_events: list[dict[str, Any]] = field(default_factory=list)
    studio_widgets: list[dict[str, Any]] = field(default_factory=list)
    proposals: list[dict[str, Any]] = field(default_factory=list)
    grounding: dict[str, Any] | None = None


class IntegraHarness:
    def __init__(
        self,
        *,
        model_name: str = "qwen3.5-4b-base",
        token_budget: int = 8192,
        router: SpecialistRouter | None = None,
        scheduler: MeshComputeScheduler | None = None,
        grounding_fn: GroundingFn | None = None,
    ) -> None:
        self.model_name = model_name
        self.registry = ToolRegistry()
        self.context = ContextManager(token_budget=token_budget)
        self.router = router or SpecialistRouter()
        self.scheduler = scheduler or MeshComputeScheduler()
        self.grounding_fn = grounding_fn

    def run_turn(
        self,
        prompt: str,
        *,
        history: list[dict[str, Any]] | None = None,
        surface: str = "chat",
        explicit_specialist: str | None = None,
        active_scopes: list[str] | None = None,
        model_call: ModelCallable,
        tool_exec: ToolExecutor,
        peer_executor: Callable[[str, WorkerTask], dict[str, Any]] | None = None,
        on_event: Callable[[dict[str, Any]], None] | None = None,
        max_rounds: int = 6,
    ) -> HarnessResult:
        def emit(evt: dict[str, Any]) -> None:
            if on_event is not None:
                try:
                    on_event(evt)
                except Exception:
                    pass

        profile, budget = self.router.route(prompt, surface=surface, explicit=explicit_specialist)
        self.context.ledger.specialist = profile.id
        if not self.context.ledger.objective:
            self.context.ledger.objective = prompt.strip()[:280]
        if active_scopes is not None:
            self.context.ledger.active_scopes = list(active_scopes)

        messages: list[dict[str, Any]] = [{"role": "system", "content": profile.system_preamble}]
        messages.extend(history or [])
        messages.append({"role": "user", "content": prompt})

        tool_events: list[dict[str, Any]] = []
        studio_widgets: list[dict[str, Any]] = []
        proposals: list[dict[str, Any]] = []
        evidence_snippets: list[str] = []
        final_text = ""

        for _ in range(max_rounds):
            shaped_msgs = self.context.fold_history(messages)
            payload = build_llama_payload(
                model=self.model_name,
                messages=shaped_msgs,
                profile=profile,
                thinking_budget=budget,
                tools=self.registry.active_wire_schemas(),
            )
            reply = model_call(payload)
            text = str(reply.get("text") or "")
            calls = list(reply.get("tool_calls") or [])

            assistant_msg: dict[str, Any] = {"role": "assistant", "content": text}
            if calls:
                assistant_msg["tool_calls"] = calls
            messages.append(assistant_msg)

            if not calls:
                final_text = text
                break

            for call in calls:
                name = str(call.get("name") or "")
                args = dict(call.get("arguments") or {})
                call_id = str(call.get("id") or f"call_{len(tool_events)}")
                emit({"type": "tool", "status": "started", "tool": name, "call_id": call_id})

                if name == "tool_search":
                    result = {"loaded": self.registry.search_and_load(str(args.get("query", "")))}
                elif name == "ws_read" and str(args.get("uri", "")).startswith("buf://"):
                    result = self.context.buffers.read(
                        str(args["uri"]),
                        start_line=int(args.get("startLine") or 1),
                        end_line=int(args["endLine"]) if args.get("endLine") else None,
                    )
                elif name == "swarm_dispatch":
                    tasks = [
                        WorkerTask(
                            id=str(t.get("id", f"t{idx}")),
                            goal=str(t.get("goal", "")),
                            specialist=str(t.get("specialist") or profile.id),
                            read_uris=tuple(t.get("read_uris") or ()),
                            area_ids=tuple(t.get("area_ids") or ("general",)),
                        )
                        for idx, t in enumerate(args.get("tasks") or [])
                    ]
                    result = self.scheduler.dispatch_swarm(
                        tasks,
                        placement=str(args.get("placement") or "auto"),
                        local_executor=lambda _p, wt: tool_exec("swarm_worker", {"task": wt}),
                        peer_executor=peer_executor,
                    )
                else:
                    result = tool_exec(name, args)

                if name == "studio_emit" and isinstance(result, dict):
                    studio_widgets.append(result)
                    # Closed-loop Studio diagnostics probe: attach any runtime sandbox errors for immediate self-repair.
                    wid = result.get("widgetId")
                    if wid and args.get("action") != "clear":
                        try:
                            diag = tool_exec("studio_diagnostics", {"widgetId": wid})
                            if isinstance(diag, dict) and diag.get("errors"):
                                result = {**result, "runtime_errors": diag["errors"]}
                        except Exception:
                            pass
                    emit({"type": "studio_widget", "widget": result})
                if name == "ws_propose" and isinstance(result, dict):
                    proposals.append(result)
                    emit({"type": "proposal_staged", "proposal": result})
                if name == "ws_read" and isinstance(result, dict):
                    if result.get("uri") and result.get("rev"):
                        self.context.ledger.pin_citation(f"{result['uri']}@{result['rev']}")
                    if result.get("content"):
                        evidence_snippets.append(str(result["content"])[:1500])

                serialized = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
                sliced = self.context.shape_tool_observation(name, serialized)
                tool_events.append({"id": call_id, "name": name, "arguments": args, "sliced": len(serialized) > len(sliced)})
                emit({"type": "tool", "status": "finished", "tool": name, "call_id": call_id})
                messages.append({"role": "tool", "tool_call_id": call_id, "content": sliced})

        grounding = self.grounding_fn(final_text, evidence_snippets) if (self.grounding_fn and final_text) else None
        return HarnessResult(
            text=final_text,
            specialist=profile.id,
            thinking_budget=budget,
            loaded_packs=sorted(self.registry.loaded_packs),
            tool_events=tool_events,
            studio_widgets=studio_widgets,
            proposals=proposals,
            grounding=grounding,
        )
