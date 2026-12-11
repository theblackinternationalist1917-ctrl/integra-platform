"""The suite runs against a throwaway keychain (conftest.py), never the user's login keychain."""
import os


def test_the_suite_never_uses_the_login_keychain(throwaway_keychain):
    if os.uname().sysname == 'Darwin':
        assert os.environ['INTEGRA_KEYCHAIN'] == throwaway_keychain
        assert os.path.basename(throwaway_keychain) == 'tests.keychain-db'
