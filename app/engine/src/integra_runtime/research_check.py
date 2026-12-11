"""Bounded local reading of a saved draft against its actual, still-current source revisions."""
import re
from . import grounding
from .workorders import Journal


def check(session, message, judge=None):
    journal = Journal(session, message.get('workflow_id'))
    record = journal.read()
    if not record: raise ValueError('Workflow not found')
    order = next((o for o in record['orders'] if o['id'] == message.get('order_id')), None)
    if not order or not (order.get('result') or {}).get('artifact'):
        raise ValueError('This assignment has no saved draft to check')
    sources = journal.sources(order['inputs'])
    stale = [p for p in sources if sources[p]['revision'] != record['sources'][p]['revision']]
    if stale:
        return {'status': 'unchecked', 'checked': 0, 'unsupported': [], 'stale': stale,
                'note': 'Source notes changed since this draft: ' + ', '.join(stale) + '. Create a revised workflow before checking it. This is not a pass.'}
    web_sources = {}
    for row in order['result'].get('evidence', []):
        if row['path'] in order['inputs']: continue
        snapshot = record.get('web_source_versions', {}).get(row['path'], {}).get(row['revision'])
        if not snapshot: snapshot = record.get('web_sources', {}).get(row['path'])
        if not snapshot or snapshot['revision'] != row['revision']:
            return {'status': 'unchecked', 'checked': 0, 'unsupported': [], 'stale': [row['path']],
                    'note': 'A cited web snapshot changed or is missing. This is not a pass.'}
        web_sources[row['path'] + '#' + row['revision']] = snapshot
    sources.update(web_sources)
    # Headings alone make no claim. Each substantive paragraph retains its exact draft text.
    content = order['result']['artifact']['content']
    paragraphs = [p.strip() for p in re.split(r'\n\s*\n', content) if p.strip() and not re.fullmatch(r'#{1,6}[^\n]*', p.strip())]
    plan = {'branches': [{'goals': [{'id': f'p{i + 1}', 'title': p[:100], 'detail': p} for i, p in enumerate(paragraphs)]}]}
    report = grounding.check(plan, [{'name': p, 'path': p, 'revision': s['revision'], 'text': s['content']} for p, s in sources.items()], judge=judge)
    report['note'] = report['note'].replace('goals', 'draft passages').replace('goal(s)', 'draft passage(s)').replace('goal claim', 'draft claim').replace('goal', 'draft passage').replace('plan', 'draft')
    if record.get('web_sources'):
        report['note'] += ' Web evidence is checked against saved page snapshots; current page freshness is not verified.'
    if any(s.get('truncated') for s in sources.values()):
        report['note'] += ' The workflow retained only the first 8,000 characters of at least one source.'
    report.update(workflow_id=record['id'], order_id=order['id'], record_revision=record['revision'],
                  artifact_name=order['result']['artifact']['name'], semantic_support_verified=False)
    # Changes during the check cannot leave a favourable report tied to an earlier source.
    after = journal.sources(order['inputs'])
    latest = journal.read()
    if any(after[p]['revision'] != sources[p]['revision'] for p in after) or latest['revision'] != record['revision']:
        report.update(status='unchecked', note='The draft or its sources changed during this check. Run it again. This is not a pass.')
    return report
