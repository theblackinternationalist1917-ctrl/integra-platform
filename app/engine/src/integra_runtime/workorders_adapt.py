"""Bounded coordinator changes: insert a scoped prerequisite without replacing original work."""
import copy

from .workorders_state import MAX_ORDERS


def schedule(record, parent, result):
    count = record.get('adaptations', 0)
    parent['result'] = copy.deepcopy(result)
    decision = {'order_id': parent['id'], 'action': result['decision'], 'reason': result['reason'],
                'uncertainties': result['uncertainties']}
    if count >= record.get('max_adaptations', 3) or len(record['orders']) >= MAX_ORDERS:
        parent['state'] = 'needs_input'
        record.update(state='needs_input', error='Follow-up assignment limit reached; inspect and steer the remaining work')
        decision['outcome'] = 'limit_reached'
    else:
        child = copy.deepcopy(result['followup'])
        names = {order['id'] for order in record['orders']}
        suffix = len(names) + 1
        while f'followup_{suffix}' in names: suffix += 1
        child.update(id=f'followup_{suffix}', depends_on=list(parent['depends_on']))
        parent['result']['followup'] = copy.deepcopy(child)
        record['orders'].insert(record['orders'].index(parent), child)
        parent['depends_on'] = parent['depends_on'] + [child['id']]
        parent.update(state='queued', version=parent['version'] + 1)
        record['adaptations'] = count + 1
        decision.update(outcome='scheduled', followup_id=child['id'])
    record['decisions'] = (record['decisions'] + [decision])[-100:]
