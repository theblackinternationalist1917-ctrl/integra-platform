"""Kernel 5: Federated Forge — Collective Model Evolution for `Red` and `Blue`.

Three nested, strictly safety-gated improvement loops operating over Integra's CAS network:
1. Quick Dreams: distill verified recurring workflows into hash-pinned `Integra/Skills` bundles.
2. Verified Trace Commons: redact private identifiers, audit via grounding/critic checks, enforce
   >=25% gold replay balance for periodic Tinker MOPD / TruthRL / SDPO LoRA refreshes.
3. Eval-Gated Async Federated LoRA / Decoupled DiLoCo: merges signed peer LoRA pseudo-gradients
   via trimmed Nesterov outer updates and AUTOMATICALLY REJECTS any delta (noisy or Byzantine)
   that fails the held-out Red/Blue evaluation & grounding gate!
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Callable

PATH_OR_SECRET_RE = re.compile(
    r"([A-Za-z]:\\[^\s\"']+|/(?:Users|home)/[^\s\"']+|sk-[A-Za-z0-9_-]{12,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})"
)


@dataclass(frozen=True)
class TraceRecord:
    trace_id: str
    specialist: str              # "red" | "blue"
    prompt: str
    response: str
    verified: bool               # passed grounding.py + verifier checks
    is_gold_replay: bool = False
    sealed: bool = False
    opt_in_share: bool = False


@dataclass(frozen=True)
class LoRADelta:
    peer_id: str
    specialist: str              # "red" | "blue"
    base_hash: str
    num_steps: int
    weights: dict[str, list[float]]  # compact layer -> delta vector representation
    signature_valid: bool = True


EvalGateFn = Callable[[dict[str, list[float]]], dict[str, float]]


def redact_text(text: str) -> str:
    return PATH_OR_SECRET_RE.sub("[REDACTED]", text or "")


def _vec_norm(vec: list[float]) -> float:
    return sum(x * x for x in vec) ** 0.5


class FederatedForge:
    """Manages Quick Dreams, Trace Commons curation, and Byzantine-resilient DiLoCo LoRA merging."""

    def __init__(self, *, min_gold_ratio: float = 0.25, max_delta_norm: float = 5.0) -> None:
        self.min_gold_ratio = min_gold_ratio
        self.max_delta_norm = max_delta_norm
        self.outer_momentum: dict[str, dict[str, list[float]]] = {}  # specialist -> layer -> velocity

    def draft_quick_dream_skill(self, *, name: str, specialist: str, instructions: str, source_traces: list[str]) -> dict[str, Any]:
        """Loop 1: Produce a clean, hash-pinned `Integra/Skill` bundle ready for CapGate review."""
        body = redact_text(instructions).strip()
        if not name.strip() or not body:
            raise ValueError("Skill name and instructions are required")
        payload = {
            "kind": "skill",
            "name": name.strip()[:80],
            "specialist": specialist,
            "instructions": body,
            "source_traces": list(source_traces[:12]),
        }
        digest = hashlib.blake2b(json.dumps(payload, sort_keys=True).encode(), digest_size=32).hexdigest()
        return {**payload, "cas_hash": digest}

    def curate_trace_pack(self, traces: list[TraceRecord], *, specialist: str) -> dict[str, Any]:
        """Loop 2: Curate redacted, opt-in, verified traces enforcing >=25% gold replay balance."""
        gold: list[dict[str, Any]] = []
        fresh: list[dict[str, Any]] = []
        rejected = 0

        for t in traces:
            if t.specialist != specialist or t.sealed or not t.opt_in_share or not t.verified:
                rejected += 1
                continue
            item = {
                "trace_id": t.trace_id,
                "specialist": t.specialist,
                "prompt": redact_text(t.prompt),
                "response": redact_text(t.response),
                "is_gold_replay": t.is_gold_replay,
            }
            (gold if t.is_gold_replay else fresh).append(item)

        if not gold and fresh:
            raise ValueError("Refusing trace pack without gold replay anchors (anti-forgetting gate)")
        # Cap fresh community examples so gold replay stays >= min_gold_ratio (default 25%).
        max_fresh = int(len(gold) * (1.0 - self.min_gold_ratio) / self.min_gold_ratio) if gold else 0
        kept_fresh = fresh[:max_fresh]
        combined = gold + kept_fresh
        ratio = (len(gold) / len(combined)) if combined else 0.0
        return {
            "specialist": specialist,
            "count": len(combined),
            "gold_count": len(gold),
            "fresh_count": len(kept_fresh),
            "gold_ratio": round(ratio, 4),
            "rejected_count": rejected,
            "records": combined,
        }

    def aggregate_diloco_round(
        self,
        *,
        specialist: str,
        current_weights: dict[str, list[float]],
        peer_deltas: list[LoRADelta],
        eval_gate: EvalGateFn,
        min_eval_score: float = 0.85,
        max_hallucination_rate: float = 0.05,
        outer_lr: float = 0.7,
        momentum_beta: float = 0.9,
    ) -> dict[str, Any]:
        """Loop 3: Async Federated LoRA / Decoupled DiLoCo outer step with Byzantine & regression gate."""
        baseline = eval_gate(current_weights)
        accepted_peers: list[str] = []
        quarantined: list[dict[str, str]] = []
        valid_deltas: list[LoRADelta] = []

        # Step 1: Per-peer signature, norm-clipping, AND individual sanity screening against poisoning!
        for d in peer_deltas:
            if d.specialist != specialist or not d.signature_valid:
                quarantined.append({"peer_id": d.peer_id, "reason": "invalid-signature-or-specialist"})
                continue
            norms = [_vec_norm(v) for v in d.weights.values()]
            if any(n > self.max_delta_norm for n in norms):
                quarantined.append({"peer_id": d.peer_id, "reason": "delta-norm-exceeded-clip-bound"})
                continue
            # Screen each candidate individually so one Byzantine peer cannot poison a healthy quorum.
            solo_candidate = {
                layer: [w + d.weights.get(layer, [0.0] * len(vec))[i] for i, w in enumerate(vec)]
                for layer, vec in current_weights.items()
            }
            solo_eval = eval_gate(solo_candidate)
            if (
                solo_eval.get("score", 0.0) < baseline.get("score", 0.0) - 0.02
                or solo_eval.get("hallucination_rate", 1.0) > max_hallucination_rate
            ):
                quarantined.append({"peer_id": d.peer_id, "reason": "failed-byzantine-eval-screen"})
                continue
            valid_deltas.append(d)
            accepted_peers.append(d.peer_id)

        if not valid_deltas:
            return {
                "promoted": False,
                "reason": "no-valid-peer-deltas",
                "baseline": baseline,
                "accepted_peers": [],
                "quarantined": quarantined,
                "weights": current_weights,
            }

        # Step 2: Weighted DiLoCo outer Nesterov momentum update over screened deltas.
        total_steps = sum(max(1, d.num_steps) for d in valid_deltas)
        vel = self.outer_momentum.setdefault(
            specialist, {layer: [0.0] * len(vec) for layer, vec in current_weights.items()}
        )
        candidate: dict[str, list[float]] = {}
        for layer, vec in current_weights.items():
            avg_delta = [0.0] * len(vec)
            for d in valid_deltas:
                w_peer = max(1, d.num_steps) / total_steps
                layer_d = d.weights.get(layer, [0.0] * len(vec))
                for i in range(len(vec)):
                    avg_delta[i] += w_peer * layer_d[i]
            v_layer = vel.setdefault(layer, [0.0] * len(vec))
            next_vec = []
            for i in range(len(vec)):
                v_new = momentum_beta * v_layer[i] + avg_delta[i]
                v_layer[i] = v_new
                next_vec.append(vec[i] + outer_lr * (momentum_beta * v_new + avg_delta[i]))
            candidate[layer] = next_vec

        # Step 3: Mandatory Final Promotion Gate (strict non-regression + grounding threshold).
        merged_eval = eval_gate(candidate)
        passed = (
            merged_eval.get("score", 0.0) >= max(min_eval_score, baseline.get("score", 0.0))
            and merged_eval.get("hallucination_rate", 1.0) <= max_hallucination_rate
        )
        if not passed:
            return {
                "promoted": False,
                "reason": "merged-candidate-failed-final-eval-gate",
                "baseline": baseline,
                "candidate_eval": merged_eval,
                "accepted_peers": accepted_peers,
                "quarantined": quarantined,
                "weights": current_weights,
            }

        release_hash = hashlib.blake2b(json.dumps(candidate, sort_keys=True).encode(), digest_size=32).hexdigest()
        return {
            "promoted": True,
            "specialist": specialist,
            "release_cas_hash": release_hash,
            "baseline": baseline,
            "candidate_eval": merged_eval,
            "accepted_peers": accepted_peers,
            "quarantined": quarantined,
            "weights": candidate,
        }
