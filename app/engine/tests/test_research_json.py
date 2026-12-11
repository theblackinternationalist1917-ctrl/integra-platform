import json
import pytest
from integra_runtime.research_json import read


def test_literal_markdown_newlines_are_repaired_without_changing_the_decoded_text():
    expected = {'artifact': {'content': 'First line\nSecond line\tindent\rreturn "quoted" \\ slash'}}
    raw = json.dumps(expected).replace('\\n', '\n').replace('\\t', '\t').replace('\\r', '\r')
    value, repairs = read(raw)
    assert value == expected and repairs == ['escaped_literal_controls']
    assert read(json.dumps(expected)) == (expected, [])


@pytest.mark.parametrize('raw', ['{"artifact": "unterminated}', '{"cost": "bad "quote"\nnext"}', '{"value": nope}'])
def test_repair_never_guesses_missing_structure_or_values(raw):
    with pytest.raises(ValueError): read(raw)
