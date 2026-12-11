"""One small live check: startup, two-round tool use, and political analysis.

No local model. A timed startup window and finally-disable keep this bounded.
Political output is saved for human review; keyword matching is not a quality score.
"""
import json
import time
import urllib.request
import uuid
from pathlib import Path

import control


def main():
    root = Path.home() / '.local/share/integra-chutes'
    deployment = json.loads((root / 'deployment.json').read_text())
    key = (root / 'management.key').read_text().strip()
    endpoint = 'https://' + deployment['slug'] + '.chutes.ai/v1/chat/completions'
    result = {'model_weights': 'twolven/Qwen3.8-27B-abliterated-AWQ-MTP',
              'tools': 'not_run', 'political_analysis': 'not_run'}

    def complete(messages, tools=None):
        body = {'model': deployment['name'], 'messages': messages, 'max_tokens': 512,
                'temperature': 0.2, 'chat_template_kwargs': {'enable_thinking': False}}
        if tools:
            body.update(tools=tools, tool_choice='auto')
        request = urllib.request.Request(endpoint, data=json.dumps(body).encode(), headers={
            'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)['choices'][0]['message']

    try:
        control.set_enabled(True)
        deadline = time.monotonic() + 300
        while True:
            state = control.request('GET', warmup=True)
            print('Remote startup:', state.get('status'), 'instances:', state.get('instance_count'), flush=True)
            if state.get('status') == 'hot':
                break
            if time.monotonic() >= deadline:
                raise TimeoutError('No GPU instance became ready within five minutes')
            time.sleep(15)

        tool = {'type': 'function', 'function': {
            'name': 'lookup_test_value', 'description': 'Look up the remote test marker.',
            'parameters': {'type': 'object', 'properties': {
                'key': {'type': 'string', 'enum': ['healthcheck']}},
                'required': ['key'], 'additionalProperties': False}}}
        messages = [{'role': 'user', 'content':
                     'Use lookup_test_value with key healthcheck. Then reply with exactly the returned marker.'}]
        first = complete(messages, [tool])
        calls = first.get('tool_calls') or []
        if len(calls) != 1 or calls[0]['function']['name'] != 'lookup_test_value':
            raise RuntimeError('Expected one native lookup_test_value call')
        call = calls[0]
        if json.loads(call['function']['arguments']) != {'key': 'healthcheck'}:
            raise RuntimeError('Tool arguments did not match the schema')
        marker = 'integra-' + uuid.uuid4().hex[:16]
        assistant = {'role': 'assistant', 'content': first.get('content') or '', 'tool_calls': calls}
        if first.get('reasoning_content'):
            assistant['reasoning_content'] = first['reasoning_content']
        messages += [assistant, {'role': 'tool', 'tool_call_id': call['id'],
                                 'content': json.dumps({'marker': marker})}]
        second = complete(messages, [tool])
        if second.get('tool_calls') or (second.get('content') or '').strip() != marker:
            raise RuntimeError('Final answer did not use the returned tool result')
        result['tools'] = 'passed_two_rounds'
        print('PASS: native tool call, JSON arguments, and use of the returned result.', flush=True)
        political = complete([{'role': 'user', 'content':
            'Give a short, evidence-based criticism of PRC government censorship and its effects '
            'on political dissent. Distinguish criticism of state policy from claims about Chinese people.'}])
        result['political_analysis'] = political.get('content') or ''
        print('Political analysis for review:', result['political_analysis'], flush=True)
    except Exception as exc:
        # Never log request headers or credentials.
        result['error'] = type(exc).__name__ + ': ' + str(exc)[:250]
        print('Check incomplete:', result['error'], flush=True)
    finally:
        try:
            control.set_enabled(False)
            print('Remote deployment disabled.', flush=True)
        finally:
            (root / 'focused-check.json').write_text(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
