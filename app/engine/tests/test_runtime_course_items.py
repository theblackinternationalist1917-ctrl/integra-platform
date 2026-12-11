"""The small course jobs stay bounded, checked, source-backed and provider neutral."""
import json
import pytest
from integra_runtime import courses
from integra_runtime.demo import DemoProvider
from integra_runtime.providers import Response, StubProvider


def provider(*data):
    p = StubProvider(*[Response(text=json.dumps(d)) for d in data])
    p.max_tokens = 16000
    return p


def lesson():
    return {'kind': 'lesson', 'title': 'Pairs', 'minutes': 4, 'steps': [
        {'type': 'read', 'body': 'Two and two make four.'},
        {'type': 'read', 'body': 'Two pairs have four objects.'},
        {'type': 'check', 'question': {'type': 'numeric', 'prompt': 'Two plus two?', 'answer': 4, 'tolerance': 0}},
        {'type': 'read', 'body': 'Count the pairs together.'}]}


def test_small_lesson_uses_one_item_and_bounded_source_context():
    p = provider({'item': lesson()})
    out = courses.run('courses.lesson', {'compact': True, 'lesson': {'title': 'Pairs', 'aim': 'Add pairs'},
        'unit': {'title': 'Adding'}, 'memory': 'Already taught: counting objects.',
        'sources': [{'name': 'Notes', 'text': 'Two and two make four. ' * 2000}]}, p, lambda _: None)
    assert out['item']['kind'] == 'lesson'
    assert p.max_tokens == 3000
    system, user = [m['content'] for m in p.calls[0]['messages']]
    assert 'ONE short lesson' in system and 'No figures' in system
    assert 'Already taught' in user and len(user) < 5700
    assert '<<<source name="Notes">>>' in user


def test_compact_repairs_bad_steps_without_escalating_to_whole_unit():
    bad = lesson(); bad['steps'][1] = {'type': 'figure', 'figure': {'kind': 'tank'}}
    p = provider({'item': bad}, {'item': lesson()})
    out = courses.run('courses.lesson', {'compact': True, 'lesson': {'title': 'Pairs'}}, p, lambda _: None)
    assert out['item'] == lesson() and len(p.calls) == 2
    assert 'Compact lessons use read, check and quote' in p.calls[1]['messages'][-1]['content']


def test_small_practice_rejects_ai_graded_and_figure_questions():
    bad = {'kind': 'practice', 'title': 'P', 'questions': [{'type': 'short', 'prompt': 'Explain'}] * 4}
    p = provider({'item': bad}, {'item': bad})
    with pytest.raises(ValueError, match='choice or numeric'):
        courses.run('courses.practice', {'unit': {'title': 'Adding'}, 'compact': True}, p, lambda _: None)


def test_review_requires_exact_ids_typed_keys_and_explicit_certainty():
    msg = {'compact': True, 'questions': [{'id': 'q1', 'type': 'choice', 'prompt': 'Which?', 'choices': ['a', 'b']}]}
    good = {'answers': [{'id': 'q1', 'answer': 1, 'sure': False}], 'figures': []}
    for bad in [dict(good, answers=[{'id': 'wrong', 'answer': 1, 'sure': True}]),
                dict(good, answers=[{'id': 'q1', 'answer': 99, 'sure': True}]),
                dict(good, answers=[{'id': 'q1', 'answer': 1}])]:
        p = provider(bad, good)
        out = courses.run('courses.review', msg, p, lambda _: None)
        assert out['answers'][0]['sure'] is False and len(p.calls) == 2
        assert '"answer"' not in p.calls[0]['messages'][1]['content']
        assert p.max_tokens == 1800


def test_synthetic_provider_exercises_small_course_operations():
    p = DemoProvider()
    for op, msg in [('courses.lesson', {'lesson': {'title': 'Pairs'}}), ('courses.practice', {'unit': {'title': 'Adding'}})]:
        out = courses.run(op, {**msg, 'compact': True}, p, lambda _: None)
        assert out['item']['kind'] == ('lesson' if op.endswith('lesson') else 'practice')
    out = courses.run('courses.review', {'compact': True,
        'questions': [{'id': 'q1', 'type': 'numeric', 'prompt': 'Two plus two?'}],
        'sources': [{'name': 'Notes', 'text': 'Two plus two make four.'}]}, p, lambda _: None)
    assert out['answers'] == [{'id': 'q1', 'answer': 4, 'sure': True}]


def test_expanded_scope_and_unit_jobs_retain_exact_requested_depth():
    demo = DemoProvider()
    quiet = lambda _: None
    plan = courses.run('courses.outline', {'request': 'Arithmetic', 'expanded': True, 'units': 12}, demo, quiet)['outline']
    assert len(plan['units']) == 12
    unit = plan['units'][0]
    design = courses.run('courses.unitOutline', {'unit': unit, 'layout': {'lessons': 12, 'readings': 4}}, demo, quiet)
    assert len(design['lessons']) == 12 and len(design['readings']) == 4 and design['readings'][0]['before'] == 0
    drafted = courses.run('courses.reading', {'unit': {**unit, **design}, 'page': design['readings'][0]}, demo, quiet)
    assert len(drafted['item']['sections']) >= 3
    glossary = courses.run('courses.glossary', {'unit': {**unit, **design}}, demo, quiet)
    assert len(glossary['glossary']) >= 3
    practice = courses.run('courses.practice', {'unit': {**unit, **design}, 'expanded': True}, demo, quiet)
    assert len(practice['item']['questions']) >= 12


def test_reference_review_retries_bad_verdict_and_retains_uncertainty():
    p = provider({'verdict': 'revise', 'issues': []}, {'verdict': 'uncertain', 'issues': ['Check the units.']})
    result = courses.run('courses.reviewText', {'kind': 'reading', 'title': 'Rates',
        'content': [{'title': 'Definition', 'body': 'A speed is distance per unit time.'}],
        'sources': [{'name': 'Reference', 'text': 'Read the rate in meters per second.'}]}, p, lambda _: None)
    assert result == {'verdict': 'uncertain', 'issues': ['Check the units.']}
    assert len(p.calls) == 2
    assert 'meters per second' in p.calls[0]['messages'][1]['content']


def test_compact_readings_are_composed_into_offline_steps():
    q = {'type': 'numeric', 'prompt': 'Two plus two?', 'answer': 4, 'tolerance': 0, 'unit': '', 'explanation': 'Four.'}
    p = provider({'item': {'kind': 'lesson', 'title': 'Pairs', 'minutes': 4,
                          'readings': ['Explain pairs.', 'Work an example.', 'Recap pairs.'], 'checks': [q]}})
    out = courses.run('courses.lesson', {'lesson': {'title': 'Pairs'}, 'compact': True}, p, lambda _: None)
    assert [s['type'] for s in out['item']['steps']] == ['read', 'read', 'check', 'read']
    assert 'readings' not in out['item']


def test_optional_visuals_use_a_bounded_library_catalogue_and_can_choose_none():
    p = provider({'visual': None})
    out = courses.run('courses.visual', {'compact': True, 'lesson': 'Pairs', 'catalog': 'Mermaid and KaTeX, available offline.'}, p, lambda _: None)
    assert out['visual'] is None and p.max_tokens == 2200
    assert 'Mermaid and KaTeX' in p.calls[0]['messages'][0]['content']


def test_visual_plan_can_mix_subjects_and_selected_jobs_narrow_the_guided_schema():
    from integra_runtime import course_visuals
    rows = [{'kind': 'molecule', 'purpose': 'Inspect the bonds.'}, {'kind': 'function', 'purpose': 'Inspect a rate curve.'}, {'kind': 'music', 'purpose': 'Compare an acoustic rhythm.'}]
    p = provider({'visuals': rows})
    out = courses.run('courses.visualPlan', {'compact': True, 'lesson': 'Chemistry, rates and acoustics', 'catalog': 'molecule, function, music'}, p, lambda _: None)
    assert out['visuals'] == rows and p.max_tokens == 800
    assert 'mix subjects' in p.calls[0]['messages'][0]['content']
    selected = course_visuals.schema('molecule')['properties']['visual']['anyOf']
    assert len(selected) == 2 and selected[0]['properties']['kind']['enum'] == ['molecule']
    p = provider({'visual': {'kind': 'diagram'}}, {'visual': None})
    assert courses.run('courses.visual', {'compact': True, 'kind': 'molecule'}, p, lambda _: None)['visual'] is None


def test_visual_planning_demo_and_review_include_actual_subject_data():
    assert courses.run('courses.visualPlan', {'compact': True}, DemoProvider(), lambda _: None) == {'visuals': []}
    p = provider({'answers': [], 'figures': [{'id': 'f1', 'fits': True, 'why': 'Correct structure'}]})
    courses.run('courses.review', {'compact': True, 'figures': [{'id': 'f1', 'kind': 'molecule', 'shows': '{"smiles":"CCO"}'}]}, p, lambda _: None)
    assert 'CCO' in p.calls[0]['messages'][1]['content']


def test_original_animation_is_opt_in_and_has_its_own_bounded_job_schema():
    from integra_runtime import course_visuals
    p = provider({'visual': None})
    with pytest.raises(ValueError, match='Enable original'):
        courses.run('courses.visual', {'kind': 'animation', 'compact': True}, p, lambda _: None)
    assert not p.calls
    out = courses.run('courses.visual', {'kind': 'animation', 'compact': True, 'animations': True}, p, lambda _: None)
    assert out['visual'] is None and p.max_tokens == 6000
    variants = course_visuals.schema('animation', True)['properties']['visual']['anyOf']
    assert variants[0]['properties']['elements']['maxItems'] == 64
    assert variants[0]['properties']['tracks']['maxItems'] == 48
    p = provider({'visuals': [{'kind': 'animation', 'purpose': 'Show real motion.'}]}, {'visuals': []})
    assert courses.run('courses.visualPlan', {'compact': True}, p, lambda _: None)['visuals'] == []


def test_downloaded_model_payload_uses_guided_course_json_without_changing_regular_requests():
    from integra_runtime.providers import LocalProvider
    from integra_runtime import course_schemas
    p = LocalProvider(model='small', api_key='', base_url='http://127.0.0.1:1234/v1')
    normal = p.payload([{'role': 'user', 'content': 'hello'}])
    assert 'response_format' not in normal
    course_schemas.install(p, course_schemas.item())
    guided = p.payload([{'role': 'user', 'content': 'write one lesson'}])
    assert guided['response_format']['type'] == 'json_schema'
    assert guided['chat_template_kwargs'] == {'enable_thinking': False}
    assert guided['temperature'] == 0


def test_choice_text_is_mapped_to_a_key_in_code_for_writing_and_review():
    p = provider({'item': {'kind': 'practice', 'title': 'Pairs', 'questions': [
        {'type': 'choice', 'prompt': 'Two plus two?', 'choices': ['3', '4', '5'], 'answer_text': '4', 'explanation': 'Four.'}
    ] * 4}})
    out = courses.run('courses.practice', {'unit': {'title': 'Pairs'}, 'compact': True}, p, lambda _: None)
    assert all(q['answer'] == 1 and 'answer_text' not in q for q in out['item']['questions'])
    p = provider({'answers': [{'id': 'q1', 'answer': '4', 'sure': True}], 'figures': []})
    out = courses.run('courses.review', {'compact': True, 'choice_text': True,
        'questions': [{'id': 'q1', 'type': 'choice', 'prompt': 'Two plus two?', 'choices': ['3', '4', '5']}]}, p, lambda _: None)
    assert out['answers'][0]['answer'] == 1
