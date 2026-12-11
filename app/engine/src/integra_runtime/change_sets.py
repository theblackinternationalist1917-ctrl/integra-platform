"""Durable group review metadata, mirrored by the GUI's journalChangeSets.js."""


def record_proposal(record, ident, proposal):
    groups = record.setdefault('change_sets', {})
    info = proposal.get('change_set') or {}
    for group in groups.values():
        old = group['members'].get(proposal['path'])
        if old and old['status'] == 'pending' and old['proposal_id'] != ident:
            old['status'] = 'superseded'
    if not info.get('id'):
        return
    group = groups.setdefault(info['id'], {
        'id': info['id'], 'objective': info['objective'], 'size': info['size'], 'members': {}})
    group['members'][proposal['path']] = {
        'path': proposal['path'], 'proposal_id': ident, 'status': 'pending'}


def record_decision(record, ident, status):
    for group in record.get('change_sets', {}).values():
        for member in group['members'].values():
            if member['proposal_id'] == ident:
                member['status'] = status


def restore_groups(record, proposals):
    """Rebuild engine counters from journaled decisions, never from current note contents."""
    restored = {}
    for saved in record.get('change_sets', {}).values():
        members = list(saved['members'].values())
        restored[saved['id']] = {
            'id': saved['id'], 'objective': saved['objective'], 'size': saved['size'],
            'members': [m['proposal_id'] for m in members if m['status'] == 'pending'
                        and m['proposal_id'] in proposals],
            'accepted': sum(m['status'] == 'accepted' for m in members),
            'rejected': sum(m['status'] == 'rejected' for m in members),
            'refused': sum(m['status'] in ('refused', 'superseded') for m in members),
        }
    return restored
