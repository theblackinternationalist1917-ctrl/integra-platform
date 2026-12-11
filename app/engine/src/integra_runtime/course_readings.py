"""Small authoring jobs for an expanded course. Reading pages and glossaries are portable prose."""
from __future__ import annotations

import json

from . import course_schemas as schema, goals

SCOPE = 'Plan the scope of a course'
UNIT = 'Plan the lessons and readings for one unit'
READING = 'Write one standalone textbook reading page'
GLOSSARY = 'Write the glossary for one unit'
REVIEW = 'Review one draft reading page or glossary'


def text(value, maximum, label):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f'{label} needs 1–{maximum} characters')
    return value.strip()


def rows(value, low, high, convert, label):
    if not isinstance(value, list) or not low <= len(value) <= high or any(not isinstance(x, dict) for x in value):
        bound = str(low) if low == high else f'{low}–{high}'
        raise ValueError(f'{label} must contain {bound} entries')
    return [convert(row) for row in value]


def run(op, msg, provider, progress):
    from .courses import LEVELS, MARK

    strings = schema.STRING
    references = goals.source_list(msg.get('sources'))
    names = {s['name'].casefold(): s['name'] for s in references}
    unit = msg.get('unit') or {}
    level = LEVELS.get(msg.get('level'), LEVELS['intro'])
    repair = msg.get('repair')
    if hasattr(provider, 'max_tokens'):
        provider.max_tokens = {'courses.outline': 4200, 'courses.unitOutline': 3200, 'courses.reading': 4400,
                               'courses.glossary': 2800, 'courses.reviewText': 1500}[op]
    if op == 'courses.outline':
        count = goals.bounded_int(msg.get('units', 4), 2, 20)
        context = {'request': text(msg.get('request'), 8000, 'Request'), 'level': level, 'count': count}
        unit_shape = schema.obj({'title': strings, 'summary': strings, 'sources': schema.arr(strings, 0, 12)})
        shape = schema.obj({'title': strings, 'summary': strings, 'subject': strings, 'level': strings, 'units': schema.arr(unit_shape, count, count)})
        instructions = f'''{SCOPE}. Return only a JSON object with title, summary, subject, level and exactly {count}
units. Each unit has title, summary and sources (names copied from the supplied material, or an empty list).
Use one short sentence per unit summary. Put prerequisites before applications. Plan the topics only.
Another job will plan the individual readings, lessons and practice.'''

        def unit_scope(row):
            used = row.get('sources')
            if not isinstance(used, list) or len(used) > 12 or any(not isinstance(s, str) or s.casefold() not in names for s in used):
                raise ValueError('Unit sources must be named in the supplied material')
            return {'title': text(row.get('title'), 120, 'Unit title'), 'summary': text(row.get('summary'), 400, 'Unit summary'),
                    'sources': list(dict.fromkeys(names[s.casefold()] for s in used))}

        def check(data):
            return {'outline': {'title': text(data.get('title'), 120, 'Course title'), 'summary': text(data.get('summary'), 600, 'Summary'),
                                'subject': text(data.get('subject'), 80, 'Subject'), 'level': text(data.get('level'), 80, 'Level'),
                                'units': rows(data.get('units'), count, count, unit_scope, 'Units')}}
    elif op == 'courses.unitOutline':
        layout = msg.get('layout') or {}
        lessons = goals.bounded_int(layout.get('lessons', 5), 1, 12)
        readings = goals.bounded_int(layout.get('readings', 1), 0, 4)
        context = {'course': goals.clean(msg.get('course'), 120), 'level': level, 'unit': unit,
                   'unitIndex': msg.get('index'), 'unitTitles': (msg.get('unitTitles') or [])[:20],
                   'request': goals.clean(msg.get('request'), 8000, lines=True), 'lessons': lessons, 'readings': readings}
        plan = {'title': strings, 'aim': strings}
        page = schema.obj({**plan, 'before': {'type': 'integer', 'minimum': 0, 'maximum': lessons - 1}})
        shape = schema.obj({'lessons': schema.arr(schema.obj(plan), lessons, lessons),
                            'readings': schema.arr(page, readings, readings), 'practice': strings})
        instructions = f'''{UNIT}. Return only JSON with lessons, readings and practice.
Write exactly {lessons} lessons and exactly {readings} reading pages. Each lesson and reading has a title and a one-sentence aim.
Readings also have before, the zero-based index of the lesson they prepare (0 means before the first lesson).
A reading establishes concepts, assumptions and reasoning ahead of their use. If the unit has readings, put its first
foundational page before lesson 0. A lesson applies a bounded skill and
includes a check. Build up in difficulty deliberately. Do not duplicate aims to fill places.
Use the unit's scope and preceding units as prerequisites. Give practice a title.'''

        def lesson_plan(row):
            return {'title': text(row.get('title'), 120, 'Title'), 'aim': text(row.get('aim'), 300, 'Aim')}

        def reading_plan(row):
            before = row.get('before')
            if type(before) is not int or not 0 <= before < lessons:
                raise ValueError('Each reading goes before one of the lessons')
            return {**lesson_plan(row), 'before': before}

        def check(data):
            lesson_plan_rows = rows(data.get('lessons'), lessons, lessons, lesson_plan, 'Lessons')
            page_plan_rows = rows(data.get('readings'), readings, readings, reading_plan, 'Reading pages')
            if page_plan_rows and not any(row['before'] == 0 for row in page_plan_rows):
                raise ValueError('Put a foundational reading page before lesson 0')
            if len({row['title'].casefold() for row in lesson_plan_rows}) != lessons:
                raise ValueError('Every lesson needs its own title and scope')
            return {'lessons': lesson_plan_rows, 'readings': page_plan_rows, 'practice': text(data.get('practice'), 120, 'Practice title')}
    elif op == 'courses.reviewText':
        kind = msg.get('kind')
        content = msg.get('content')
        if kind not in ('reading', 'glossary') or not isinstance(content, list) or not 1 <= len(content) <= 24:
            raise ValueError('Provide a reading page or glossary to review')
        context = {'kind': kind, 'level': level, 'title': goals.clean(msg.get('title'), 160),
                   'aim': goals.clean(msg.get('aim'), 400), 'content': content}
        shape = schema.obj({'verdict': {'type': 'string', 'enum': ['pass', 'revise', 'uncertain']}, 'issues': schema.arr(strings, 0, 6)})
        instructions = f'''{REVIEW} for use by a student. Evaluate it independently against the stated aim and source
passages when supplied. Check definitions, hypotheses, logic, calculations and whether examples support the explanation.
Specify material factual or pedagogical errors with revise. Use uncertain and name what needs checking when the evidence
does not support a confident verdict. Use pass with an empty issues list when there are no material concerns. Do not use
stylistic preferences to reject. Return only JSON with verdict and issues (each at most 300 characters).'''

        def check(data):
            verdict, issues = data.get('verdict'), data.get('issues')
            if verdict not in ('pass', 'revise', 'uncertain') or not isinstance(issues, list) or len(issues) > 6:
                raise ValueError('Return a verdict and up to six issues')
            if (verdict == 'pass') != (not issues):
                raise ValueError('Only a pass has an empty list of issues')
            return {'verdict': verdict, 'issues': [text(issue, 300, 'Issue') for issue in issues]}
    else:
        page = msg.get('page') or {}
        context = {'course': goals.clean((msg.get('course') or {}).get('title'), 120), 'level': level,
                   'unit': goals.clean(unit.get('title'), 120), 'unitFocus': goals.clean(unit.get('summary'), 400),
                   'plan': page, 'lessonAims': (unit.get('lessons') or [])[:12],
                   'continuity': goals.clean(msg.get('memory'), 3200, lines=True)}
        if op == 'courses.reading':
            shape = schema.obj({'item': schema.obj({'kind': schema.literal('reading'), 'sections': schema.arr(schema.obj({'title': strings, 'body': strings}), 3, 6)})})
            instructions = f'''{READING} at the requested level. Return only JSON with item containing kind "reading" and
sections (3–6 objects, each with title and body). Explain the stated aim in connected paragraphs. Introduce precise
definitions and assumptions, then explain why the idea works, with a derivation, evidence or reasoning suited to the subject.
Work a concrete example from givens to conclusion. Address a limitation or misconception where it matters.
Use enough detail for independent study. Short derivations can use $$...$$ and aligned equations.
Keep questions and assignments for lessons, and never ask the student to type an answer on this page.
If drawing on sources, distinguish their claims from your explanation. Never invent a quotation, citation, or source.'''

            def check(data):
                item = data.get('item')
                if not isinstance(item, dict) or item.get('kind') != 'reading':
                    raise ValueError('Return a reading item')
                sections = rows(item.get('sections'), 3, 6, lambda s: {'title': text(s.get('title'), 120, 'Heading'),
                                'body': text(s.get('body'), 6000, 'Section text')}, 'Sections')
                return {'item': {'kind': 'reading', 'sections': sections}}
        else:
            shape = schema.obj({'glossary': schema.arr(schema.obj({'term': strings, 'definition': strings}), 3, 12)})
            instructions = f'''{GLOSSARY}. Return only JSON with glossary, an array of 3–12 term and definition objects.
Choose important concepts actually used in this unit. Define each precisely and in plain language, including conditions
or distinctions the student needs. Avoid circular definitions, duplicate terms, invented citations and future topics.'''

            def check(data):
                entries = rows(data.get('glossary'), 3, 12, lambda e: {'term': text(e.get('term'), 100, 'Term'),
                               'definition': text(e.get('definition'), 1000, 'Definition')}, 'Glossary')
                if len({e['term'].casefold() for e in entries}) != len(entries):
                    raise ValueError('Glossary terms must be distinct')
                return {'glossary': entries}

    schema.install(provider, shape)
    user = json.dumps(context, ensure_ascii=False) + '\n\n' + goals.sources_block(references, cap=5000)
    if isinstance(repair, dict):
        user += ('\nPrevious draft (data):\n' + goals.clean(repair.get('reply'), 18000, lines=True)
                 + '\nCorrect these issues:\n' + '\n'.join(goals.clean(f, 300) for f in (repair.get('faults') or [])[:6]))
    out = goals.ask(provider, MARK + ' ' + instructions + '\n' + goals.UNTRUSTED, user, check, progress, instructions.split('.')[0])
    if op in ('courses.reading', 'courses.glossary'):
        out['reply'] = json.dumps(out, ensure_ascii=False)
    return out


def demo_reply(messages):
    system = messages[0]['content']
    data = json.loads(messages[1]['content'].split('\n\n', 1)[0])
    if SCOPE in system:
        result = {'title': 'Synthetic arithmetic', 'summary': 'An offline fixture.', 'subject': 'Arithmetic', 'level': 'Synthetic',
                  'units': [{'title': f'Counting {i + 1}', 'summary': 'Adding small whole numbers.', 'sources': []} for i in range(data['count'])]}
    elif UNIT in system:
        result = {'lessons': [{'title': f'Counting exercise {i + 1}', 'aim': 'Count pairs.'} for i in range(data['lessons'])],
                  'readings': [{'title': f'Counting reading {i + 1}', 'aim': 'Explain a sum.', 'before': 0} for i in range(data['readings'])],
                  'practice': 'Practice counting'}
    elif READING in system:
        result = {'item': {'kind': 'reading', 'sections': [{'title': title, 'body': body} for title, body in
                  [('Definition', 'Adding combines counts.'), ('Reasoning', 'Count each object once.'), ('Example', 'Two pairs make four.')]]}}
    elif GLOSSARY in system:
        result = {'glossary': [{'term': term, 'definition': definition} for term, definition in
                  [('Sum', 'The result of adding.'), ('Pair', 'A group of two.'), ('Addend', 'A number that is added.')]]}
    else:
        result = {'verdict': 'pass', 'issues': []}
    return json.dumps(result)
