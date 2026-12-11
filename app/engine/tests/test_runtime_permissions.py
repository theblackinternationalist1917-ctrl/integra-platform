"""The GUI's unified assistant can choose tools without granting broad write access."""
import io
import pytest
from integra_runtime.config import RuntimeConfig
from integra_runtime.server import Server


@pytest.mark.parametrize('general',[False,True])
def test_session_open_general_capabilities_keep_reviewed_writes(general):
    server=Server(io.StringIO(),io.StringIO(),RuntimeConfig(),demo=True)
    server.dispatch({'v':2,'id':'s','op':'session.open','vault':'/scratch','general':general,
                     'capabilities':['vault.search','vault.read','vault.apply']})
    session=next(iter(server.sessions.values()))
    try:
        assert session.general is general
        assert session.permissions=='sandbox'
        tools={item['function']['name'] for item in session.tools()}
        assert ('shell' in tools) is general
        assert 'read_note' in tools and 'fetch_url' in tools
        if general:assert session.verification_off
    finally:session.close()


def test_session_open_rejects_non_boolean_general_before_creation():
    server=Server(io.StringIO(),io.StringIO(),RuntimeConfig(),demo=True)
    with pytest.raises(ValueError,match='boolean'):
        server.dispatch({'v':2,'id':'s','op':'session.open','general':'full-access'})
    assert not server.sessions
