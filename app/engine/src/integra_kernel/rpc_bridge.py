"""Protocol v2 JSONL RPC bridge exposing Integra's Clean-Slate Kernel (`integra_kernel`).

Hooks cleanly into `integra_runtime.server.Server` via three first-class ops:
- `kernel.turn`           — Run unified IntegraHarness (7-tool compact core + BM25 tool_search +
                            MemAgent Context-Folding + buf:// slicing + Red/Blue Multi-LoRA routing
                            + Zero-Trust studio_emit + swarm_dispatch + inline NLI grounding).
- `kernel.swarm_dispatch` — Direct task-level multi-peer worker swarm execution.
- `kernel.forge`          — Quick Dreams (`draft_skill`), Verified Trace Commons (`curate_trace_pack`),
                            and Eval-Gated Decoupled DiLoCo (`aggregate_diloco_round`).

Also powers `complete_leased_shared_ai()` so Shared-Network Peer AI uses the exact same Harness
under a strictly read-only CapGate CapabilityLease instead of a crippled tool-free text box!
"""
from __future__ import annotations

import threading
import uuid
from typing import Any

from .federated_forge import FederatedForge, LoRADelta, TraceRecord
from .harness import IntegraHarness
from .mesh_compute import CapabilityCard, MeshComputeScheduler, WorkerTask
from .router import SpecialistRouter

READ_ONLY_PEER_TOOLS = frozenset({"ws_browse", "ws_search", "ws_read", "studio_emit", "tool_search"})


def _default_grounding(text: str, evidence: list[str]) -> dict[str, Any]:
    """Use Integra's existing local NLI grounding judge when available; never pretend unchecked == verified."""
    if not evidence:
        return {"status": "unchecked", "reason": "no_evidence_snippets"}
    try:
        from integra_runtime import grounding as rt_grounding
        judge = rt_grounding.default_judge()
        if judge is None:
            return {"status": "unchecked", "reason": "local_nli_model_not_loaded"}
        excerpt = "\n\n".join(evidence[:4])[:1800]
        score = float(judge(text[:380], excerpt))
        return {
            "status": "no_unsupported_found" if score >= rt_grounding.GROUNDED else "unresolved",
            "entailment_score": round(score, 4),
        }
    except Exception:
        return {"status": "unchecked", "reason": "nli_unavailable"}


def _build_provider_caller(config: Any):
    """Wrap integra_runtime's existing Provider (local llama-server, Chutes, OpenAI-compat) cleanly."""
    from integra_runtime.providers import create_provider

    provider = create_provider(config)

    def call_model(payload: dict[str, Any]) -> dict[str, Any]:
        # Pass Multi-LoRA / slot metadata through when talking to local llama-server.
        if hasattr(provider, "lora_options"):
            provider.lora_options = {
                "lora": payload.get("lora"),
                "id_slot": payload.get("id_slot"),
                "reasoning_budget": payload.get("reasoning_budget"),
            }
        resp = provider.complete(payload["messages"], tools=payload.get("tools"))
        return {
            "text": resp.text,
            "tool_calls": [
                {"id": tc.id, "name": tc.name, "arguments": tc.arguments}
                for tc in (resp.tool_calls or [])
            ],
        }

    return call_model


def execute_kernel_turn(
    message: dict[str, Any],
    *,
    host_call,
    model_call=None,
    config=None,
    read_only_peer: bool = False,
    on_event=None,
) -> dict[str, Any]:
    """Execute one unified `IntegraHarness` turn (local or read-only peer-agent)."""
    prompt = str(message.get("message") or "").strip()
    if not prompt:
        raise ValueError("Kernel turn requires a non-empty message")
    lease_id = message.get("lease_id")
    surface = str(message.get("surface") or "chat")
    explicit = message.get("specialist")
    active_scopes = list(message.get("active_scopes") or [])
    history = list(message.get("history") or [])
    token_budget = int(message.get("token_budget") or 8192)
    max_rounds = min(8, int(message.get("max_rounds") or 6))

    scheduler = MeshComputeScheduler(local_peer_id=str(message.get("local_peer_id") or "local"))
    for p in message.get("mesh_peers") or []:
        scheduler.register_peer(CapabilityCard(
            peer_id=str(p["peer_id"]),
            specialists=tuple(p.get("specialists") or ("red",)),
            tier=str(p.get("tier") or "edge-4b"),
            slots_free=int(p.get("slots_free", 1)),
            accepts=tuple(p.get("accepts") or ("map_worker",)),
        ))

    def tool_exec(name: str, args: dict[str, Any]) -> Any:
        if read_only_peer and name not in READ_ONLY_PEER_TOOLS:
            raise PermissionError(f'Peer AI lease forbids mutating tool "{name}"')
        call_args = dict(args)
        if lease_id:
            call_args["lease_id"] = lease_id
        host_name = f"kernel.{name}" if not name.startswith("kernel.") else name
        return host_call(host_name, call_args)

    def peer_executor(peer_id: str, wt: WorkerTask) -> dict[str, Any]:
        call_args: dict[str, Any] = {
            "peer_id": peer_id,
            "task": {
                "id": wt.id,
                "goal": wt.goal,
                "specialist": wt.specialist,
                "read_uris": list(wt.read_uris),
                "area_ids": list(wt.area_ids),
            },
        }
        if lease_id:
            call_args["lease_id"] = lease_id
        return host_call("kernel.mesh_dispatch", call_args)

    caller = model_call or _build_provider_caller(config)
    harness = IntegraHarness(
        model_name=str(getattr(config, "model", "") or message.get("model") or "qwen3.5-4b-base"),
        token_budget=token_budget,
        router=SpecialistRouter(),
        scheduler=scheduler,
        grounding_fn=_default_grounding,
    )
    res = harness.run_turn(
        prompt,
        history=history,
        surface=surface,
        explicit_specialist=explicit,
        active_scopes=active_scopes,
        model_call=caller,
        tool_exec=tool_exec,
        peer_executor=peer_executor if message.get("mesh_peers") else None,
        on_event=on_event,
        max_rounds=max_rounds,
    )
    return {
        "text": res.text,
        "specialist": res.specialist,
        "thinking_budget": res.thinking_budget,
        "loaded_packs": res.loaded_packs,
        "tool_events": res.tool_events,
        "studio_widgets": res.studio_widgets,
        "proposals": res.proposals,
        "grounding": res.grounding,
    }


def dispatch_kernel_op(server: Any, op: str, msg: dict[str, Any], ident: Any) -> bool:
    """Handle `kernel.*` operations inside `integra_runtime.server.Server`."""
    if op == "kernel.turn":
        cancel = threading.Event()
        sid = str(msg.get("session_id") or f"kernel:{ident}")
        session = getattr(server, "sessions", {}).get(sid)
        turn_id = uuid.uuid4().hex
        task_id = msg.get("task_id")
        stream = bool(msg.get("stream"))
        effective_config = getattr(session, "config", None) or server.config

        def on_event(evt: dict[str, Any]) -> None:
            if not stream:
                return
            if evt.get("type") == "tool":
                server.send({
                    "type": "tool",
                    "session_id": sid,
                    "turn_id": turn_id,
                    "task_id": task_id,
                    "status": evt.get("status"),
                    "tool": evt.get("tool"),
                })
            elif evt.get("type") == "proposal_staged":
                prop = evt.get("proposal") or {}
                server.send({
                    "type": "proposal",
                    "session_id": sid,
                    "turn_id": turn_id,
                    "task_id": task_id,
                    "proposal_id": prop.get("proposalId"),
                    "summary": prop.get("summary") or "Proposed workspace change",
                    "kernel_proposal": True,
                })

        def work():
            try:
                out = execute_kernel_turn(
                    msg,
                    host_call=lambda name, args: server.callback(sid, name, args, cancel),
                    config=effective_config,
                    read_only_peer=bool(msg.get("read_only_peer")),
                    on_event=on_event,
                )
                if session is not None and out.get("text"):
                    session.history.append({"role": "user", "content": str(msg.get("message") or "")})
                    session.history.append({"role": "assistant", "content": str(out["text"])})
                if stream:
                    server.send({
                        "type": "answer",
                        "session_id": sid,
                        "turn_id": turn_id,
                        "task_id": task_id,
                        "text": out.get("text") or "",
                        "sources": [],
                        "specialist": out.get("specialist"),
                        "grounding": out.get("grounding"),
                    })
                    server.send({
                        "type": "done",
                        "session_id": sid,
                        "turn_id": turn_id,
                        "task_id": task_id,
                        "status": "completed",
                    })
                server.reply(ident, {"turn_id": turn_id, **out})
            except Exception as exc:
                if stream:
                    server.send({"type": "error", "session_id": sid, "turn_id": turn_id, "message": str(exc)})
                    server.send({"type": "done", "session_id": sid, "turn_id": turn_id, "task_id": task_id, "status": "error"})
                server.error(ident, exc)

        server.start_worker(work)
        return True

    if op == "kernel.forge":
        action = str(msg.get("action") or "")
        forge = FederatedForge()
        if action == "draft_skill":
            server.reply(ident, forge.draft_quick_dream_skill(
                name=str(msg.get("name") or ""),
                specialist=str(msg.get("specialist") or "red"),
                instructions=str(msg.get("instructions") or ""),
                source_traces=list(msg.get("source_traces") or []),
            ))
            return True
        if action == "curate_traces":
            records = [TraceRecord(**r) for r in (msg.get("traces") or [])]
            server.reply(ident, forge.curate_trace_pack(records, specialist=str(msg.get("specialist") or "red")))
            return True
        if action == "aggregate_diloco":
            deltas = [LoRADelta(**d) for d in (msg.get("deltas") or [])]
            server.reply(ident, forge.aggregate_diloco_round(
                deltas=deltas,
                eval_scores=dict(msg.get("eval_scores") or {}),
                baseline_score=float(msg.get("baseline_score") or 0.0),
                min_gain=float(msg.get("min_gain") or 0.01),
            ))
            return True
        raise ValueError(f"Unsupported kernel.forge action: {action}")

    return False
