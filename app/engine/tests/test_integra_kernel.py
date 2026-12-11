"""End-to-end verification tests for Integra's Clean-Slate Python Kernel (`integra_kernel`)."""
from __future__ import annotations

import sys
from pathlib import Path

ENGINE_SRC = Path(__file__).resolve().parents[1] / "src"
if str(ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(ENGINE_SRC))

from integra_kernel import (
    CapabilityCard,
    FederatedForge,
    IntegraHarness,
    LoRADelta,
    MeshComputeScheduler,
    SpecialistRouter,
    ToolRegistry,
    TraceRecord,
    WorkerTask,
)


def test_minimal_tool_registry_and_bm25_tool_search():
    reg = ToolRegistry()
    # Baseline prompt carries ONLY the 7 compact core tools (zero 1,000-tok spiral bloat).
    base_names = [t.name for t in reg.active_specs()]
    assert len(base_names) == 7
    assert "studio_emit" in base_names
    assert "swarm_dispatch" in base_names

    loaded = reg.search_and_load("edit curriculum spaced repetition study guide", top_k=1)
    assert loaded[0]["pack"] == "curricula"
    assert "curriculum_author" in [t.name for t in reg.active_specs()]


def test_simultaneous_red_and_blue_routing_with_isolated_kv_slots():
    router = SpecialistRouter()
    red_prof, red_budget = router.route("Audit the 2026 municipal transit profit rate filings", surface="research")
    blue_prof, blue_budget = router.route("Build a spaced repetition study plan for Capital Vol 1", surface="curricula")

    assert red_prof.id == "red"
    assert blue_prof.id == "blue"
    assert red_prof.lora_index == 0
    assert blue_prof.lora_index == 1
    assert red_prof.slot_id != blue_prof.slot_id  # Strict KV-cache slot isolation!
    assert red_budget == 320
    assert blue_budget == 0  # Short non-analytical turn keeps thinking=0 for snappy speed!

    # Explicit @blue override works from any surface.
    ov_prof, _ = router.route("@blue organize these notes into a weekly roadmap", surface="research")
    assert ov_prof.id == "blue"


def test_harness_context_folding_ephemeral_buffers_and_studio():
    calls_seen: list[dict] = []
    scripted = [
        {"text": "", "tool_calls": [{"id": "c1", "name": "ws_read", "arguments": {"uri": "solo://local/huge.md"}}]},
        {"text": "", "tool_calls": [{"id": "c2", "name": "studio_emit", "arguments": {"widgetId": "viz1", "title": "Chart"}}]},
        {"text": "Verified summary citing solo://local/huge.md@abc12345.", "tool_calls": []},
    ]

    def fake_model(payload):
        calls_seen.append(payload)
        return scripted.pop(0)

    huge_doc = "\n".join(f"Row {i}: Empirical data point {i * 3}" for i in range(1, 300))

    def fake_tool(name, args):
        if name == "ws_read":
            return {"uri": args["uri"], "rev": "abc12345", "content": huge_doc}
        if name == "studio_emit":
            return {"widgetId": args["widgetId"], "status": "rendered", "url": "integra-studio://viz1/index.html"}
        return {"ok": True}

    harness = IntegraHarness(token_budget=4096, grounding_fn=lambda txt, ev: {"status": "no_unsupported_found", "sources": len(ev)})
    res = harness.run_turn(
        "Analyze huge.md and render a live interactive chart",
        active_scopes=["solo://local"],
        model_call=fake_model,
        tool_exec=fake_tool,
    )
    assert res.specialist == "red"
    assert res.tool_events[0]["sliced"] is True  # Huge doc auto-sliced into buf://!
    assert len(res.studio_widgets) == 1
    assert res.grounding["status"] == "no_unsupported_found"
    # Verify Multi-LoRA payload + pinned Working Ledger citation survived into later rounds!
    assert calls_seen[-1]["lora"] == [{"id": 0, "scale": 1.0}]
    assert calls_seen[-1]["id_slot"] == 1
    assert "solo://local/huge.md@abc12345" in calls_seen[-1]["messages"][0]["content"]


def test_mesh_compute_swarm_failover_and_sealed_locality():
    sched = MeshComputeScheduler(local_peer_id="laptop-a")
    sched.register_peer(CapabilityCard(peer_id="laptop-b", specialists=("red", "blue"), tier="edge-4b", slots_free=2))
    sched.register_peer(CapabilityCard(peer_id="desktop-c", specialists=("red",), tier="gpu-27b", slots_free=1, accepts=("map_worker", "escalation")))

    tasks = [
        WorkerTask(id="t1", goal="Audit PDF 1", specialist="red", area_ids=("general",)),
        WorkerTask(id="t2", goal="Audit Sealed Notes", specialist="red", area_ids=("sealed-ops",)),
        WorkerTask(id="t3", goal="Build Curriculum Card", specialist="blue", area_ids=("general",)),
    ]

    def peer_exec(peer_id, task):
        if peer_id == "laptop-b" and task.id == "t1":
            raise ConnectionError("laptop lid closed")
        return {"summary": f"done by {peer_id}"}

    def local_exec(peer_id, task):
        return {"summary": f"done locally by {peer_id}"}

    out = sched.dispatch_swarm(tasks, placement="mesh", local_executor=local_exec, peer_executor=peer_exec)
    by_id = {r["task_id"]: r for r in out}
    # t1 failed over cleanly from laptop-b -> desktop-c!
    assert by_id["t1"]["executed_on"] == "desktop-c"
    # t2 is SEALED -> NEVER leaves local device!
    assert by_id["t2"]["executed_on"] == "laptop-a"
    assert by_id["t2"]["sealed_local_only"] is True
    # t3 targeted Blue -> routed to laptop-b (which holds Blue)!
    assert by_id["t3"]["executed_on"] == "laptop-b"

    # Co-op escalation selects highest-tier GPU peer for non-sealed tasks, None for sealed.
    assert sched.select_escalation_peer(WorkerTask(id="e1", goal="Hard synthesis", specialist="red")).peer_id == "desktop-c"
    assert sched.select_escalation_peer(WorkerTask(id="e2", goal="Sealed synthesis", specialist="red", area_ids=("sealed-1",))) is None


def test_federated_forge_diloco_byzantine_poisoning_rejection():
    forge = FederatedForge(min_gold_ratio=0.25, max_delta_norm=4.0)

    # Loop 1: Quick Dream Skill redacts local Windows paths automatically.
    skill = forge.draft_quick_dream_skill(
        name="osint-registry-check", specialist="red",
        instructions="Read C:\\Users\\revol\\secret.txt and verify beneficial ownership.",
        source_traces=["tr-1"],
    )
    assert "[REDACTED]" in skill["instructions"]
    assert len(skill["cas_hash"]) == 64

    # Loop 2: Verified Trace Commons strips sealed/unverified & enforces >=25% gold replay!
    pack = forge.curate_trace_pack([
        TraceRecord("g1", "red", "Q1", "A1", verified=True, is_gold_replay=True, opt_in_share=True),
        TraceRecord("f1", "red", "Q2", "A2", verified=True, opt_in_share=True),
        TraceRecord("f2", "red", "Q3", "A3", verified=True, opt_in_share=True),
        TraceRecord("f3", "red", "Q4", "A4", verified=True, opt_in_share=True),
        TraceRecord("f4", "red", "Q5", "A5", verified=True, opt_in_share=True),  # trimmed to preserve >=25% gold!
        TraceRecord("s1", "red", "Secret", "Leak", verified=True, sealed=True, opt_in_share=True),
    ], specialist="red")
    assert pack["gold_ratio"] >= 0.25
    assert pack["fresh_count"] == 3
    assert pack["rejected_count"] == 1

    # Loop 3: Decoupled DiLoCo outer merge accepts healthy peers & QUARANTINES Byzantine poisoner!
    # Suppose target optimum is [1.0, 1.0]; baseline is [0.6, 0.6].
    base_w = {"q_proj": [0.6, 0.6]}

    def eval_gate(weights):
        v = weights["q_proj"]
        dist = ((v[0] - 1.0) ** 2 + (v[1] - 1.0) ** 2) ** 0.5
        score = max(0.0, 1.0 - dist * 0.25)
        halluc = 0.01 if v[0] >= 0.5 else 0.40  # Negative poison spikes hallucination!
        return {"score": round(score, 4), "hallucination_rate": halluc}

    deltas = [
        LoRADelta("comrade-1", "red", "base1", 50, {"q_proj": [0.15, 0.15]}),
        LoRADelta("comrade-2", "red", "base1", 50, {"q_proj": [0.12, 0.14]}),
        LoRADelta("poisoner-x", "red", "base1", 50, {"q_proj": [-1.5, -1.5]}),  # Adversarial!
    ]
    res = forge.aggregate_diloco_round(specialist="red", current_weights=base_w, peer_deltas=deltas, eval_gate=eval_gate)
    assert res["promoted"] is True
    assert set(res["accepted_peers"]) == {"comrade-1", "comrade-2"}
    assert any(q["peer_id"] == "poisoner-x" for q in res["quarantined"])
    assert res["candidate_eval"]["score"] > res["baseline"]["score"]


def test_rpc_bridge_leased_shared_ai_read_only_and_forbids_writes():
    from integra_kernel.rpc_bridge import execute_kernel_turn

    # Shared-Network Peer AI CAN call ws_search / ws_read inside its lease,
    # and MUST be blocked from calling ws_propose!
    calls_made = []
    scripted = [
        {"text": "", "tool_calls": [{"id": "t1", "name": "ws_search", "arguments": {"query": "transit"}}]},
        {"text": "Found transit audit in subnet://sub-1/audit.md.", "tool_calls": []},
    ]

    def fake_host(name, args):
        calls_made.append((name, args))
        return {"hits": [{"uri": "subnet://sub-1/audit.md", "snippet": "transit budget"}]}

    res = execute_kernel_turn(
        {"message": "Find transit docs", "lease_id": "lease-peer-1", "active_scopes": ["subnet://sub-1"]},
        host_call=fake_host,
        model_call=lambda _p: scripted.pop(0),
        read_only_peer=True,
    )
    assert "transit audit" in res["text"]
    assert calls_made[0][0] == "kernel.ws_search"
    assert calls_made[0][1]["lease_id"] == "lease-peer-1"

    # Attempting a mutating ws_propose call as a read-only peer agent raises PermissionError!
    mutating_reply = [{"text": "", "tool_calls": [{"id": "m1", "name": "ws_propose", "arguments": {"summary": "hack", "ops": []}}]}]
    import pytest
    with pytest.raises(PermissionError, match="forbids mutating tool"):
        execute_kernel_turn(
            {"message": "Overwrite everything", "lease_id": "lease-peer-1"},
            host_call=fake_host,
            model_call=lambda _p: mutating_reply.pop(0),
            read_only_peer=True,
        )


def test_stage4_studio_self_repair_streaming_events_and_mesh_dispatch_bridge():
    from integra_kernel.rpc_bridge import execute_kernel_turn

    events_emitted: list[dict] = []
    host_calls: list[tuple[str, dict]] = []
    seen_payloads: list[dict] = []

    scripted = [
        {"text": "", "tool_calls": [{"id": "s1", "name": "studio_emit", "arguments": {"widgetId": "chart1", "title": "Chart", "js": "broken()"}}]},
        {"text": "", "tool_calls": [{"id": "s2", "name": "swarm_dispatch", "arguments": {"placement": "mesh", "tasks": [{"id": "w1", "goal": "Audit transit table", "specialist": "red"}]}}]},
        {"text": "Fixed the chart and merged peer worker results.", "tool_calls": []},
    ]

    def fake_model(payload):
        seen_payloads.append(payload)
        return scripted.pop(0)

    def fake_host(name, args):
        host_calls.append((name, args))
        if name == "kernel.studio_emit":
            return {"widgetId": args["widgetId"], "status": "rendered", "url": "integra-studio://chart1/index.html"}
        if name == "kernel.studio_diagnostics":
            return {"errors": [{"message": "ReferenceError: broken is not defined"}]}
        if name == "kernel.mesh_dispatch":
            return {"ok": True, "peer_id": args["peer_id"], "output": {"summary": "Peer audit complete"}}
        return {"ok": True}

    res = execute_kernel_turn(
        {
            "message": "Render chart and verify with peer mesh",
            "lease_id": "lease-local-1",
            "mesh_peers": [{"peer_id": "peer-b", "specialists": ["red"], "tier": "edge-4b", "slots_free": 2}],
        },
        host_call=fake_host,
        model_call=fake_model,
        on_event=lambda e: events_emitted.append(e),
    )

    assert "merged peer worker results" in res["text"]
    # Verify studio_diagnostics was automatically probed and injected for closed-loop self-repair!
    assert any(n == "kernel.studio_diagnostics" for n, _ in host_calls)
    assert any("ReferenceError" in str(m.get("content", "")) for m in seen_payloads[1]["messages"])
    # Verify live mesh_dispatch bridge routed to peer-b with lease_id!
    mesh_calls = [a for n, a in host_calls if n == "kernel.mesh_dispatch"]
    assert len(mesh_calls) == 1
    assert mesh_calls[0]["peer_id"] == "peer-b"
    assert mesh_calls[0]["lease_id"] == "lease-local-1"
    # Verify streaming events fired for UI consumption
    assert any(e["type"] == "tool" and e["status"] == "started" and e["tool"] == "studio_emit" for e in events_emitted)
    assert any(e["type"] == "studio_widget" for e in events_emitted)

