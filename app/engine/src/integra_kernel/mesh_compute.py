"""Kernel 5: CollectiveAI Task-Level Mesh Compute Scheduler.

Distributes agentic work across online comrades at the TASK level (zero WAN per-token latency):
1. Parallel Multi-Peer Worker Swarm (`swarm_dispatch(..., placement="mesh")`): farms independent
   read-only subtasks across comrades' idle Red-4B / Blue-4B laptops with automatic failover.
2. Co-op Escalation Pool: routes hard non-sealed turns to volunteer desktop GPUs (`gpu-27b`)
   or shared auto-warm `chutes_power` deployments with per-member rate fairness.
3. Strict Sealed-Area Invariant: sealed content NEVER leaves the local device.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

TIER_RANK = {"edge-4b": 1, "mid-9b": 2, "gpu-27b": 3, "coop-cloud": 4}


@dataclass
class CapabilityCard:
    peer_id: str
    specialists: tuple[str, ...] = ("red",)
    tier: str = "edge-4b"
    slots_free: int = 1
    accepts: tuple[str, ...] = ("map_worker", "critique")
    lora_hashes: dict[str, str] = field(default_factory=dict)
    online: bool = True


@dataclass(frozen=True)
class WorkerTask:
    id: str
    goal: str
    specialist: str = "red"
    read_uris: tuple[str, ...] = ()
    area_ids: tuple[str, ...] = ("general",)
    requires_escalation: bool = False


PeerExecutor = Callable[[str, WorkerTask], dict[str, Any]]


class MeshComputeScheduler:
    """Schedules parallel read-only tasks across local workers and online network peers."""

    def __init__(self, local_peer_id: str = "local") -> None:
        self.local_peer_id = local_peer_id
        self.peers: dict[str, CapabilityCard] = {}

    def register_peer(self, card: CapabilityCard) -> None:
        self.peers[card.peer_id] = card

    def remove_peer(self, peer_id: str) -> None:
        self.peers.pop(peer_id, None)

    def _is_sealed(self, task: WorkerTask) -> bool:
        return any(str(a).startswith("sealed") for a in task.area_ids)

    def candidate_peers_for(self, task: WorkerTask, *, kind: str = "map_worker") -> list[CapabilityCard]:
        """Return online peers eligible to execute a non-sealed task, sorted by free slots & tier."""
        if self._is_sealed(task):
            return []
        matches = [
            c for c in self.peers.values()
            if c.online
            and c.slots_free > 0
            and kind in c.accepts
            and (task.specialist == "auto" or task.specialist in c.specialists)
        ]
        matches.sort(key=lambda c: (-TIER_RANK.get(c.tier, 0) if task.requires_escalation else 0, -c.slots_free, c.peer_id))
        return matches

    def select_escalation_peer(self, task: WorkerTask) -> CapabilityCard | None:
        """Select the highest-tier volunteer GPU or Co-op Cloud peer for a hard non-sealed turn."""
        if self._is_sealed(task):
            return None
        cands = [
            c for c in self.peers.values()
            if c.online
            and c.slots_free > 0
            and "escalation" in c.accepts
            and TIER_RANK.get(c.tier, 0) >= TIER_RANK["gpu-27b"]
            and (task.specialist == "auto" or task.specialist in c.specialists)
        ]
        cands.sort(key=lambda c: (-TIER_RANK.get(c.tier, 0), -c.slots_free, c.peer_id))
        return cands[0] if cands else None

    def dispatch_swarm(
        self,
        tasks: list[WorkerTask],
        *,
        placement: str = "auto",
        local_executor: PeerExecutor,
        peer_executor: PeerExecutor | None = None,
    ) -> list[dict[str, Any]]:
        """Execute a batch of independent worker tasks with transparent failover to surviving peers or local."""
        results: list[dict[str, Any]] = []
        rr_index = 0

        for task in tasks:
            if self._is_sealed(task) or placement == "local" or peer_executor is None:
                res = local_executor(self.local_peer_id, task)
                results.append({"task_id": task.id, "executed_on": self.local_peer_id, "sealed_local_only": self._is_sealed(task), **res})
                continue

            cands = self.candidate_peers_for(task, kind="escalation" if task.requires_escalation else "map_worker")
            executed: dict[str, Any] | None = None
            last_error: str | None = None

            if cands:
                rotated = [cands[(rr_index + offset) % len(cands)] for offset in range(len(cands))]
                rr_index += 1
                for card in rotated:
                    try:
                        res = peer_executor(card.peer_id, task)
                        executed = {"task_id": task.id, "executed_on": card.peer_id, "tier": card.tier, **res}
                        break
                    except Exception as exc:
                        last_error = str(exc)
                        continue

            if executed is None:
                # Graceful fallback: never drop collective work when a peer closes their laptop!
                res = local_executor(self.local_peer_id, task)
                executed = {
                    "task_id": task.id,
                    "executed_on": self.local_peer_id,
                    "fallback_from_error": last_error,
                    **res,
                }
            results.append(executed)
        return results
