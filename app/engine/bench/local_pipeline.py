#!/usr/bin/env python3
"""A small local model through Apple Intelligence's own pipeline (goals_apple.py, build_apple.py),
so the two are compared like for like: same small steps, same shapes, same answer checks.

    .venv/bin/python bench/local_pipeline.py --model PATH.gguf [--label NAME] [--window 4096] [--jinja] [--suite]

Integra's own adapter (small_local.LocalSmallModel) gives llama.cpp's server the interface of
Apple's helper: token counts from the model's own tokenizer, replies held to a shape by llama.cpp's
JSON-schema decoding, and a window. The window defaults to Apple's 4,096 tokens, as in Integra, so
only the model differs; a larger one shows what more room buys.
Results go to bench/results/local-pipeline-<label>.json.
"""
import argparse
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HARNESS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARNESS / 'src'))
sys.path.insert(0, str(HARNESS / 'bench'))
from apple_live import run_jobs                                   # noqa: E402
from local_live import SERVER, Watch, free_percent                # noqa: E402
from integra_runtime.small_local import LocalSmallModel             # noqa: E402


class Fixed:
    """The bench's own llama-server, in local_server.LocalServer's place: the adapter is Integra's."""
    def __init__(self, port): self.port, self.unloaded = port, None
    def ensure(self, path): return f'http://127.0.0.1:{self.port}/v1'
    def touch(self): pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', required=True, type=Path)
    parser.add_argument('--label', default=None)
    parser.add_argument('--window', type=int, default=4096, help='the pipeline’s window; 4096 is Apple Intelligence’s')
    parser.add_argument('--jinja', action='store_true')
    parser.add_argument('--only', default='plan,problems,grade,build')
    parser.add_argument('--suite', action='store_true', help='three subjects and twelve grading cases (bench/small_suite.py)')
    args = parser.parse_args()
    label = args.label or f'{args.model.stem}-{args.window}'
    free = free_percent()
    if free < 30: sys.exit(f'Only {free}% of memory is free; close some apps first.')
    port = 18090
    log = open(HARNESS / 'build' / f'llama-pipeline-{label}.log', 'w')
    server = subprocess.Popen([str(SERVER), '-m', str(args.model), '--port', str(port), '-c', str(args.window + 512), '-ngl', '99',
                               '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '--parallel', '1',
                               *(['--jinja', '--reasoning-budget', '0'] if args.jinja else [])],
                              stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    watch = Watch(server)
    out = {'model': args.model.name, 'window': args.window, 'free_at_start': free}
    try:
        for _ in range(120):
            try:
                if urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=2).status == 200: break
            except Exception: time.sleep(1)
            if server.poll() is not None: sys.exit('the model server stopped while loading; see ' + log.name)
        jobs = __import__('small_suite').run_suite if args.suite else run_jobs
        out.update(jobs(LocalSmallModel(args.model, server=Fixed(port), window=args.window), set(args.only.split(','))))
    finally:
        server.kill()
        out.update(peak_bytes=watch.peak, lowest_free_percent=watch.lowest, memory_guard_tripped=watch.tripped,
                   free_drop_points=watch.start_free - watch.lowest)
        path = HARNESS / 'bench' / 'results' / f'local-pipeline-{label}.json'
        path.write_text(json.dumps(out, indent=1, ensure_ascii=False))
        print(f'peak {watch.peak / 2**30:.2f} GB, free memory {watch.start_free}% -> {watch.lowest}%, guard {"TRIPPED" if watch.tripped else "not needed"}')
        print(path)


if __name__ == '__main__':
    main()
