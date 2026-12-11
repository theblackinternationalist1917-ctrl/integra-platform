"""A stand-in for integra-apple (ops/apple/IntegraApple.swift): the same protocol, a 4,096-token
window it enforces, replies of exactly the shape asked for, and scripted mistakes for the checks
built around the real model to catch.

The material decides the mistakes: a sentence with TRICK gets a question whose second reading
disagrees with its key; one with UNGROUNDED gets a quote the material does not contain; one with
OFFKEY a key its quote does not say; one with "not" in it a negative question; a prompt
with FAIL:<kind> fails with that kind; a note titled Forbidden is declined. FAKE_APPLE_OFF makes it
unavailable; FAKE_APPLE_LOG records every request as JSON lines.
"""
import json
import os
import re
import sys

CONTEXT = 4096


class Failure(Exception):
    def __init__(self, kind): self.kind = kind


def tokens(*texts):
    return sum(len(t) for t in texts) // 4 + 1


def fill(schema, hint='value'):
    t = schema['type']
    if t == 'object':
        return {p['name']: fill(p['schema'], p['name']) for p in schema['properties'] if not p.get('optional')}
    if t == 'array':
        return [fill(schema['items'], hint) for _ in range(max(schema.get('min') or 1, min(schema.get('max') or 1, 2)))]
    if t == 'string': return schema['enum'][0] if schema.get('enum') else f'{hint} text'
    if t == 'integer': return schema.get('min', 0)
    if t == 'number': return 1.0
    return True


def sentences(text):
    return [s.strip().rstrip('.') + '.' for s in re.split(r'\.\s', text.replace('\n', ' ')) if len(s.strip()) > 12]


def respond(msg):
    ins, prompt, schema = msg.get('instructions', ''), msg.get('prompt', ''), msg.get('schema')
    if 'FAIL:' in prompt and not ins.startswith('You design'):
        raise Failure(prompt.split('FAIL:')[1].split()[0].strip('.,'))
    if tokens(ins, prompt, json.dumps(schema) if schema else '') + (msg.get('max_tokens') or 0) > CONTEXT:
        raise Failure('context')
    if ins.startswith('You plan how') and 'larger plan' not in ins:
        n = schema['properties'][2]['schema'].get('min', 2) + 1
        return {'title': 'Learn enzymes', 'summary': 'Enzymes in a month.',
                'branches': [{'title': f'Part {i + 1}', 'summary': f'Stage {i + 1}.'} for i in range(n)]}
    if 'larger plan' in ins:
        item = schema['properties'][0]['schema']['items']
        names = next((p['schema']['items']['enum'] for p in item['properties'] if p['name'] == 'sources'), None)
        part = prompt.split('this part only: ', 1)[-1].split(' — ', 1)[0]
        # A milestone first (the engine keeps milestones to the end of a part), and one goal that
        # repeats an earlier part's, which the engine drops.
        goals = [{'title': f'Begin {part}', 'detail': 'Done when done.', 'kind': 'milestone'},
                 {'title': f'Practise {part}', 'detail': 'Done when done.', 'kind': 'task'},
                 {'title': 'Review everything so far', 'detail': 'Done when done.', 'kind': 'task'}]
        return {'goals': [{**g, **({'sources': names[:1]} if names else {})} for g in goals]}
    if ins.startswith('You write practice questions'):
        material = re.sub(r'^\[[^\]\n]+\]\s*$', '', prompt.split('Material:\n', 1)[-1], flags=re.M)   # the source-name labels
        item = schema['items']
        names = [p['name'] for p in item['properties']]
        out = []
        asked = prompt.split('Ask something different from these:', 1)[-1].split('Material:', 1)[0] if 'Ask something different' in prompt else ''
        for s in [s for s in sentences(material) if s[:30] not in asked][:schema.get('max', 1)]:
            quote = 'words that appear nowhere' if 'UNGROUNDED' in s else s
            tag = ' (trick)' if 'TRICK' in s else ''
            if 'choices' in names:
                # OFFKEY: a key the quote does not say (both readings agree on it anyway).
                choices = ['Photosynthesis happens in leaves', s, 'Nothing'] if 'OFFKEY' in s else [s, 'Nothing', 'Something else']
                out.append({'prompt': f'Which is stated?{tag} {s[:40]}', 'choices': choices, 'answer': 0,
                            'explanation': 'It says so.', 'source_quote': quote})
            elif 'tolerance' in names:
                number = re.search(r'\d+(?:\.\d+)?', s)
                out.append({'prompt': f'What number?{tag} {s}', 'answer': float(number[0]) if number else 3.0, 'tolerance': 0.0,
                            'explanation': 'It says so.', 'source_quote': quote})
            else:
                out.append({'prompt': f'Explain{tag}: {s[:40]}', 'answer': s, 'rubric': s, 'explanation': 'It says so.', 'source_quote': quote})
        return out or [fill(item)]
    if ins.startswith('Answer the question using only'):
        question = prompt.split('Question:\n', 1)[-1]
        if 'answer' in [p['name'] for p in schema['properties']] and schema['properties'][0]['schema']['type'] == 'integer':
            return {'answer': 1 if '(trick)' in question else 0}
        number = re.search(r'\d+(?:\.\d+)?', question.split('?', 1)[-1])
        value = float(number[0]) if number else 3.0
        return {'answer': value + 5 if '(trick)' in question else value}
    if ins.startswith('Decide whether'):
        right = 'right' in prompt.split("Learner's answer:", 1)[-1]
        return {'feedback': 'Well done.' if right else 'Not quite.', 'verdict': 'right' if right else 'wrong'}
    if ins.startswith('You turn descriptions into note titles'):
        # Fixes what it can; a description with UNFIXABLE comes back a sentence again.
        return {'titles': ['This still is a sentence' if 'UNFIXABLE' in line else f'{line[2:].split()[0].title()} {line.split()[-1].title()}'
                           for line in prompt.splitlines()]}
    if ins.startswith('You design the folder structure'):
        if 'FAIL:' in prompt: raise Failure(prompt.split('FAIL:')[1].split()[0].strip('.,'))
        # Five folders of three, with a name to make safe, one repeated (in another case), and one
        # that would clash with the start page.
        names = ['Enzymes', 'Digestion/Absorption', 'enzymes', 'Start here', 'Respiration']
        # Note titles repeat across subfolders ("Overview" everywhere), which the engine keeps once.
        return {'folders': [{'name': n, 'about': f'Notes on {n}.', 'subfolders': [
            {'name': sub, 'about': f'{sub} of {n}.', 'notes': ['Overview', f'{sub} of {n}'.replace('/', ' ')]}
            for sub in ('Basics', 'Examples', 'basics')]} for n in names]}
    return fill(schema) if schema else 'text'


def main():
    log = os.environ.get('FAKE_APPLE_LOG')
    for line in sys.stdin:
        msg = json.loads(line)
        reply = {'id': msg.get('id'), 'ok': True}
        try:
            if msg['op'] == 'status':
                off = bool(os.environ.get('FAKE_APPLE_OFF'))
                reply.update(available=not off, reason='appleIntelligenceNotEnabled' if off else None, context=CONTEXT)
            elif os.environ.get('FAKE_APPLE_OFF'):
                raise Failure('unavailable')
            elif msg['op'] == 'count':
                reply['tokens'] = tokens(msg.get('instructions', ''), msg.get('prompt', ''), json.dumps(msg['schema']) if msg.get('schema') else '')
            elif msg['op'] == 'respond':
                value = respond(msg)
                reply['json' if msg.get('schema') else 'text'] = value
                if log:
                    with open(log, 'a') as f:
                        f.write(json.dumps({'instructions': msg.get('instructions', ''), 'prompt': msg.get('prompt', ''),
                                            'max_tokens': msg.get('max_tokens'), 'schema': msg.get('schema'),
                                            'greedy': msg.get('greedy', False)}) + '\n')
        except Failure as f:
            reply = {'id': msg.get('id'), 'ok': False, 'error': {'kind': f.kind, 'message': f'failed: {f.kind}'}}
        sys.stdout.write(json.dumps(reply) + '\n')
        sys.stdout.flush()


if __name__ == '__main__':
    main()
