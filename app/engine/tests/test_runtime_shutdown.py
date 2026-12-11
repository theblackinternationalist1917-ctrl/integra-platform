"""Real subprocess regression: runtime termination must not orphan shell work."""
import json
import os
from pathlib import Path
import queue
import signal
import subprocess
import sys
import threading
import time

import pytest

import waiting


SCRIPT = r'''
import shlex, sys
from pathlib import Path
from integra_runtime.engine import Session
from integra_runtime.server import main
root=Path(sys.argv[1])
def shell_turn(self, turn_id, message, active=None):
    try:
        self.execute('shell', {'command': 'touch '+shlex.quote(str(root/'started'))+
            '; (sleep .8; touch '+shlex.quote(str(root/'survived'))+') & wait'}, message)
    except Exception:
        pass
    finally:
        if self.lock.locked(): self.lock.release()
Session.run=shell_turn
sys.argv=[sys.argv[0]]
main()
'''


@pytest.mark.parametrize('stop', ['eof', signal.SIGTERM, signal.SIGINT])
def test_shutdown_kills_active_shell_group(tmp_path, stop):
    process=subprocess.Popen([sys.executable,'-c',SCRIPT,str(tmp_path)],
        stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,
        env={**os.environ,'PYTHONPATH':str(Path(__file__).resolve().parents[1]/'src')})
    rows=queue.Queue()
    def read():
        for line in process.stdout:
            rows.put(json.loads(line))
    reader=threading.Thread(target=read,daemon=True); reader.start()
    def send(value):
        process.stdin.write(json.dumps({'v':2,**value})+'\n');process.stdin.flush()
    def response(ident):
        seconds=5
        deadline=time.monotonic()+seconds
        while time.monotonic()<deadline:
            try:
                row=rows.get(timeout=max(.01,deadline-time.monotonic()))
            except queue.Empty:
                # The queue can stay empty for the whole ceiling (W2.9): without this the failure
                # arrives as `queue.Empty`, which reads as *the machine produced nothing* rather
                # than as the ceiling expiring. Break to the named failure below.
                break
            if row.get('id')==ident:
                assert row['ok'],row
                return row['result']
        pytest.fail(waiting.message(f'the reply to {ident!r}', seconds))
    try:
        send({'op':'session.open','id':'open','vault':str(tmp_path),
              'capabilities':['vault.search','vault.read','vault.apply']})
        sid=response('open')['session_id']
        send({'op':'session.mode','id':'mode','session_id':sid,'general':True,'permissions':'full-access'})
        response('mode')
        send({'op':'turn','id':'turn','session_id':sid,'message':'test shutdown'})
        response('turn')
        seconds=5
        deadline=time.monotonic()+seconds
        while not (tmp_path/'started').exists() and time.monotonic()<deadline:
            time.sleep(.01)
        # The ceiling is on the machine; if it runs out the failure has to name it, or a slow
        # spawn reads as the shell turn never being asked for at all (W2.4).
        assert (tmp_path/'started').exists(), waiting.message('the shell turn starting', seconds)
        started=time.monotonic()
        if stop=='eof': process.stdin.close()
        else: process.send_signal(stop)
        process.wait(timeout=3)
        assert time.monotonic()-started<3
        time.sleep(.9)
        assert not (tmp_path/'survived').exists()
    finally:
        if process.poll() is None: process.kill();process.wait()
        if not process.stdin.closed: process.stdin.close()
        process.stdout.close();process.stderr.close()
