#!/usr/bin/env python3
"""llama.cpp's server for local models (integra_runtime/local_server.py), from its official release.

    python ops/fetch_llama.py            # into build/llama/<arm64|x86_64>/
    python ops/fetch_llama.py --windows  # the Windows CPU build, into build/llama/x86_64/

Pinned to one release and checked against the SHA-256 GitHub publishes for it. Only `llama-server`,
the libraries it links (followed through @rpath), and llama.cpp's licence are kept: about 24 MB
unpacked for each kind of Mac, from an 11 MB download.
ops/package_runtime.py copies both folders beside the engine and signs them.

On Windows the official CPU build is used the same way: `llama-server.exe` and the DLLs beside it
(the ggml CPU backends, one per instruction set, chosen at run time — no GPU), and the licence.
"""
from __future__ import annotations
import hashlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

RELEASE = 'b11160'
ASSETS = {   # arch → (file, sha256), from https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/b11160
    'arm64': ('llama-b11160-bin-macos-arm64.tar.gz', '5679b3e952772a9f9a39f9d42d7f0eb3d4c424103fe56f5516507583a0c6e3fa'),
    'x86_64': ('llama-b11160-bin-macos-x64.tar.gz', '8c9029bb2491c9c39a497bbd3499d38df0b1c134006bc0e3ec6b5b37319955c8'),
}
WINDOWS = {  # from the same release's API listing (asset digests)
    'x86_64': ('llama-b11160-bin-win-cpu-x64.zip', 'b144d125972c57eb30062524269b31bf981dfb81d36fad6a1494e18814a06acc'),
}
ROOT = Path(__file__).resolve().parents[1]


def linked(binary: Path) -> list[str]:
    """The @rpath libraries a binary links, by file name."""
    out = subprocess.run(['otool', '-L', str(binary)], capture_output=True, text=True, check=True).stdout
    return [line.split()[0].split('/')[-1] for line in out.splitlines()[1:] if line.strip().startswith('@rpath/')]


def fetch(arch: str, dest: Path) -> list[str]:
    name, digest = ASSETS[arch]
    url = f'https://github.com/ggml-org/llama.cpp/releases/download/{RELEASE}/{name}'
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / name
        with urllib.request.urlopen(url, timeout=120) as response, open(archive, 'wb') as out:
            shutil.copyfileobj(response, out)
        got = hashlib.sha256(archive.read_bytes()).hexdigest()
        if got != digest: raise SystemExit(f'{name}: checksum {got} is not the pinned {digest}')
        with tarfile.open(archive) as tar: tar.extractall(tmp, filter='data')
        found = {p.name: p for p in Path(tmp).rglob('*') if p.is_file() or p.is_symlink()}
        if 'llama-server' not in found: raise SystemExit(f'{name} has no llama-server')
        if dest.exists(): shutil.rmtree(dest)
        dest.mkdir(parents=True)
        keep, queue = set(), ['llama-server']
        while queue:
            item = queue.pop()
            if item in keep: continue
            keep.add(item)
            source = found.get(item)
            if source is None: raise SystemExit(f'{name}: {item} is linked but not in the release')
            shutil.copy2(source.resolve(), dest / item)               # symlinked names become real files
            queue += linked(dest / item)
        for licence in ('LICENSE', 'LICENSE.txt'):
            if licence in found: shutil.copy2(found[licence], dest / 'LICENSE'); break
        return sorted(keep)


def fetch_windows(arch: str, dest: Path) -> list[str]:
    name, digest = WINDOWS[arch]
    url = f'https://github.com/ggml-org/llama.cpp/releases/download/{RELEASE}/{name}'
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / name
        with urllib.request.urlopen(url, timeout=120) as response, open(archive, 'wb') as out:
            shutil.copyfileobj(response, out)
        got = hashlib.sha256(archive.read_bytes()).hexdigest()
        if got != digest: raise SystemExit(f'{name}: checksum {got} is not the pinned {digest}')
        with zipfile.ZipFile(archive) as z:
            members = {Path(m).name: m for m in z.namelist() if not m.endswith('/')}
            if 'llama-server.exe' not in members: raise SystemExit(f'{name} has no llama-server.exe')
            if dest.exists(): shutil.rmtree(dest)
            dest.mkdir(parents=True)
            keep = sorted(n for n in members if n == 'llama-server.exe' or n.lower().endswith('.dll'))
            for item in keep:
                (dest / item).write_bytes(z.read(members[item]))
            for licence in ('LICENSE', 'LICENSE.txt', 'LICENSE.md'):
                if licence in members: (dest / 'LICENSE').write_bytes(z.read(members[licence])); break
            else:   # the Windows zips carry no licence file: the release's own, from its tag
                src = f'https://raw.githubusercontent.com/ggml-org/llama.cpp/{RELEASE}/LICENSE'
                with urllib.request.urlopen(src, timeout=60) as response: (dest / 'LICENSE').write_bytes(response.read())
        return keep


def main():
    if '--windows' in sys.argv[1:]:
        for arch in WINDOWS:
            kept = fetch_windows(arch, ROOT / 'build' / 'llama' / arch)
            size = sum(f.stat().st_size for f in (ROOT / 'build' / 'llama' / arch).iterdir())
            print(f'windows {arch}: {len(kept)} files, {size / 2**20:.1f} MB')
        return
    for arch in ASSETS:
        kept = fetch(arch, ROOT / 'build' / 'llama' / arch)
        size = sum(f.stat().st_size for f in (ROOT / 'build' / 'llama' / arch).iterdir())
        print(f'{arch}: {len(kept)} files, {size / 2**20:.1f} MB')


if __name__ == '__main__':
    main()
