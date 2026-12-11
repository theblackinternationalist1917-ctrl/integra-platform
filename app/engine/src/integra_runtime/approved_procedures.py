"""Owner-decided procedures available to the assistant, read afresh after adoption/rollback."""
import json
from . import procedures_protocol


def trusted(record):
    decision = record.get('decision') or {}
    return ((record.get('provenance') or {}).get('trust') == 'trusted'
            and all(isinstance(decision.get(k), str) and decision[k].strip() for k in ('by', 'why')))


def listing():
    store = procedures_protocol.load()
    records = [store.adopted(row['procedure']) for row in store.index()['procedures']]
    rows = [{'procedure': r['procedure'], 'candidate': r['candidate'], 'version': r['version'],
             'applicability': r.get('applicability', {})}
            for r in records if r and trusted(r)]
    return {'procedures': rows[:50], 'count': len(rows), 'truncated': len(rows) > 50}


def use(name):
    record = procedures_protocol.load().adopted(name)
    if not record or not trusted(record):
        return {'error': 'No owner-decided trusted version is currently adopted for this procedure'}
    body = record['body']
    text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)
    if len(text) > 16000:
        return {'error': 'This procedure exceeds the 16000-character instruction limit'}
    return {'procedure': name, 'candidate': record['candidate'], 'digest': record['digest'],
            'instructions': text, 'applicability': record.get('applicability', {}),
            'decision': record['decision']}
