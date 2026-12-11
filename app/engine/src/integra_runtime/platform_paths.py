"""Writable runtime data, distinct from models bundled beside the executable."""
import os
import sys
from pathlib import Path


def data_root() -> Path:
    if sys.platform == 'win32':
        # Per-machine caches belong in Local, not Roaming: indexes and models are large and rebuildable.
        named = os.environ.get('LOCALAPPDATA', '')
        base = Path(named) if named and Path(named).is_absolute() else Path.home() / 'AppData/Local'
        return base / 'Integra'
    if sys.platform == 'linux':
        named = os.environ.get('XDG_DATA_HOME', '')
        base = Path(named) if named and Path(named).is_absolute() else Path.home() / '.local/share'
        return base / 'integra'
    return Path.home() / 'Library/Application Support/Integra'
