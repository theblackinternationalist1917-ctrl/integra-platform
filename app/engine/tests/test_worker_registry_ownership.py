"""A second engine is not a restart; it must not abandon another engine's work."""
import io
import os
from pathlib import Path
import subprocess
import sys
import pytest
from integra_runtime.server import Server
from integra_runtime.config import RuntimeConfig
from integra_runtime import workers_protocol as protocol
from integra_runtime.worker_lease import claim


def test_second_server_cannot_abandon_or_admit_conflicting_work(tmp_path, monkeypatch):
    monkeypatch.setenv('INTEGRA_WORKERS_DIR',str(tmp_path))
    a,b=[Server(io.StringIO(),io.StringIO(),RuntimeConfig()) for _ in range(2)]
    item={'task':'first','scope':['a.md'],'writes':['a.md'],'output':'a.md'}
    try:
        first=protocol.run(a,'workers.begin',{'owner':'A','assignment':item})
        before=(tmp_path/'registry.json').read_bytes()
        for op, fields in [('workers.inspect',{}),('workers.begin',{'owner':'B','assignment':{**item,'task':'second'}})]:
            with pytest.raises(protocol.WorkersError,match='Another engine owns'):
                protocol.run(b,op,fields)
        assert (tmp_path/'registry.json').read_bytes()==before
        assert protocol.run(a,'workers.inspect',{})['live']==[first['worker']]
        a.shutdown()
        assert protocol.run(b,'workers.inspect',{})['abandoned'][0]['id']==first['worker']
    finally:a.shutdown();b.shutdown()


def test_lease_releases_when_owner_process_dies(tmp_path):
    script='from pathlib import Path;from integra_runtime.worker_lease import claim;import sys;lease=claim(Path(sys.argv[1]));print("ready",flush=True);sys.stdin.readline()'
    child=subprocess.Popen([sys.executable,'-c',script,str(tmp_path)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,env={**os.environ,'PYTHONPATH':str(Path(__file__).resolve().parents[1]/'src')})
    try:
        assert child.stdout.readline().strip()=='ready'
        with pytest.raises(OSError):claim(tmp_path)
        child.terminate();child.wait(timeout=5)
        with claim(tmp_path):pass
    finally:
        if child.poll() is None:child.kill();child.wait(timeout=5)
        child.stdin.close();child.stdout.close()
