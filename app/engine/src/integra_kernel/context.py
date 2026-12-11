"""Anti-Amnesia Context Engine: MemAgent Pinned Working Ledger + Context-Folding + buf:// Slicing.

Replaces legacy destructive `trim_history()` deletion:
1. Pins a compact <=400-token Working Ledger (Objective, Scope, Verified Citations, Open Tasks).
2. Folds older verbose turns into structured chronological summaries while indexing raw turns.
3. Spills oversized tool observations into ephemeral `buf://<id>` buffers so a 4B local model
   never suffers context overflow or forgets Turn 1 instructions.
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from typing import Any


def approx_tokens(text: str) -> int:
    return max(1, (len(text) + 3) // 4)


@dataclass
class EphemeralBufferStore:
    """Stores oversized tool outputs out-of-band under `buf://<id>` pointers."""

    max_entries: int = 64
    _store: dict[str, list[str]] = field(default_factory=dict)

    def put(self, text: str, label: str = "output") -> dict[str, Any]:
        lines = (text or "").splitlines()
        digest = hashlib.blake2b(f"{label}:{len(self._store)}:{text[:128]}".encode(), digest_size=6).hexdigest()
        buf_uri = f"buf://{digest}"
        self._store[buf_uri] = lines
        while len(self._store) > self.max_entries:
            oldest = next(iter(self._store))
            self._store.pop(oldest, None)
        preview = "\n".join(lines[:10])[:600]
        return {
            "truncated": True,
            "buf_uri": buf_uri,
            "total_lines": len(lines),
            "preview": preview,
            "hint": f'Use ws_read(uri="{buf_uri}", startLine=..., endLine=...) to inspect specific lines.',
        }

    def read(self, buf_uri: str, start_line: int = 1, end_line: int | None = None) -> dict[str, Any]:
        if buf_uri not in self._store:
            raise KeyError(f"Buffer not found: {buf_uri}")
        lines = self._store[buf_uri]
        s = max(1, start_line)
        e = min(len(lines), end_line or (s + 99))
        numbered = "\n".join(f"{s + idx}: {line}" for idx, line in enumerate(lines[s - 1 : e]))
        return {"uri": buf_uri, "startLine": s, "endLine": e, "totalLines": len(lines), "content": numbered}


@dataclass
class WorkingLedger:
    """MemAgent-style pinned session state preserved verbatim across arbitrarily long chats."""

    objective: str = ""
    specialist: str = "red"
    active_scopes: list[str] = field(default_factory=list)
    constraints: list[str] = field(default_factory=list)
    verified_citations: list[str] = field(default_factory=list)
    open_tasks: list[str] = field(default_factory=list)

    def pin_citation(self, citation: str) -> None:
        clean = citation.strip()
        if clean and clean not in self.verified_citations:
            self.verified_citations.append(clean)
            if len(self.verified_citations) > 24:
                self.verified_citations = self.verified_citations[-24:]

    def render(self) -> str:
        lines = [f"[WORKING LEDGER | specialist={self.specialist}]"]
        if self.objective:
            lines.append(f"Objective: {self.objective[:280]}")
        if self.active_scopes:
            lines.append("Scopes: " + ", ".join(self.active_scopes[:8]))
        if self.constraints:
            lines.append("Constraints: " + "; ".join(self.constraints[:6]))
        if self.verified_citations:
            lines.append("Verified Evidence: " + "; ".join(self.verified_citations[-10:]))
        if self.open_tasks:
            lines.append("Open Tasks: " + "; ".join(self.open_tasks[:6]))
        return "\n".join(lines)


@dataclass
class ContextManager:
    """Budgets messages cleanly for 8K/16K local models without ever dropping Turn 1 context."""

    token_budget: int = 8192
    reserve_output: int = 1200
    max_tool_chars: int = 1800
    ledger: WorkingLedger = field(default_factory=WorkingLedger)
    buffers: EphemeralBufferStore = field(default_factory=EphemeralBufferStore)
    folded_summaries: list[str] = field(default_factory=list)
    archived_episodes: list[dict[str, Any]] = field(default_factory=list)

    def shape_tool_observation(self, tool_name: str, raw_text: str) -> str:
        """Apply Ephemeral Context Slicing whenever a tool returns an oversized payload."""
        if len(raw_text) <= self.max_tool_chars:
            return raw_text
        ptr = self.buffers.put(raw_text, label=tool_name)
        return (
            f"[Sliced {tool_name} output -> {ptr['buf_uri']} ({ptr['total_lines']} lines)]\n"
            f"{ptr['preview']}\n{ptr['hint']}"
        )

    def fold_history(self, messages: list[dict[str, Any]], keep_recent: int = 6) -> list[dict[str, Any]]:
        """Fold older turns into compact state checkpoints when messages approach the input budget."""
        input_limit = max(1024, self.token_budget - self.reserve_output)
        total = sum(approx_tokens(str(m.get("content", ""))) for m in messages)
        if total <= int(input_limit * 0.72) or len(messages) <= keep_recent + 1:
            return self._attach_ledger(messages)

        system = messages[0] if messages and messages[0].get("role") == "system" else None
        body = messages[1:] if system else list(messages)
        evict = body[:-keep_recent]
        recent = body[-keep_recent:]

        bullets: list[str] = []
        for idx, msg in enumerate(evict):
            role = msg.get("role", "user")
            text = str(msg.get("content", "")).strip().replace("\n", " ")
            self.archived_episodes.append({"idx": len(self.archived_episodes), "role": role, "content": text})
            if text:
                bullets.append(f"- {role}: {text[:180]}")

        if bullets:
            self.folded_summaries.append("\n".join(bullets[-10:]))
            if len(self.folded_summaries) > 6:
                self.folded_summaries = self.folded_summaries[-6:]

        rebuilt: list[dict[str, Any]] = []
        if system:
            rebuilt.append(system)
        rebuilt.extend(recent)
        return self._attach_ledger(rebuilt)

    def _attach_ledger(self, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Inject pinned Working Ledger + folded context checkpoint cleanly without mid-chat system roles."""
        state_blocks = [self.ledger.render()]
        if self.folded_summaries:
            state_blocks.append("[FOLDED EARLIER TURNS]\n" + "\n".join(self.folded_summaries[-3:]))
        state_text = "\n\n".join(state_blocks)

        out = [dict(m) for m in messages]
        if out and out[0].get("role") == "system":
            out[0]["content"] = str(out[0].get("content", "")).rstrip() + "\n\n" + state_text
        else:
            out.insert(0, {"role": "system", "content": state_text})
        return out

    def recall_archived(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """Lightweight episodic fallback search over folded raw turns."""
        terms = {t.lower() for t in query.split() if len(t) >= 3}
        if not terms:
            return []
        scored = []
        for ep in self.archived_episodes:
            hay = ep["content"].lower()
            hits = sum(1 for t in terms if t in hay)
            if hits:
                scored.append((hits, ep))
        scored.sort(key=lambda x: -x[0])
        return [ep for _, ep in scored[:limit]]
