#!/usr/bin/env python3
"""Build a pinned CPU-only speech runtime and stage its public assets for this host."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import urllib.request

SOURCE = 'a8d002cfd879315632a579e73f0148d06959de36'  # whisper.cpp v1.7.6
MODEL_REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1'
MODEL_SHA256 = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
ROOT = Path(__file__).resolve().parents[1]


def run(*args, **kwargs):
    subprocess.run([str(a) for a in args], check=True, **kwargs)


def stage(work, system, arch):
    source = work / 'whisper.cpp'
    if not source.exists():
        run('git', 'init', source)
        run('git', '-C', source, 'remote', 'add', 'origin', 'https://github.com/ggml-org/whisper.cpp.git')
        run('git', '-C', source, 'fetch', '--depth', '1', 'origin', SOURCE)
        run('git', '-C', source, 'checkout', '--detach', 'FETCH_HEAD')
    revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
    if revision != SOURCE:
        raise SystemExit('Speech source revision does not match the pinned commit')
    build = work / 'build'
    options = ['-DBUILD_SHARED_LIBS=OFF', '-DGGML_METAL=OFF', '-DGGML_NATIVE=OFF',
               '-DGGML_OPENMP=OFF', '-DWHISPER_BUILD_TESTS=OFF', '-DCMAKE_BUILD_TYPE=Release']
    if system == 'win32':
        options += ['-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded']
    run('cmake', '-S', source, '-B', build, *options)
    run('cmake', '--build', build, '--config', 'Release', '--target', 'whisper-cli', '-j', '4')
    filename = 'whisper-cli.exe' if system == 'win32' else 'whisper-cli'
    candidates = [build / 'bin' / 'Release' / filename, build / 'bin' / filename]
    binary = next((p for p in candidates if p.is_file()), None)
    if binary is None:
        raise SystemExit('Speech build produced no executable')
    destination = ROOT / 'vendor' / 'speech' / f'{system}-{arch}'
    destination.mkdir(parents=True, exist_ok=True)
    model = destination / 'model.bin'
    if not model.exists() or hashlib.sha256(model.read_bytes()).hexdigest() != MODEL_SHA256:
        temporary = destination / 'model.download'
        try:
            url = f'https://huggingface.co/ggerganov/whisper.cpp/resolve/{MODEL_REVISION}/ggml-base.bin'
            with urllib.request.urlopen(url, timeout=120) as response, temporary.open('wb') as output:
                shutil.copyfileobj(response, output)
            if hashlib.sha256(temporary.read_bytes()).hexdigest() != MODEL_SHA256:
                raise SystemExit('Speech model checksum mismatch')
            temporary.replace(model)
        finally:
            temporary.unlink(missing_ok=True)
    shutil.copy2(binary, destination / filename)
    notice = (source / 'LICENSE').read_text()
    (destination / 'THIRD_PARTY_NOTICES.md').write_text(
        f'whisper.cpp v1.7.6, commit {SOURCE}. CPU-only static build.\n\n{notice}\n\n'
        f'OpenAI Whisper base model (MIT), converted by ggerganov/whisper.cpp.\n'
        f'Model revision {MODEL_REVISION}, SHA256 {MODEL_SHA256}.\n', encoding='utf-8')
    files = [filename, 'model.bin', 'THIRD_PARTY_NOTICES.md']
    manifest = {'platform': system, 'arch': arch, 'source': SOURCE, 'model_revision': MODEL_REVISION,
                'files': {name: hashlib.sha256((destination / name).read_bytes()).hexdigest() for name in files}}
    (destination / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(destination)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=Path)
    args = parser.parse_args()
    system = {'Darwin': 'darwin', 'Windows': 'win32', 'Linux': 'linux'}[platform.system()]
    machine = platform.machine().lower()
    arch = 'arm64' if machine in ('arm64', 'aarch64') else 'x64' if machine in ('x86_64', 'amd64') else None
    if arch is None:
        raise SystemExit('Unsupported speech architecture')
    if args.work:
        args.work.mkdir(parents=True, exist_ok=True)
        stage(args.work, system, arch)
    else:
        with tempfile.TemporaryDirectory(prefix='integra-speech-build-') as folder:
            stage(Path(folder), system, arch)
