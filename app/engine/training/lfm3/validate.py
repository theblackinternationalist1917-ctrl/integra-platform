"""Check split isolation, checksums, real tool schemas and final-response masks."""
import argparse
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parents[1] / 'src'))
from common import encode, read_rows, render
from integra_runtime.tools import validate_call


def validate(tokenizer, data):
    manifest = json.loads((data / 'manifest.json').read_text())
    seen_prompts, seen_cases, report = set(), set(), {}
    for split in ['train', 'validation', 'test']:
        path = data / f'{split}.jsonl'
        if hashlib.sha256(path.read_bytes()).hexdigest() != manifest['files'][path.name]['sha256']:
            raise AssertionError('Dataset checksum mismatch')
        rows = read_rows(path)
        local_cases, lengths, supervised = set(), [], []
        for row in rows:
            if not row['case_id'].startswith(split + '-'):
                raise AssertionError('Example assigned to the wrong split')
            prompt = render(tokenizer, row, prompt=True)
            if prompt in seen_prompts:
                raise AssertionError('Rendered model prompt repeated across splits')
            full = render(tokenizer, row)
            encoded = encode(tokenizer, row)
            offsets = tokenizer(full, add_special_tokens=False, return_offsets_mapping=True)['offset_mapping']
            for label, (start, end) in zip(encoded['labels'], offsets):
                if label != -100 and start < len(prompt):
                    raise AssertionError('Training loss leaks into prompt or previous failed action')
            if tokenizer.eos_token_id not in [x for x in encoded['labels'] if x != -100]:
                raise AssertionError('Assistant end token is not supervised')
            for call in row['messages'][-1].get('tool_calls', []):
                validate_call(call['function']['name'], call['function']['arguments'], False, extra=row['tools'])
            # A recovery row may contain a failed action in history, but cannot target it.
            if row['family'] == 'recover-exact-edit':
                target = json.dumps(row['messages'][-1], ensure_ascii=False)
                if '\\\\u00a3' in target:
                    raise AssertionError('Failed escaped-currency action became a positive target')
            local_cases.add(row['case_id'])
            lengths.append(len(encoded['input_ids']))
            supervised.append(sum(x != -100 for x in encoded['labels']))
        if local_cases & seen_cases:
            raise AssertionError('A synthetic vault case crossed a split boundary')
        seen_cases |= local_cases
        seen_prompts |= {render(tokenizer, row, prompt=True) for row in rows}
        report[split] = {'examples': len(rows), 'cases': len(local_cases), 'maximum_tokens': max(lengths),
                         'mean_tokens': round(sum(lengths) / len(lengths), 1),
                         'supervised_tokens': sum(supervised), 'families': dict(Counter(r['family'] for r in rows))}
    # Negative control: incomplete conversations must be rejected, never silently truncated.
    try:
        encode(tokenizer, rows[0], max_length=8)
    except ValueError:
        report['truncation_negative_control'] = 'passed'
    else:
        raise AssertionError('Tokenizer silently accepted an overlong example')
    return report


if __name__ == '__main__':
    from transformers import AutoTokenizer
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tokenizer', required=True)
    parser.add_argument('--data', type=Path, default=HERE / 'data')
    parser.add_argument('--output', type=Path, default=HERE / 'validation.json')
    args = parser.parse_args()
    tokenizer = AutoTokenizer.from_pretrained(args.tokenizer, local_files_only=True)
    result = validate(tokenizer, args.data)
    args.output.write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2))
