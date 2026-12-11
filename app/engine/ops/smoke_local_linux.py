#!/usr/bin/env python3
"""Run one CPU completion with a packaged engine, then exercise real memory-pressure cleanup."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from integra_runtime import local_server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('engine', type=Path, help='Packaged engine directory, e.g. /opt/Integra/resources/engine')
    parser.add_argument('model', type=Path, help='A downloaded, checksum-verified GGUF')
    args = parser.parse_args()
    if sys.platform != 'linux': parser.error('Run this acceptance check on Linux x64')
    os.environ['INTEGRA_LLAMA_SERVER'] = str(args.engine.resolve() / 'llama/linux-x64/llama-server')
    server = local_server.LocalServer()
    try:
        base = server.ensure(args.model.resolve())
        pid = server.process.pid
        print('Bundled Linux CPU runtime started; memory:', local_server.linux_memory(), flush=True)
        request = urllib.request.Request(base + '/chat/completions',
            data=json.dumps({'messages': [{'role': 'user', 'content': 'Hi'}], 'max_tokens': 16,
                             'temperature': 0, 'stream': False}).encode(),
            headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=600) as response: result = json.load(response)
        assert result['choices'] and result['usage']['completion_tokens'] >= 2, result
        text = result['choices'][0]['message'].get('content', '').replace('<think>', '').replace('</think>', '')
        assert any(char.isalpha() for char in text), result
        print('CPU completion passed:', result['choices'][0]['message'], flush=True)
        # Inject the memory reading while keeping the actual native child and cleanup path.
        server.probe = lambda: (1, 1)
        server.check_memory(); server.check_memory()
        assert server.process is None and server.unloaded
        time.sleep(3)
        assert subprocess.run(['kill', '-0', '--', str(-pid)], capture_output=True).returncode != 0
        print('Linux memory-pressure unloading and process-group cleanup passed.', flush=True)
    finally: server.stop()


if __name__ == '__main__': main()
