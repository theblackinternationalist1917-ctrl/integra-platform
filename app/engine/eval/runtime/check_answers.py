"""Opt-in semantic verification regression check; source fixtures are synthetic."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'src'))
from decision_plane.env import load_dotenv
from integra_runtime.config import RuntimeConfig
from integra_runtime.judgments import Judgments


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    load_dotenv()
    cases = json.loads(Path(__file__).with_name('answer_cases.json').read_text())
    failures = 0
    with args.output.open('x') as output:
        for case in cases:
            events = []
            judge = Judgments(RuntimeConfig(), lambda kind, **kw: events.append({'type':kind, **kw}))
            source = {'id':'e1111111111111111', 'path':'note.md', 'start_line':1,
                      'end_line':1, 'text':case['source']}
            # Match the engine: uncited answers receive no evidence.
            sources = [source] if '[e1111111111111111]' in case['answer'] else []
            actual = judge.answer(case['answer'], sources)
            passed = actual == case['expected']
            failures += not passed
            output.write(json.dumps({**case, 'actual':actual, 'passed':passed, 'events':events})+'\n')
            output.flush()
            print(case['id'], passed, flush=True)
    raise SystemExit(bool(failures))


if __name__ == '__main__': main()
