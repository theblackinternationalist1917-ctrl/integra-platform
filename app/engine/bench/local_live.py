#!/usr/bin/env python3
"""A small local model (llama.cpp) doing Apple Intelligence's jobs, the way Integra would use one:
as an OpenAI-compatible local provider, through the ordinary one-request paths (goals.py, and a
build turn with tools for Auto). Same material and requests as bench/apple_live.py.

    .venv/bin/python bench/local_live.py --model PATH.gguf [--label NAME] [--ctx 12288] [--jinja] [--suite]

Memory comes first on an 8 GB Mac (a 4.4 GB model once forced a hard reset): the server runs with
a quantised KV cache, one model at a time, and a guard stops it if free memory falls under 12%.
Problem sets are judged with Apple Intelligence's own checks (quote in the material, key said by
its quote, no negative questions) so the two are compared on the same terms. Results, with every
output for reading, go to bench/results/local-live-<label>.json.
"""
import argparse
import json
import re
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

HARNESS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARNESS / 'src'))
sys.path.insert(0, str(HARNESS / 'bench'))
from apple_live import MATERIAL, Vault                                                 # noqa: E402
from integra_runtime import goals, goals_apple                                         # noqa: E402
from integra_runtime.config import RuntimeConfig                                       # noqa: E402
from integra_runtime.demo import DemoJudgments                                         # noqa: E402
from integra_runtime.engine import Session                                             # noqa: E402
from integra_runtime.providers import OpenAICompatibleProvider                         # noqa: E402

SERVER = Path.home() / 'Library/Application Support/Integra/verifier/llama-b11160/llama-server'
BUILD = ('This vault is new and empty. Build it for the purpose below: create every folder and file it describes. Call '
         'propose_edit once per file, with a path such as "Folder/Note.md" (folders are made from the paths), and make all '
         'the calls; every file is written when you finish. Include an index note that links the others with [[wikilinks]]. '
         'Give every file real starting content, not placeholders. Create the files rather than describing them.\n\nPurpose: ')
FLOOR = 12        # percent of memory free below which the model is stopped
CEILING = 2.5 * 2**30   # the most the model may hold: this Mac's rule since a 4.4 GB model forced a hard reset


def wired_bytes():
    """Memory the system has locked in place. Metal keeps a model's weights here, outside the
    process's own resident size, so the guard counts the rise in it too."""
    out = subprocess.run(['vm_stat'], capture_output=True, text=True).stdout
    page = int(re.search(r'page size of (\d+)', out)[1])
    return int(re.search(r'Pages wired down:\s+(\d+)', out)[1]) * page


def free_percent():
    out = subprocess.run(['memory_pressure'], capture_output=True, text=True).stdout
    return int(re.search(r'free percentage: (\d+)%', out)[1])


class Watch:
    """The server's peak resident memory, and the guard that stops it when the Mac runs short or
    the model grows past CEILING."""
    def __init__(self, process):
        self.process, self.peak, self.lowest, self.tripped = process, 0, 100, False
        self.baseline = wired_bytes()
        self.start_free = free_percent()
        threading.Thread(target=self.run, daemon=True).start()
    def run(self):
        while self.process.poll() is None:
            rss = subprocess.run(['ps', '-o', 'rss=', '-p', str(self.process.pid)], capture_output=True, text=True).stdout.strip()
            # The model's footprint: its resident memory or what it has had the system wire (Metal
            # buffers), whichever is larger. Resident size alone read 0.07 GB for a model holding
            # 2.5 GB wired; their sum counts mapped weights twice (read 3.29 GB for a 1.6 GB model).
            held = max(int(rss) * 1024 if rss else 0, wired_bytes() - self.baseline)
            self.peak = max(self.peak, held)
            free = free_percent()
            self.lowest = min(self.lowest, free)
            if free < FLOOR or self.peak > CEILING:
                self.tripped = True
                self.process.kill()
                why = f'{free}% of memory free' if free < FLOOR else f'the model held {self.peak / 2**30:.2f} GB'
                print(f'!! memory guard: {why}, model stopped', flush=True)
                return
            time.sleep(.5)


def timed(label, fn, out):
    print(f'-- {label}', flush=True)
    start = time.monotonic()
    try:
        out[label] = {'ok': True, 'value': fn()}
    except Exception as exc:
        out[label] = {'ok': False, 'error': f'{type(exc).__name__}: {str(exc)[:400]}'}
    out[label]['seconds'] = round(time.monotonic() - start, 1)
    print(f'   {"ok" if out[label]["ok"] else "FAILED: " + out[label]["error"]} in {out[label]["seconds"]} s', flush=True)


def judge(problems, material=MATERIAL):
    """Each question under Apple Intelligence's checks, and why it would have been refused."""
    corpus = goals.squash(material)
    sentences = [x.strip() for x in re.split(r'(?<=[.!?])\s+|\n+', material) if len(x.strip()) > 15]
    rows = []
    for p in problems:
        p = dict(p)
        why = []
        if goals_apple.NEGATIVE.search(p.get('prompt', '')): why.append('negative')
        if p['type'] == 'choice' and not goals_apple.ground(p, sentences): why.append('key not in material')
        if p['type'] != 'choice' and p.get('source_quote') and goals.squash(p['source_quote']) not in corpus: why.append('quote not in material')
        key = p['choices'][p['answer']] if p['type'] == 'choice' else p.get('answer')
        rows.append({'type': p['type'], 'prompt': p['prompt'], 'key': key, 'passes': not why, 'why': why})
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', required=True, type=Path)
    parser.add_argument('--label', default=None)
    parser.add_argument('--ctx', type=int, default=12288)
    parser.add_argument('--jinja', action='store_true', help='the model’s own chat template (needed for tool calls)')
    parser.add_argument('--only', default='plan,problems,grade,build')
    parser.add_argument('--suite', action='store_true', help='three subjects and twelve grading cases (bench/small_suite.py)')
    args = parser.parse_args()
    label = args.label or args.model.stem
    free = free_percent()
    if free < 30: sys.exit(f'Only {free}% of memory is free; close some apps first.')
    port = 18089
    log = open(HARNESS / 'build' / f'llama-{label}.log', 'w')
    command = [str(SERVER), '-m', str(args.model), '--port', str(port), '-c', str(args.ctx), '-ngl', '99',
               '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '--parallel', '1',
               *(['--jinja', '--reasoning-budget', '0'] if args.jinja else [])]
    server = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    watch = Watch(server)
    out = {'model': args.model.name, 'ctx': args.ctx, 'free_at_start': free}
    try:
        for _ in range(120):
            try:
                if urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=2).status == 200: break
            except Exception: time.sleep(1)
            if server.poll() is not None: sys.exit('the model server stopped while loading; see ' + log.name)
        class Provider(OpenAICompatibleProvider):
            # Qwen 3.5's chat template refuses a system message after the first (the assistant sends
            # its retrieved evidence as one): here it is folded into a user turn, same content.
            def payload(self, messages, tools=None):
                body = super().payload(messages, tools)
                body['messages'] = [m if m['role'] != 'system' or i == 0 else {**m, 'role': 'user', 'content': '[Context]\n' + str(m['content'])}
                                    for i, m in enumerate(body['messages'])]
                return body
        provider = Provider(model='local', api_key='local', base_url=f'http://127.0.0.1:{port}/v1', timeout=900, max_tokens=4096)
        only = set() if args.suite else set(args.only.split(','))
        sources = [{'name': 'Enzymes', 'text': MATERIAL}]
        said = []
        if 'plan' in only: timed('plan', lambda: goals.run('goals.plan', {'request': 'Understand how enzymes work well enough to pass my biology exam',
                                                      'horizon_days': 28, 'problem_sets': True, 'sources': sources}, provider, said.append), out)
        provider.max_tokens = 4096
        if 'problems' in only: timed('problems', lambda: goals.run('goals.problems', {'goal': {'title': 'Enzyme kinetics and inhibition'}, 'count': 6,
                                                              'types': ['choice', 'numeric'], 'sources': sources}, provider, said.append), out)
        if 'problems' in out and out['problems']['ok']: out['problems']['judged'] = judge(out['problems']['value']['problems'])
        provider.max_tokens = 4096
        if 'grade' in only: timed('grade', lambda: goals.run('goals.grade', {'items': [
            {'prompt': 'Why does heating an enzyme above 40 °C stop it working?', 'rubric': 'The active site changes shape (denaturation)',
             'answer': 'Heat denatures it: the active site loses its shape.', 'response': 'the heat changes the shape of the active site so the substrate no longer fits'},
            {'prompt': 'Why does heating an enzyme above 40 °C stop it working?', 'rubric': 'The active site changes shape (denaturation)',
             'answer': 'Heat denatures it: the active site loses its shape.', 'response': 'because the enzyme gets used up in the reaction'}]}, provider, said.append), out)

        class Host(Vault):
            def __call__(self, name, args, cancel):
                return [] if name == 'vault.search' else super().__call__(name, args, cancel)
        events, vault = [], Host()
        config = RuntimeConfig(provider='openai-compatible', base_url=f'http://127.0.0.1:{port}/v1', model='local',
                               turn_timeout=900, max_output_tokens=4096)
        session = Session('local', 'vault', config, vault, events.append, judge_factory=DemoJudgments, demo=True,
                          provider_factory=lambda c, **kw: provider)
        def build():
            session.lock.acquire()
            session.prepare('t')
            session.run('t', BUILD + 'Revising for my biology exam: enzymes, digestion and cell respiration', {})
            for ident in list(session.proposals): session.accept(ident)
            return {'files': vault.files, 'errors': [e['message'] for e in events if e['type'] == 'error'],
                    'answer': next((e['text'] for e in events if e['type'] == 'answer'), None)}
        if 'build' in only: timed('build', build, out)
        if args.suite:
            def suite_build(request):
                # A fresh session and vault per subject: one session's turn count would carry over.
                events, vault = [], Host()
                fresh = Session('local', 'vault', config, vault, events.append, judge_factory=DemoJudgments, demo=True,
                                provider_factory=lambda c, **kw: provider)
                try:
                    fresh.lock.acquire()
                    fresh.prepare('t')
                    fresh.run('t', BUILD + request, {})
                    for ident in list(fresh.proposals): fresh.accept(ident)
                    return {'files': dict(vault.files), 'errors': [e['message'] for e in events if e['type'] == 'error'],
                            'answer': next((e['text'] for e in events if e['type'] == 'answer'), None)}
                finally:
                    fresh.close()
            from small_suite import run_regular
            out.update(run_regular(provider, suite_build, judge))
        session.close()
    finally:
        server.kill()
        out['peak_bytes'] = watch.peak
        out['lowest_free_percent'] = watch.lowest
        out['memory_guard_tripped'] = watch.tripped
        path = HARNESS / 'bench' / 'results' / f'local-live-{label}.json'
        path.write_text(json.dumps(out, indent=1, ensure_ascii=False))
        print(f'peak {watch.peak / 2**30:.2f} GB, lowest free {watch.lowest}%, guard {"TRIPPED" if watch.tripped else "not needed"}')
        print(path)


if __name__ == '__main__':
    main()
