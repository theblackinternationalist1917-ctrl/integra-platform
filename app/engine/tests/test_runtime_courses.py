"""Courses: outlines, units and key reviews from a large model, as JSON the GUI's checks can take."""
import json

import pytest

from integra_runtime import courses
from integra_runtime.demo import DemoProvider
from integra_runtime.providers import Response, StubProvider


def run(op, msg, *replies):
    provider = StubProvider(*[Response(text=r) for r in replies])
    said = []
    return courses.run(op, msg, provider, said.append), provider, said


OUTLINE = {'title': 'Value', 'summary': 'On value.', 'subject': 'Economics', 'level': 'Intro', 'units': [
    {'title': 'Commodities', 'summary': 'Two factors.', 'lessons': [{'title': 'Use and exchange', 'aim': 'Tell them apart.'}],
     'practice': 'Practice', 'sources': ['Capital.md', 'Elsewhere.md']},
    {'title': 'Money', 'lessons': [{'title': 'Measure of value'}, {'title': ''}]}]}


def test_an_outline_keeps_known_sources_and_names_a_practice_set():
    out, provider, said = run('courses.outline', {'request': 'Capital chapter 1', 'units': 2, 'level': 'advanced',
                                                  'sources': [{'name': 'Capital.md', 'text': 'The wealth of societies…'}]}, json.dumps(OUTLINE))
    units = out['outline']['units']
    assert units[0]['sources'] == ['Capital.md']
    assert units[1]['practice'] == 'Practice: Money' and len(units[1]['lessons']) == 1
    system = provider.calls[0]['messages'][0]['content']
    assert system.startswith(courses.MARK) and 'advanced undergraduate' in system
    assert 'The wealth of societies' in provider.calls[0]['messages'][1]['content']
    assert said[0].startswith('Planning the course')


def test_a_unit_must_end_in_practice_and_a_repair_sends_the_faults_back():
    bad = json.dumps({'title': 'U', 'items': [{'kind': 'lesson', 'title': 'L', 'steps': []}]})
    good = json.dumps({'title': 'U', 'items': [{'kind': 'practice', 'title': 'P', 'questions': []}]})
    out, provider, _ = run('courses.unit', {'unit': {'title': 'U'}}, bad, good)
    assert out['unit']['items'][0]['kind'] == 'practice' and json.loads(out['reply'])['title'] == 'U'
    assert 'practice set' in provider.calls[1]['messages'][-1]['content']
    fixed, provider, said = run('courses.unit', {'unit': {'title': 'U'}, 'repair': {'reply': bad, 'faults': ['items[0].steps must list 1 to 30 items']}}, good)
    last = provider.calls[0]['messages']
    assert last[-2] == {'role': 'assistant', 'content': bad} and 'items[0].steps must list' in last[-1]['content']
    assert said == ['Fixing U…']


def test_a_review_answers_every_question_without_its_key_and_judges_every_figure():
    reply = {'answers': [{'id': 'q1', 'answer': 1, 'sure': True}],
             'figures': [{'id': 'f1', 'fits': False, 'why': 'a debate has no weights'}, {'id': 'f2', 'fits': 'maybe'}]}
    out, provider, _ = run('courses.review', {'questions': [{'id': 'q1', 'type': 'choice', 'prompt': 'Which?', 'choices': ['a', 'b'], 'answer': 1}],
                                              'figures': [{'id': 'f1', 'kind': 'balance', 'use': 'equation', 'shows': 'Left · Right', 'lesson': 'Two sides of the debate'},
                                                          {'id': 'f2', 'kind': 'tank', 'use': 'stock and flow', 'shows': 'Savings', 'lesson': 'Saving'}]}, json.dumps(reply))
    assert out['answers'] == [{'id': 'q1', 'answer': 1, 'sure': True}]
    assert out['figures'] == [{'id': 'f1', 'fits': False, 'why': 'a debate has no weights'}, {'id': 'f2', 'fits': True, 'why': ''}]
    sent = provider.calls[0]['messages']
    assert '"answer"' not in sent[1]['content'], 'the key is never shown to the reviewer'
    assert 'metaphor or' in sent[0]['content'] and 'Two sides of the debate' in sent[1]['content']
    with pytest.raises(ValueError):
        run('courses.review', {'questions': [{'id': 'q1', 'type': 'choice', 'prompt': 'x'}]}, '{"answers": []}', '{"answers": []}')


def test_a_unit_is_written_from_the_hosts_catalogue_and_told_not_to_borrow_figures():
    good = json.dumps({'title': 'U', 'items': [{'kind': 'practice', 'title': 'P', 'questions': []}]})
    _, provider, _ = run('courses.unit', {'unit': {'title': 'U'}, 'catalog': '- "cycle": a circular track. Never for: a one-way sequence.'}, good)
    system = provider.calls[0]['messages'][0]['content']
    assert '"cycle": a circular track' in system and 'MUST MODEL ITS IDEA' in system
    assert 'balance of its two sides' not in system


def test_review_receives_problem_visual_evidence_and_visibility_without_answer_keys():
    reply = {'answers': [{'id': 'q1', 'answer': 4, 'sure': True}], 'figures': [{'id': 'f1', 'fits': False, 'why': 'Caption reveals result'}]}
    _, provider, _ = run('courses.review', {
        'questions': [{'id': 'q1', 'type': 'numeric', 'prompt': 'Calculate the total.', 'answer': 4,
                       'explanation': 'PRIVATE SOLUTION', 'figure': 'Visible diagram data', 'assessment': '{"hiddenReadouts":["total"]}'}],
        'figures': [{'id': 'f1', 'kind': 'balance', 'shows': 'Visible diagram data', 'assessment': '{"type":"numeric","hiddenReadouts":["total"]}'}]
    }, json.dumps(reply))
    sent = provider.calls[0]['messages'][1]['content']
    assert 'Visible diagram data' in sent and 'hiddenReadouts' in sent
    assert '"answer"' not in sent and 'PRIVATE SOLUTION' not in sent


def test_the_synthetic_provider_writes_a_whole_course():
    p = DemoProvider()
    plan = courses.run('courses.outline', {'request': 'sums'}, p, lambda t: None)['outline']
    unit = courses.run('courses.unit', {'unit': plan['units'][0], 'course': plan}, p, lambda t: None)['unit']
    assert unit['title'] == 'Adding up' and unit['items'][-1]['kind'] == 'practice'
