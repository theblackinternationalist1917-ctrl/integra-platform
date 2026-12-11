"""Guided JSON for downloaded models, through their existing llama.cpp provider transport."""
def obj(properties):
    return {'type': 'object', 'properties': properties, 'required': list(properties), 'additionalProperties': False}


def arr(items, lo=0, hi=8):
    return {'type': 'array', 'items': items, 'minItems': lo, 'maxItems': hi}


STRING = {'type': 'string'}
NUMBER = {'type': 'number'}
BOOL = {'type': 'boolean'}


def literal(value):
    return {'type': 'string', 'enum': [value]}


def install(provider, schema):
    from .providers import LocalProvider
    if isinstance(provider, LocalProvider): provider.course_schema = schema


def outline():
    lesson = obj({'title': STRING, 'aim': STRING})
    unit = obj({'title': STRING, 'summary': STRING, 'lessons': arr(lesson, 1, 3), 'practice': STRING, 'sources': arr(STRING, 0, 12)})
    return obj({'title': STRING, 'summary': STRING, 'subject': STRING, 'level': STRING, 'units': arr(unit, 2, 9)})


def item(practice=False, practice_bounds=(4, 6)):
    q = {'anyOf': [obj({'type': literal('choice'), 'prompt': STRING, 'choices': arr(STRING, 3, 5),
                       'answer_text': STRING, 'explanation': STRING}),
                   obj({'type': literal('numeric'), 'prompt': STRING, 'answer': NUMBER, 'tolerance': NUMBER,
                        'unit': STRING, 'explanation': STRING})]}
    fields = {'kind': literal('practice' if practice else 'lesson'), 'title': STRING}
    fields.update({'questions': arr(q, *practice_bounds)} if practice else {'minutes': {'type': 'integer', 'minimum': 3, 'maximum': 10}, 'readings': arr(STRING, 3, 3), 'checks': arr(q, 1, 2)})
    return obj({'item': obj(fields)})


def review(rows, figures, choice_text=False):
    if len(rows) == 1:
        key = ({'type': 'string', 'enum': rows[0]['choices']} if choice_text else {'type': 'integer', 'enum': list(range(len(rows[0]['choices'])))}) if rows[0]['type'] == 'choice' else NUMBER
    else: key = {'anyOf': [NUMBER, STRING]} if choice_text else NUMBER
    answer = obj({'id': literal(rows[0]['id']) if len(rows) == 1 else STRING, 'answer': key, 'sure': BOOL})
    verdict = obj({'id': literal(figures[0]['id']) if len(figures) == 1 else STRING, 'fits': BOOL, 'why': STRING})
    return obj({'answers': arr(answer, len(rows), len(rows)), 'figures': arr(verdict, len(figures), len(figures))})


def dynamic(lesson=True, practice_bounds=(6, 10)):
    q = item(True)['properties']['item']['properties']['questions']['items']
    if lesson:
        check = {'anyOf': [dict(o, properties={**o['properties'], 'idea': {'type': 'integer', 'minimum': 1, 'maximum': 5}},
                                required=o['required'] + ['idea']) for o in q['anyOf']]}
        fields = {'kind': literal('lesson'), 'title': STRING, 'minutes': {'type': 'integer', 'minimum': 5, 'maximum': 20},
                  'ideas': arr(obj({'text': STRING, 'example': STRING}), 2, 5), 'checks': arr(check, 2, 8), 'misconceptions': arr(STRING, 0, 3)}
    else:
        fields = {'kind': literal('practice'), 'title': STRING, 'bank': arr(q, *practice_bounds),
                  'written': arr(obj({'prompt': STRING, 'rubric': STRING, 'answer': STRING}), 1, 2)}
    return obj({'item': obj(fields)})
