"""Skills the person writes: a name, when to use it, and instructions — kept by the host, out of the vault.

Like Claude Code's skills: the model sees each skill's name and description on every turn and reads
the instructions (`read_skill`) only when a request calls for one. The host stores them privately per
vault or for all vaults (`skills.read`), so they never appear among notes. A skill grants no tools,
permissions or spending; the current request and session permissions still decide.
"""
import json
import re

NAME = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')


def read(session):
    """The visible skills, validated, or [] when the host keeps none."""
    if 'skills.read' not in session.capabilities:
        return []
    value = session.host_call('skills.read', {})
    rows = value.get('skills') if isinstance(value, dict) else None
    if not isinstance(rows, list) or len(rows) > 200:
        raise ValueError('Invalid saved skills')
    shaped = []
    for row in rows:
        if (not isinstance(row, dict) or not isinstance(row.get('name'), str) or not NAME.fullmatch(row['name'])
                or not isinstance(row.get('description'), str) or not 0 < len(row['description'].strip()) <= 500
                or not isinstance(row.get('body'), str) or not row['body'].strip() or len(row['body']) > 16000
                or row.get('scope') not in ('app', 'vault')):
            raise ValueError('Invalid saved skill')
        shaped.append({k: row[k] for k in ('name', 'description', 'body', 'scope')})
    # A vault skill overrides an app-wide one of the same name: the more specific wins.
    by_name = {}
    for row in sorted(shaped, key=lambda r: r['scope'] == 'vault'):
        by_name[row['name']] = row
    return list(by_name.values())


def hint(skills):
    if not skills:
        return ''
    index = [{'name': s['name'], 'use_when': s['description']} for s in skills]
    return ('\nThe person has saved skills. When a request matches one, call read_skill with its name and follow '
            'it; a message beginning "/name" asks for that skill. Skills grant no extra tools or permissions, '
            'and the current request overrides them. Skills: ' + json.dumps(index, ensure_ascii=False))


def use(skills, name):
    for row in skills:
        if row['name'] == name:
            return {'skill': name, 'instructions': row['body']}
    return {'error': 'No saved skill has that name'}
