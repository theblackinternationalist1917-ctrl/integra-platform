"""Suite-wide safety: no test may read or write the user's login keychain.

Tests that start a real engine (runtime.py, the server) look up saved keys when a session opens.
Without this, that lookup reaches the login keychain, and macOS asks the user for their password
on Python's behalf. Every test, and every process a test starts (they inherit the environment),
uses a throwaway keychain instead; tests that need their own still set INTEGRA_KEYCHAIN themselves.
"""
import os
import sys
import shutil
import subprocess
import tempfile

import pytest


@pytest.fixture(scope='session', autouse=True)
def throwaway_keychain():
    if sys.platform != 'darwin' or os.environ.get('INTEGRA_KEYCHAIN'):
        yield os.environ.get('INTEGRA_KEYCHAIN')
        return
    folder = tempfile.mkdtemp(prefix='integra-test-keychain-')
    path = os.path.join(folder, 'tests.keychain-db')
    subprocess.run(['security', 'create-keychain', '-p', 'tests', path], check=True, capture_output=True)
    subprocess.run(['security', 'unlock-keychain', '-p', 'tests', path], check=True, capture_output=True)
    os.environ['INTEGRA_KEYCHAIN'] = path
    try:
        yield path
    finally:
        os.environ.pop('INTEGRA_KEYCHAIN', None)
        subprocess.run(['security', 'delete-keychain', path], capture_output=True)
        shutil.rmtree(folder, ignore_errors=True)

