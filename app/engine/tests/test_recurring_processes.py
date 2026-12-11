"""Machine-level ceilings must hold with separate engines, not just threads in one engine."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import pytest

CODE = '''
import json,sys,time
from pathlib import Path
from integra_runtime.recurring import RunLedger
root,barrier,key=sys.argv[1:]
original=RunLedger._write
def slow(self,*args):
    time.sleep(.2)
    return original(self,*args)
RunLedger._write=slow
while not Path(barrier).exists(): time.sleep(.005)
print(json.dumps(RunLedger(Path(root)).begin(key,1792540800,'day',{},caps={'running':1})))
'''


@pytest.mark.parametrize('same_definition', [True, False])
def test_two_engines_cannot_both_admit_a_slot_or_a_machine_ceiling(tmp_path, same_definition):
    root = Path(__file__).resolve().parents[1]
    barrier = tmp_path / 'go'
    children = [subprocess.Popen([sys.executable, '-c', CODE, str(tmp_path / 'ledger'), str(barrier),
                 'same' if same_definition else f'task{i}'], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                 text=True, env={**os.environ, 'PYTHONPATH': str(root / 'src')}) for i in range(2)]
    try:
        time.sleep(.1); barrier.touch()
        replies = []
        for child in children:
            out, err = child.communicate(timeout=10)
            assert child.returncode == 0, err
            replies.append(json.loads(out))
        assert sorted(r['status'] for r in replies) == (['new', 'refused'] if same_definition else ['deferred', 'new'])
    finally:
        for child in children:
            if child.poll() is None: child.kill(); child.wait()
