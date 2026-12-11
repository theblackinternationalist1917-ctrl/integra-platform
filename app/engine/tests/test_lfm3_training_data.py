"""The synthetic data gate must reject incomplete edits and split contamination."""
import importlib.util
import json
from pathlib import Path

import pytest

from integra_runtime import nli

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('lfm3_prepare', ROOT / 'training/lfm3/prepare.py')
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)
needs_model = pytest.mark.skipif(not nli.ready(), reason='needs the bundled entailment model')


@needs_model
def test_oracle_gate_rejects_a_missed_part_of_a_compound_edit():
    family, prompt, notes, actions, expected = next(prepare.cases('test', 42))
    incomplete = list(actions)
    edit, learn = incomplete[1]
    call = edit.tool_calls[0]
    incomplete[1] = (prepare.tool(call.name, **{**call.arguments, 'edits': call.arguments['edits'][:1]}), learn)
    with pytest.raises(AssertionError, match='final vault differs'):
        prepare.replay('test-incomplete-compound', prompt, notes, incomplete, expected)


@needs_model
def test_oracle_gate_checks_every_generated_family():
    for family, prompt, notes, actions, expected in prepare.cases('validation', 41):
        rows = prepare.replay('validation-negative-control/' + family, prompt, notes, actions, expected)
        assert rows
        if family == 'recover-exact-edit':
            assert any(msg['role'] == 'tool' and 'old_text is not' in msg.get('content', '')
                       for row in rows for msg in row['messages'])
            assert all('\\\\u00a3' not in json.dumps(row['messages'][-1]) for row in rows)


def test_reserved_cases_and_prompts_do_not_overlap_training():
    prior_cases, prior_prompts = set(), set()
    for split in ['train', 'validation', 'test']:
        rows = [json.loads(line) for line in (ROOT / f'training/lfm3/data/{split}.jsonl').read_text().splitlines()]
        cases = {row['case_id'] for row in rows}
        prompts = {json.dumps(row['messages'][:-1], sort_keys=True) for row in rows}
        assert not prior_cases & cases
        assert not prior_prompts & prompts
        prior_cases |= cases
        prior_prompts |= prompts
