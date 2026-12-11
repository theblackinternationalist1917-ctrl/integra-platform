"""Read `.env` into the environment, without a dependency.

Keys are read from the environment and nowhere else. This loader exists so a key can sit
in a gitignored file next to the project instead of being passed around — it never
overrides a variable that is already set, so an explicit `export` always wins.
"""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent


def load_dotenv(path: str | Path | None = None) -> list[str]:
    """Load `KEY=value` lines from `.env`. Returns the names it set (never the values)."""
    # GUI credentials are a closed handoff. No ambient file may restore excluded keys,
    # endpoints, proxy settings or debug logging, including a later SDK initialization.
    if 'INTEGRA_CREDENTIAL_BINDINGS' in os.environ:
        return []
    env_path = Path(path) if path else ROOT / ".env"
    if not env_path.exists():
        return []

    loaded: list[str] = []
    for line in env_path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip("'\"")
        if key and value and key not in os.environ:
            os.environ[key] = value
            loaded.append(key)
    return loaded
