"""A partial grouped review survives the task journal and restores acceptance counters."""
from integra_runtime.tasks import TaskStore
from integra_runtime.change_sets import restore_groups


def test_partial_group_recovery_does_not_repeat_an_accepted_member(tmp_path):
    store = TaskStore(tmp_path / 'tasks')
    store.journal('t', {'type': 'begin', 'assignment': 'a', 'objective': 'Change two notes'})
    info = {'id': 'g', 'objective': 'One change', 'size': 2}
    for ident, path in [('p1', 'A.md'), ('p2', 'B.md')]:
        store.journal('t', {'type': 'proposal', 'proposal_id': ident,
                            'proposal': {'path': path, 'change_set': info}})
    store.journal('t', {'type': 'decision', 'proposal_id': 'p1', 'status': 'accepted'})
    record = TaskStore(tmp_path / 'tasks').read('t')
    groups = restore_groups(record, record['proposals'])
    assert groups['g']['accepted'] == 1
    assert groups['g']['members'] == ['p2']
    store.journal('t', {'type': 'decision', 'proposal_id': 'p2', 'status': 'refused'})
    record = TaskStore(tmp_path / 'tasks').read('t')
    groups = restore_groups(record, record['proposals'])
    assert groups['g']['accepted'] == 1
    assert groups['g']['refused'] == 1
    assert groups['g']['members'] == []


def test_instruction_snapshot_releases_the_session_lock_before_acknowledging():
    import io
    import threading
    from types import SimpleNamespace
    from integra_runtime.server import Server
    from integra_runtime.config import RuntimeConfig
    server = Server(io.StringIO(), io.StringIO(), RuntimeConfig())
    session = SimpleNamespace(closed=False, lock=threading.Lock(),
                              continuity=SimpleNamespace(load=lambda: None,
                                                         data={'rules': [], 'edits': []}))
    server.sessions['s'] = session
    answered = threading.Event()
    held = []
    def reply(ident, result):
        held.append(session.lock.locked())
        answered.set()
    server.reply = reply
    server.dispatch({'v': 2, 'id': 'inspect', 'op': 'conversation.inspect', 'session_id': 's'})
    assert answered.wait(2), 'instruction snapshot did not answer'
    assert held == [False], 'the reply allowed the next control request to race a held lock'
