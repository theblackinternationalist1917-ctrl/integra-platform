"""Skills the person saves are listed by name and description and read only on request."""
from types import SimpleNamespace

import pytest

from integra_runtime import user_skills


def session(rows, capable=True):
    return SimpleNamespace(capabilities=('skills.read',) if capable else (),
                           host_call=lambda name, args: {'skills': rows})


def skill(name='summarize', scope='vault', body='Lead with the conclusion.'):
    return {'name': name, 'description': 'Summaries of long notes', 'body': body, 'scope': scope}


def test_a_vault_skill_overrides_an_app_skill_and_only_names_reach_the_prompt():
    rows = user_skills.read(session([skill(scope='app', body='App version'), skill(body='Vault version')]))
    assert [(r['name'], r['body']) for r in rows] == [('summarize', 'Vault version')]
    hint = user_skills.hint(rows)
    assert 'summarize' in hint and 'Summaries of long notes' in hint and 'Vault version' not in hint
    assert user_skills.use(rows, 'summarize') == {'skill': 'summarize', 'instructions': 'Vault version'}
    assert 'error' in user_skills.use(rows, 'missing')


def test_no_capability_means_no_skills_and_malformed_rows_are_refused():
    assert user_skills.read(session([skill()], capable=False)) == [] and user_skills.hint([]) == ''
    for bad in (skill(name='Bad Name'), skill(body=' '), skill(scope='team'), {**skill(), 'description': ''}):
        with pytest.raises(ValueError):
            user_skills.read(session([bad]))
