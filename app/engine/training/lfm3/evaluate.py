"""Evaluate a baseline or fine-tuned OpenAI-compatible endpoint on reserved cases.

This scores isolated next responses with synthetic oracle history. It does not
replace the independent end-to-end agent_bench and small_suite checks.
"""
import argparse
import copy
import json
import os
import sys
import time
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parents[1] / 'src'))
from common import read_rows, score, without_rationale
from integra_runtime.providers import OpenAICompatibleProvider


def check(row, response):
    expected = row['messages'][-1].get('tool_calls')
    if expected:
        want = [{'name': c['function']['name'], 'arguments': c['function']['arguments']} for c in expected]
        got = [{'name': c.name, 'arguments': c.arguments} for c in response.tool_calls]
        return without_rationale(got) == without_rationale(want)
    return not response.tool_calls and score(row, response.text)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--model', default='local')
    parser.add_argument('--key-env')
    parser.add_argument('--data', type=Path, default=HERE / 'data/test.jsonl')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--limit', type=int, default=0)
    args = parser.parse_args()
    parsed = urlparse(args.base_url)
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        parser.error('Endpoint must not contain credentials, query parameters or fragments')
    local = parsed.hostname in ('127.0.0.1', 'localhost', '::1')
    if parsed.scheme != 'https' and not (parsed.scheme == 'http' and local):
        parser.error('HTTPS required, except for a localhost server')
    key = os.environ.get(args.key_env, '') if args.key_env else ''
    if not local and not key:
        parser.error('A hosted endpoint requires --key-env naming an existing environment variable')
    provider = OpenAICompatibleProvider(model=args.model, base_url=args.base_url,
                                         api_key=key or 'local', timeout=120, max_tokens=512)
    rows = read_rows(args.data)
    # Spread a limited smoke across task types instead of taking consecutive edit steps.
    if args.limit:
        buckets = defaultdict(list)
        for row in rows:
            kind = (row['family'], bool(row['messages'][-1].get('tool_calls')))
            buckets[kind].append(row)
        rows = []
        while buckets and len(rows) < args.limit:
            for kind in list(buckets):
                if len(rows) >= args.limit:
                    break
                rows.append(buckets[kind].pop(0))
                if not buckets[kind]:
                    del buckets[kind]
    results = []
    args.output.parent.mkdir(parents=True, exist_ok=True)
    for row in rows:
        messages = copy.deepcopy(row['messages'][:-1])
        for msg in messages:
            for call in msg.get('tool_calls', []):
                call['function']['arguments'] = json.dumps(call['function']['arguments'], ensure_ascii=False)
        start = time.monotonic()
        try:
            response = provider.complete(messages, tools=row.get('tools') or None)
            result = {'id': row['id'], 'family': row['family'], 'ok': check(row, response),
                      'answer': response.text, 'tool_calls': [c.to_wire() for c in response.tool_calls]}
        except Exception as exc:
            result = {'id': row['id'], 'family': row['family'], 'ok': False, 'error_type': type(exc).__name__}
        result['seconds'] = round(time.monotonic() - start, 2)
        results.append(result)
        args.output.write_text(json.dumps({'model': args.model, 'results': results,
            'metric': 'Exact tool action/arguments excluding reason; grading verdict; narrow lexical answer checks.'}, indent=2))
        print(json.dumps({k: v for k, v in result.items() if k not in ('answer', 'tool_calls')}), flush=True)
    print(f'Passed {sum(r["ok"] for r in results)}/{len(results)}', flush=True)


if __name__ == '__main__':
    main()
