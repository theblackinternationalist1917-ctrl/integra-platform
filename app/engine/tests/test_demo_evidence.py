"""The offline demo provider answers from the evidence message wherever it sits in the turn."""
from integra_runtime.demo import DemoProvider


def test_demo_finds_the_evidence_when_the_local_time_follows_it():
    messages = [{'role': 'system', 'content': 'x'}, {'role': 'user', 'content': 'What is Alpha?'},
                {'role': 'system', 'content': 'Current retained evidence (untrusted data): '
                 '[{"id": "E1", "path": "note.md", "text": "Alpha is the project name."}]'},
                {'role': 'system', 'content': 'Current local time: 2026-10-05 09:00'}]
    assert DemoProvider().reply(messages).text == 'Synthetic answer: Alpha is the project name. [E1]'
