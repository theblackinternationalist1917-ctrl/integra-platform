"""Read-only adapter for Hermes Agent 0.15.x.

Hermes exposes a caller-supplied ``system_message`` on the initial conversation call and
places it in the context tier of its cached system prompt. This adapter prepares that
message before the session starts: the original message remains a byte-for-byte prefix and
the plane contributes exactly one final line. It never imports Hermes and never changes
the user's installation.
"""

from __future__ import annotations

import argparse
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

from ..hooks import pre_turn
from ..policy import PreTurnDecision
from .inline import render

SUPPORTED_MAJOR_MINOR = (0, 15)


@dataclass(frozen=True)
class HermesInstall:
    prefix: Path
    site_packages: Path
    version: str
    system_prompt_module: Path

    @property
    def compatible(self) -> bool:
        parts = self.version.split(".")
        try:
            version = (int(parts[0]), int(parts[1]))
        except (ValueError, IndexError):
            return False
        return version == SUPPORTED_MAJOR_MINOR and _has_system_message_seam(
            self.system_prompt_module
        )

    @classmethod
    def inspect(cls, prefix: str | Path) -> "HermesInstall":
        """Inspect an installation by reading files only; no Hermes import or execution."""
        root = Path(prefix).expanduser().resolve()
        candidates = sorted(root.glob("lib/python*/site-packages"))
        if not candidates:
            raise FileNotFoundError(f"no site-packages found under Hermes prefix {root}")
        for site_packages in candidates:
            metadata = sorted(site_packages.glob("hermes_agent-*.dist-info/METADATA"))
            prompt = site_packages / "agent" / "system_prompt.py"
            if metadata and prompt.is_file():
                version = _metadata_value(metadata[-1], "Version")
                install = cls(root, site_packages, version, prompt)
                if not install.compatible:
                    raise RuntimeError(
                        f"Hermes {version} at {root} does not expose the supported 0.15 "
                        "system_message prompt seam"
                    )
                return install
        raise FileNotFoundError(f"no hermes-agent metadata and prompt module under {root}")


@dataclass(frozen=True)
class HermesSession:
    """The values a Hermes caller needs for its first ``run_conversation`` call."""

    system_message: str
    decision: PreTurnDecision
    roster: dict[str, str]


class HermesAdapter:
    """Prepare initial-session guidance for a verified Hermes installation."""

    def __init__(self, transport: Any, install: HermesInstall, *, thresholds=None) -> None:
        if not install.compatible:
            raise RuntimeError(f"unsupported Hermes installation: {install.version}")
        self.transport = transport
        self.install = install
        self.thresholds = thresholds

    def prepare_session(
        self,
        user_message: str,
        *,
        skill_roots: Iterable[str | Path],
        system_message: str = "",
        candidates: list[dict[str, Any]] | None = None,
    ) -> HermesSession:
        """Judge an initial turn and return the ``system_message`` Hermes should receive.

        Hermes caches its system prompt for a session, so this adapter is intentionally an
        initial-session hook, not a promise to mutate the prompt on every later turn.
        """
        roster = discover_skill_roster(skill_roots)
        evaluation = pre_turn(
            self.transport,
            thresholds=self.thresholds,
            user_message=user_message,
            roster=roster,
            candidates=candidates,
        )
        decision = evaluation.only
        guidance = render(decision)
        combined = system_message
        if guidance:
            combined = f"{system_message}\n{guidance}" if system_message else guidance
        return HermesSession(combined, decision, roster)


def _metadata_value(path: Path, key: str) -> str:
    prefix = key + ":"
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith(prefix):
            return line[len(prefix):].strip()
    raise ValueError(f"{path} has no {key} field")


def _has_system_message_seam(path: Path) -> bool:
    if not path.is_file():
        return False
    text = path.read_text(encoding="utf-8", errors="replace")
    return (
        "def build_system_prompt_parts" in text
        and "system_message" in text
        and "context_parts.append(system_message)" in text
    )


def _frontmatter(path: Path) -> dict[str, str]:
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    if not lines or lines[0].strip() != "---":
        raise ValueError(f"Hermes skill {path} has no YAML frontmatter")
    try:
        end = lines.index("---", 1)
    except ValueError as exc:
        raise ValueError(f"Hermes skill {path} has unterminated frontmatter") from exc
    out: dict[str, str] = {}
    i = 1
    while i < end:
        match = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", lines[i])
        if not match:
            i += 1
            continue
        key, value = match.groups()
        if value in {"|", ">"}:
            block: list[str] = []
            i += 1
            while i < end and (lines[i].startswith(" ") or not lines[i].strip()):
                if lines[i].strip():
                    block.append(lines[i].strip())
                i += 1
            out[key] = " ".join(block)
            continue
        out[key] = value.strip().strip("\"'")
        i += 1
    return out


def discover_skill_roster(skill_roots: Iterable[str | Path]) -> dict[str, str]:
    """Read Hermes ``SKILL.md`` indexes as ``name -> one-line description``."""
    roster: dict[str, str] = {}
    for root_value in skill_roots:
        root = Path(root_value).expanduser()
        if not root.exists():
            continue
        paths = [root] if root.name == "SKILL.md" else sorted(root.rglob("SKILL.md"))
        for path in paths:
            meta = _frontmatter(path)
            name = meta.get("name", "").strip()
            description = " ".join(meta.get("description", "").split())
            if not name or not description:
                raise ValueError(f"Hermes skill {path} needs name and description")
            if name in roster and roster[name] != description:
                raise ValueError(f"duplicate Hermes skill id {name!r}")
            roster[name] = description
    if not roster:
        raise ValueError("no Hermes skills found in the supplied roots")
    return dict(sorted(roster.items()))


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Inspect the read-only Hermes adapter seam")
    parser.add_argument("prefix")
    args = parser.parse_args(argv)
    install = HermesInstall.inspect(args.prefix)
    print(
        f"Hermes {install.version}: compatible read-only system_message seam at "
        f"{install.system_prompt_module}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = ["HermesAdapter", "HermesInstall", "HermesSession", "discover_skill_roster"]
