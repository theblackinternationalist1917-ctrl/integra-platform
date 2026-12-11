import threading
from integra_runtime import workorders as work, research_check
from test_workorders import Host, Provider, session, definition


def setup(tmp_path):
    host = Host(tmp_path)
    def draft(context, result):
        result['artifact']['content'] = 'The launch will happen in November.'
        return result
    s = session(host, Provider(draft))
    work.create(s, {'workflow_id': 'research', 'definition': definition(1)})
    work.Runner(s, 'research', threading.Event(), lambda *a, **k: None).run()
    return host, s


def test_saved_draft_check_uses_record_sources_and_exposes_no_proof_claim(tmp_path):
    host, s = setup(tmp_path)
    result = research_check.check(s, {'workflow_id': 'research', 'order_id': 'order0'}, judge=lambda *a: 0.99)
    assert result['checked'] == 1 and result['status'] == 'no_unsupported_found'
    assert result['semantic_support_verified'] is False
    assert 'draft passages' in result['note'] and 'not a claim' in result['note']
    assert result['provenance'][0]['revision'] == work.state.digest(host.notes['a.md'])
    s.close()


def test_changed_sources_and_unavailable_judge_never_read_as_a_pass(tmp_path, monkeypatch):
    host, s = setup(tmp_path)
    monkeypatch.setattr(research_check.grounding, 'default_judge', lambda: None)
    report = research_check.check(s, {'workflow_id': 'research', 'order_id': 'order0'})
    assert report['status'] == 'unchecked' and report['checked'] == 0
    host.notes['a.md'] += ' Revised.'
    report = research_check.check(s, {'workflow_id': 'research', 'order_id': 'order0'}, judge=lambda *a: 0.99)
    assert report['status'] == 'unchecked' and report['stale'] == ['a.md']
    s.close()


def test_source_change_during_check_discards_favourable_reading(tmp_path):
    host, s = setup(tmp_path)
    def judge(*args):
        host.notes['a.md'] += ' Changed.'
        return 0.99
    report = research_check.check(s, {'workflow_id': 'research', 'order_id': 'order0'}, judge=judge)
    assert report['status'] == 'unchecked' and 'during' in report['note']
    s.close()
