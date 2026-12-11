"""Optional integration with the adjacent GUI checkout; no models or user data."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


def test_gui_scheduler_uses_real_occurrence_and_accounting_contracts():
    root = Path(__file__).resolve().parents[1]
    default = root.parent if (root.parent / 'src/main/scheduler.js').is_file() else root.parent / 'Integra GUI'
    gui = Path(os.environ.get('INTEGRA_GUI_ROOT', default))
    if not (gui / 'src/main/scheduler.js').is_file() or not shutil.which('node'):
        pytest.skip('GUI checkout and Node are required for the host integration')
    result = subprocess.run(['node', str(root / 'tests/fixtures/recurring_host.cjs')],
                            cwd=root, env={**os.environ, 'INTEGRA_GUI_ROOT': str(gui),
                                           'INTEGRA_TEST_PYTHON': sys.executable,
                                           'PYTHONPATH': str(root / 'src')},
                            text=True, capture_output=True, timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
