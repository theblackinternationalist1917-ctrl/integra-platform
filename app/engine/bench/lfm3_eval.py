"""Compare GGUF candidates through Integra's local provider and small-model pipeline.

Uses the existing agent_bench tasks/checks and small_suite fixtures. All vaults are
temporary; the verifier is the real local verifier. Does not alter app settings.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import subprocess
import struct
import sys
import tempfile
import time
import urllib.request
import wave
import io
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'src'), str(ROOT / 'bench')]
from agent_bench import Host, NOTES, TASKS, run_task
from integra_runtime import local_server, nli
from integra_runtime.config import RuntimeConfig
from integra_runtime.small_local import LocalSmallModel
from local_live import Watch, free_percent
from small_suite import GRADING, run_suite


class Fixed:
    def __init__(self, port):
        self.port, self.unloaded = port, None

    def ensure(self, path):
        return f'http://127.0.0.1:{self.port}/v1'

    def touch(self):
        pass

    def stop(self):
        pass


def media_checks(port, folder):
    """Independent server capability checks, not end-to-end Integra media support."""
    out = {}
    width, height = 384, 256
    pixels = bytearray()
    for y in range(height):
        pixels.append(0)
        for x in range(width):
            color = (255, 255, 255)
            if 32 <= x < 160 and 64 <= y < 192:
                color = (255, 0, 0)
            if 224 <= x < 352 and 64 <= y < 192:
                color = (0, 0, 255)
            pixels.extend(color)

    def chunk(name, payload):
        return struct.pack('>I', len(payload)) + name + payload + struct.pack('>I', zlib.crc32(name + payload))

    picture = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
               + chunk(b'IDAT', zlib.compress(bytes(pixels))) + chunk(b'IEND', b''))
    (folder / 'two-squares.png').write_bytes(picture)

    def request(name, messages, check):
        start = time.monotonic()
        try:
            body = json.dumps({'model': 'local', 'messages': messages, 'max_tokens': 180, 'temperature': 0}).encode()
            req = urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions', data=body,
                                         headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=120) as response:
                data = json.load(response)
            answer = data['choices'][0]['message'].get('content', '')
            out[name] = {'ok': bool(check(answer)), 'answer': answer, 'usage': data.get('usage')}
        except Exception as exc:
            out[name] = {'ok': False, 'error': str(exc)}
        out[name]['seconds'] = round(time.monotonic() - start, 2)

    request('image', [{'role': 'user', 'content': [
        {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + base64.b64encode(picture).decode()}},
        {'type': 'text', 'text': 'What color is the square on the left, and what color is the square on the right?'}]}],
        lambda a: 'red' in a.lower() and 'blue' in a.lower() and a.lower().index('red') < a.lower().index('blue'))
    try:
        aiff, wav = folder / 'spoken-fixture.aiff', folder / 'spoken-fixture.wav'
        subprocess.run(['say', '-o', str(aiff), 'The reading group meets on Thursday at seven in the library annex.'],
                       check=True, timeout=30)
        subprocess.run(['afconvert', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', str(aiff), str(wav)],
                       check=True, timeout=30)
        audio = {'type': 'input_audio', 'input_audio': {'data': base64.b64encode(wav.read_bytes()).decode(), 'format': 'wav'}}
        request('transcription', [{'role': 'system', 'content': 'Perform ASR in English.'},
                                 {'role': 'user', 'content': [audio]}],
                lambda a: all(word in a.lower() for word in ('thursday', 'library', 'annex'))
                and ('seven' in a.lower() or '7' in a))
        request('audio_question', [{'role': 'system', 'content': 'Respond in text.'},
                                   {'role': 'user', 'content': [audio, {'type': 'text', 'text': 'Where does the group meet?'}]}],
                lambda a: 'library' in a.lower() and 'annex' in a.lower())
    except Exception as exc:
        out['audio_setup'] = {'ok': False, 'error': str(exc)}
    start = time.monotonic()
    try:
        req = urllib.request.Request(f'http://127.0.0.1:{port}/tts',
                                     data=json.dumps({'input': 'The meeting starts at seven.', 'lang': 'en',
                                                      'voice': 'female', 'n_predict': 128, 'seed': 42}).encode(),
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=120) as response:
            spoken = response.read()
        (folder / 'omni-speech-output.wav').write_bytes(spoken)
        with wave.open(io.BytesIO(spoken)) as audio_file:
            duration = audio_file.getnframes() / audio_file.getframerate()
            rate = audio_file.getframerate()
        out['speech_output'] = {'ok': duration > .2, 'duration_s': round(duration, 2),
                                'rate': rate, 'bytes': len(spoken),
                                'seconds': round(time.monotonic() - start, 2),
                                'check': 'Valid nonempty WAV only; speech accuracy not established.'}
    except Exception as exc:
        out['speech_output'] = {'ok': False, 'error': str(exc), 'seconds': round(time.monotonic() - start, 2)}
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--model', type=Path, required=True)
    ap.add_argument('--server', type=Path, required=True)
    ap.add_argument('--label', required=True)
    ap.add_argument('--repeats', type=int, default=2)
    ap.add_argument('--pipeline', action='store_true')
    ap.add_argument('--pipeline-only', default='plan,problems,grade')
    ap.add_argument('--reasoning-off', '--omni', dest='reasoning_off', action='store_true',
                    help='Disable reasoning explicitly (required for Omni).')
    ap.add_argument('--mmproj', type=Path)
    ap.add_argument('--media', action='store_true')
    ap.add_argument('--ctx', type=int, default=16384)
    ap.add_argument('--batch', type=int)
    ap.add_argument('--cpu-projector', action='store_true')
    args = ap.parse_args()
    dest = ROOT / 'bench/results' / f'lfm3-{args.label}.json'
    dest.parent.mkdir(parents=True, exist_ok=True)
    free = free_percent()
    if free < 30:
        raise SystemExit(f'Only {free}% memory free; not starting model.')
    port = local_server.free_port()
    command = [str(args.server.resolve()), '-m', str(args.model.resolve()), '--host', '127.0.0.1',
               '--port', str(port), '-c', str(args.ctx), '-ngl', '99', '-fa', 'on',
               '-ctk', 'q8_0', '-ctv', 'q8_0', '--parallel', '1', '--jinja',
               *(['--reasoning', 'off'] if args.reasoning_off else ['--reasoning-budget', '0']),
               '--temp', '0.1', '--top-k', '50', '--repeat-penalty', '1.1', '--seed', '42']
    if args.mmproj:
        command += ['--mmproj', str(args.mmproj.resolve())]
    if args.batch:
        command += ['-b', str(args.batch), '-ub', str(args.batch)]
    if args.cpu_projector:
        command += ['--no-mmproj-offload']
    with args.model.open('rb') as model_file:
        digest = hashlib.file_digest(model_file, 'sha256').hexdigest()
    result = {'label': args.label, 'model': str(args.model.resolve()),
              'sha256': digest,
              'server': str(args.server.resolve()), 'command': command,
              'free_at_start': free, 'local_verifier_ready': nli.ready(),
              'agent': [], 'pipeline': {}, 'scope': 'Synthetic vaults; real local verifier; no shell tasks.'}
    logpath = ROOT / 'build/lfm3-eval' / f'{args.label}.log'
    logpath.parent.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    log = logpath.open('w')
    proc = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
    watch = Watch(proc)
    fixed = Fixed(port)
    previous = local_server._shared
    local_server._shared = fixed
    session = None

    def save():
        dest.write_text(json.dumps(result, indent=2, ensure_ascii=False))

    try:
        deadline = time.monotonic() + 120
        while True:
            if proc.poll() is not None:
                raise RuntimeError(f'Server exited {proc.returncode}; see {logpath}')
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=2) as reply:
                    if reply.status == 200:
                        break
            except Exception:
                if time.monotonic() > deadline:
                    raise TimeoutError('Model failed to become ready in 120 seconds')
                time.sleep(.5)
        result['load_s'] = round(time.monotonic() - started, 2)
        print(f'Loaded {args.label} in {result["load_s"]}s; local verifier ready={nli.ready()}', flush=True)
        if args.media:
            result['media'] = media_checks(port, ROOT / 'build/lfm3-eval')
            save()
            print(json.dumps(result['media']), flush=True)
            if watch.tripped:
                raise RuntimeError('Memory guard stopped model during media checks')
        cfg = RuntimeConfig(provider='local', model='local', local_model_path=str(args.model.resolve()),
                            verifier='local', turn_timeout=150, timeout=120, max_output_tokens=2048,
                            meaning_search=False)
        for rep in range(args.repeats):
            with tempfile.TemporaryDirectory(prefix='integra-lfm3-') as tmp:
                root = Path(tmp)
                for name, text in NOTES.items():
                    (root / name).write_text(text)
                host = Host(root)
                for task in TASKS:
                    if task[2]:
                        continue
                    if task[0] != 'follow-up' and session:
                        session.close()
                        session = None
                    session, row = run_task(task, cfg, session, host, root)
                    row['repeat'] = rep
                    result['agent'].append(row)
                    save()
                    print(json.dumps({k: v for k, v in row.items() if k not in ('answer', 'trail')}), flush=True)
                    if task[0] != 'multi-note':
                        session.close()
                        session = None
                    if watch.tripped:
                        raise RuntimeError('Memory guard stopped model')
        if args.pipeline:
            result['pipeline'] = run_suite(LocalSmallModel(str(args.model), server=fixed, window=4096),
                                            only=set(args.pipeline_only.split(',')))
            g = result['pipeline'].get('grade', {})
            if g.get('ok'):
                got = g['value']['results']
                result['grading_correct'] = sum(r['correct'] == GRADING[i][2] for i, r in enumerate(got))
                result['grading_expected_count'] = len(GRADING)
                result['grading_returned_count'] = len(got)
    except Exception as exc:
        result['error'] = f'{type(exc).__name__}: {exc}'
        print(result['error'], flush=True)
    finally:
        if session:
            session.close()
        local_server._shared = previous
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        log.close()
        result.update(peak_bytes=watch.peak, lowest_free_percent=watch.lowest,
                      memory_guard_tripped=watch.tripped,
                      elapsed_s=round(time.monotonic() - started, 2))
        save()
        print(f'Saved {dest}; passed {sum(r["ok"] for r in result["agent"])}/{len(result["agent"])}; '
              f'peak {watch.peak / 2**30:.2f} GiB; minimum free {watch.lowest}%', flush=True)


if __name__ == '__main__':
    main()
