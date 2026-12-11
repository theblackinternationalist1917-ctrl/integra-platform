#!/usr/bin/env python3
"""Build the shared engine artifact for either independently shipped Integra product.

    python ops/package_runtime.py                                   # universal2, signed locally
    python ops/package_runtime.py --identity "Developer ID Application: …"   # release
    python ops/package_runtime.py --platform windows --output dist/windows  # on Windows x64

**Universal2 by default.** The engine is built in its own virtual environment from a universal2
Python, so both Apple silicon and Intel slices are collected. A dependency that publishes only
per-architecture wheels (msgspec, today) is fused: the other architecture's wheel of the *same*
version is downloaded and `lipo` joins the two. `--arch native` builds for this machine only.

**Signed with one identity for every copy.** The executable is signed with the identifier
`ai.integra.engine` and the hardened runtime, and every bundled library with the same identity, so
the GUI's and the TUI's copies are one program to the Keychain once they carry a Developer ID
signature (see docs/RUNTIME_V2.md). The default identity `-` signs locally, for testing: macOS
will not open such a build on another Mac, and notarization needs a Developer ID.

**Carries its models.** The local verifier's model and the search model are copied into
`models/` beside the executable, so no install downloads them. They come from `--models`, or from
a cache in build/runtime/models that the engine's own `prepare()` fills from the pinned upstream
files the first time. The built engine is then asked whether it sees both.

Ship the whole `integra-engine` directory beside either product, never just its executable.

**Windows** (`--platform windows`, run on Windows x64): a fresh virtual environment in
build/runtime-windows with the engine and pinned PyInstaller, frozen to `integra-engine.exe`
(onedir, console subsystem — the GUI starts it without a window). The same models, versions.json
and notices; llama.cpp's official Windows CPU build in `llama/x86_64/` (ops/fetch_llama.py
--windows). Unsigned: Authenticode signing is a release step for whoever holds a certificate.
"""
from __future__ import annotations
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile
import hashlib

IDENTIFIER = 'ai.integra.engine'
#: The two models the engine carries, and the files of each that it reads (nli.py, embed.py).
MODELS = {'nli': ('weights.npz', 'spm.model'), 'arctic-xs': ('weights.npz', 'vocab.txt')}
ARCHS = {'universal2': {'x86_64', 'arm64'}}
#: The wheel platform tag for each architecture a fused module may lack.
#: macOS 14 for Intel: numpy's x86_64 wheels before that link OpenBLAS, whose dylib the fused
#: slice would then be missing. Both slices request macOS 14 wheels so NumPy uses
#: Accelerate on either build host instead of introducing an unbundled OpenBLAS.
WHEEL_PLATFORM = {'x86_64': 'macosx_14_0_x86_64', 'arm64': 'macosx_14_0_arm64'}


def run(*argv, **kwargs):
    return subprocess.run([str(a) for a in argv], check=True, **kwargs)


def archs(path: Path) -> set[str]:
    out = subprocess.run(['lipo', '-archs', str(path)], capture_output=True, text=True)
    return set(out.stdout.split()) if out.returncode == 0 else set()


def build_env(root: Path, work: Path) -> Path:
    """A throwaway environment with the engine's dependencies and PyInstaller, never the dev .venv."""
    if archs(Path(sys.executable).resolve()) != ARCHS['universal2']:
        raise SystemExit('A universal2 build needs a universal2 Python (the python.org installer ships one)')
    env = work / 'venv-universal2'
    if env.exists():
        shutil.rmtree(env)
    run(sys.executable, '-m', 'venv', env)
    python = env / 'bin' / 'python'
    import PyInstaller
    run(python, '-m', 'pip', 'install', '--quiet', str(root), f'pyinstaller=={PyInstaller.__version__}')
    return python


def fuse(python: Path, work: Path) -> list[str]:
    """Give every single-architecture native module in the environment its missing slice."""
    probe = ('import importlib.metadata as m, json, sys\n'
             'rows = []\n'
             'for d in m.distributions():\n'
             '    for f in d.files or []:\n'
             '        if str(f).endswith((".so", ".dylib")): rows.append([d.metadata["Name"], d.version, str(d.locate_file(f))])\n'
             'print(json.dumps(rows))')
    rows = json.loads(subprocess.run([str(python), '-c', probe], capture_output=True, text=True, check=True).stdout)
    tag = subprocess.run([str(python), '-c', 'import sys;print(f"{sys.version_info.major}{sys.version_info.minor}")'],
                         capture_output=True, text=True, check=True).stdout.strip()
    fused = []
    for name, version, file in rows:
        missing = ARCHS['universal2'] - archs(Path(file))
        if not missing or not archs(Path(file)):
            continue
        for arch in sorted(missing):
            with tempfile.TemporaryDirectory(dir=work) as tmp:
                run(python, '-m', 'pip', 'download', '--quiet', '--no-deps', '--only-binary=:all:',
                    '--platform', WHEEL_PLATFORM[arch], '--python-version', tag, '--implementation', 'cp',
                    '--abi', f'cp{tag}', '--dest', tmp, f'{name}=={version}')
                wheel = next(Path(tmp).glob('*.whl'))
                site = next(p for p in Path(file).parents if p.name == 'site-packages')
                relative = Path(file).relative_to(site)
                with zipfile.ZipFile(wheel) as archive:
                    other = Path(archive.extract(str(relative), tmp))
                if archs(other) != {arch}:
                    raise SystemExit(f'{wheel.name} does not contain an {arch} build of {relative}')
                run('lipo', '-create', file, other, '-output', file)
        fused.append(f'{name} {version}: {Path(file).name}')
    return fused


def unresolved_links(engine: Path) -> list[str]:
    """Every @rpath/@loader_path library a bundled binary names, for each slice, that no file in
    the bundle satisfies — the failure that only shows on the other architecture's Mac."""
    names = {p.name for p in engine.rglob('*') if p.is_file()}
    missing = []
    for binary in [p for p in engine.rglob('*') if p.is_file() and archs(p)]:
        for arch in sorted(archs(binary)):
            out = subprocess.run(['otool', '-arch', arch, '-L', str(binary)], capture_output=True, text=True).stdout
            own = subprocess.run(['otool', '-arch', arch, '-D', str(binary)], capture_output=True, text=True).stdout.splitlines()[1:]
            for line in out.splitlines()[1:]:
                target = line.strip().split(' (')[0]
                if target in own:          # a library's own install name, not a dependency
                    continue
                if target.startswith(('@rpath/', '@loader_path/')) and Path(target).name not in names:
                    missing.append(f'{binary.relative_to(engine)} [{arch}] -> {target}')
    return missing


def bundle_models(root: Path, work: Path, engine: Path, source: Path | None, *, python=None) -> list[str]:
    """Copy both models into `models/` beside the executable; returns a line per file."""
    cache = source or work / 'models'
    if not all((cache / m / f).exists() for m, files in MODELS.items() for f in files):
        if source:
            raise SystemExit(f'--models needs nli/ and arctic-xs/ with: {MODELS}')
        # The engine's own download: pinned revisions, checked against pinned checksums.
        env = {**os.environ, 'PYTHONPATH': str(root / 'src'),
               'INTEGRA_VERIFIER_DIR': str(cache), 'INTEGRA_SEARCH_DIR': str(cache)}
        env.pop('INTEGRA_MODELS_DIR', None)
        run(python or sys.executable, '-c', 'from integra_runtime import nli, embed; nli.prepare(print); embed.prepare(print)',
            env=env, cwd=root)
    sys.path.insert(0, str(root / 'src'))
    from integra_runtime import embed, nli
    pinned = {('nli', 'spm.model'): nli.FILES['spm.model'], ('arctic-xs', 'vocab.txt'): embed.FILES['vocab.txt']}
    lines = []
    for model, files in MODELS.items():
        (engine / 'models' / model).mkdir(parents=True, exist_ok=True)
        for name in files:
            shutil.copyfile(cache / model / name, engine / 'models' / model / name)
            digest = hashlib.sha256((engine / 'models' / model / name).read_bytes()).hexdigest()
            if (model, name) in pinned and digest != pinned[model, name]:
                raise SystemExit(f'{model}/{name} does not match its pinned upstream checksum')
            lines.append(f'{model}/{name} {digest[:16]}')
    return lines


def models_seen(engine: Path) -> dict:
    """Ask the built engine itself whether it finds both bundled models."""
    env = {k: v for k, v in os.environ.items() if not k.startswith('INTEGRA_')}
    with tempfile.TemporaryDirectory() as home:           # no downloaded copy can stand in
        env.update(INTEGRA_VERIFIER_DIR=home, INTEGRA_SEARCH_DIR=home)
        asks = ''.join(json.dumps({'v': 2, 'id': op, 'op': op}) + '\n' for op in ('verifier.status', 'search.status'))
        exe = engine / ('integra-engine.exe' if sys.platform == 'win32' else 'integra-engine')
        out = subprocess.run([str(exe)], input=asks, capture_output=True, text=True,
                             env=env, timeout=120).stdout
    replies = [json.loads(line) for line in out.splitlines() if line.startswith('{')]
    return {r['id']: r.get('result') for r in replies if r.get('type') == 'response'}


def sign(path: Path, identity: str, entitlements: Path, identifier: str | None = None) -> None:
    argv = ['codesign', '--force', '--sign', identity, '--options', 'runtime']
    if identifier:
        argv += ['--identifier', identifier, '--entitlements', str(entitlements)]
    if identity != '-':
        argv.append('--timestamp')           # notarization requires a secure timestamp
    run(*argv, path)


def build_apple_helper(root: Path, engine: Path, identity: str) -> str:
    """integra-apple (ops/apple/IntegraApple.swift) beside the engine: Apple Intelligence's on-device
    model, for Apple silicon only — the only Macs that have it. Without Swift, the engine is built
    without it and says Apple Intelligence is unavailable."""
    swiftc = shutil.which('swiftc')
    if not swiftc:
        return 'skipped: no swiftc (install the Xcode command line tools)'
    helper = engine / 'integra-apple'
    run(swiftc, '-O', '-parse-as-library', '-target', 'arm64-apple-macos26.4',
        root / 'ops' / 'apple' / 'IntegraApple.swift', '-o', helper)
    argv = ['codesign', '--force', '--sign', identity, '--options', 'runtime', '--identifier', 'ai.integra.apple']
    run(*argv, *(['--timestamp'] if identity != '-' else []), helper)
    return str(helper.relative_to(engine))


def bundle_llama(root: Path, engine: Path, identity: str, entitlements: Path) -> list[str]:
    """llama.cpp's server for downloaded local models (local_server.py), both kinds of Mac, beside
    the engine in llama/<arch>/: fetched pinned (ops/fetch_llama.py), then every file signed, the
    server last and with the engine's entitlements (a local build's libraries have no Team ID)."""
    source = root / 'build' / 'llama'
    if not all((source / arch / 'llama-server').is_file() for arch in ('arm64', 'x86_64')):
        run(sys.executable, root / 'ops' / 'fetch_llama.py', cwd=root)
    lines = []
    for arch in ('arm64', 'x86_64'):
        dest = engine / 'llama' / arch
        shutil.copytree(source / arch, dest, dirs_exist_ok=True)
        for lib in sorted(dest.glob('*.dylib')): sign(lib, identity, entitlements)
        run('codesign', '--force', '--sign', identity, '--options', 'runtime', '--identifier', 'ai.integra.llama',
            '--entitlements', str(entitlements), *(['--timestamp'] if identity != '-' else []), dest / 'llama-server')
        lines.append(f'{arch}: {len(list(dest.iterdir()))} files')
    return lines


#: The PyInstaller the Windows (and Linux) builds pin, rather than whatever is installed.
PYINSTALLER = '6.22.3'


def build_windows(root: Path, output: Path, models: Path | None) -> None:
    if sys.platform != 'win32':
        raise SystemExit('The Windows engine is built on Windows (PyInstaller does not cross-compile)')
    import platform as host
    if host.machine().upper() not in ('AMD64', 'X86_64'):
        raise SystemExit(f'The Windows engine is built on x64, not {host.machine()}')
    work = root / 'build' / 'runtime-windows'
    work.mkdir(parents=True, exist_ok=True)
    env = work / 'venv'
    if env.exists(): shutil.rmtree(env)
    run(sys.executable, '-m', 'venv', env)
    python = env / 'Scripts' / 'python.exe'
    run(python, '-m', 'pip', 'install', '--quiet', str(root), f'pyinstaller=={PYINSTALLER}')
    run(python, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--log-level', 'WARN',
        '--name', 'integra-engine', '--paths', root / 'src',
        '--distpath', output, '--workpath', work, '--specpath', work,
        '--exclude-module', 'demo_agent', '--exclude-module', 'pytest',
        '--collect-data', 'integra_runtime',
        # UTF-8 mode: files and pipes are UTF-8 as on macOS, not the ANSI code page.
        '--python-option', 'X utf8_mode=1',
        '--add-data', f"{root / 'THIRD_PARTY_NOTICES.md'}{os.pathsep}.",
        root / 'runtime.py', cwd=root)
    engine = output / 'integra-engine'
    for line in bundle_models(root, work, engine, models, python=python):
        print('bundled', line)
    listed = subprocess.run([str(python), '-m', 'pip', 'list', '--format=json'], capture_output=True, text=True, check=True).stdout
    (engine / 'versions.json').write_text(json.dumps({p['name'].lower(): p['version'] for p in json.loads(listed)}, indent=1) + '\n')
    source = root / 'build' / 'llama' / 'x86_64'
    if not (source / 'llama-server.exe').is_file():
        run(sys.executable, root / 'ops' / 'fetch_llama.py', '--windows', cwd=root)
    shutil.copytree(source, engine / 'llama' / 'x86_64', dirs_exist_ok=True)
    print('llama', f'x86_64: {len(list((engine / "llama" / "x86_64").iterdir()))} files')
    (engine / 'platform.json').write_text(json.dumps({'platform': 'windows', 'arch': 'x64', 'pyinstaller': PYINSTALLER}) + '\n')
    seen = models_seen(engine)
    if seen != {'verifier.status': {'local_ready': True}, 'search.status': {'ready': True}}:
        raise SystemExit(f'The built engine does not find its bundled models: {seen}')
    print(engine / 'integra-engine.exe')


def main():
    if '--platform' in sys.argv:
        at = sys.argv.index('--platform')
        if sys.argv[at + 1:at + 2] == ['windows']:
            rest = argparse.ArgumentParser()
            rest.add_argument('--platform'); rest.add_argument('--output', type=Path, default=Path('dist/windows'))
            rest.add_argument('--models', type=Path)
            args = rest.parse_args()
            return build_windows(Path(__file__).resolve().parents[1], args.output.resolve(), args.models)
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--platform', choices=['macos', 'linux'], default='linux' if sys.platform == 'linux' else 'macos')
    parser.add_argument('--output', type=Path, default=Path('dist/runtime'))
    parser.add_argument('--arch', choices=['universal2', 'native'])
    parser.add_argument('--identity', default='-', help='codesign identity; "-" signs locally (default)')
    parser.add_argument('--models', type=Path, help='a folder holding nli/ and arctic-xs/ to bundle')
    args = parser.parse_args()
    args.arch = args.arch or ('native' if args.platform == 'linux' else 'universal2')
    root = Path(__file__).resolve().parents[1]
    if args.platform == 'linux':
        from package_linux import build
        return build(root, args)
    if sys.platform != 'darwin': raise SystemExit('macOS engines must be built on macOS')
    work = root / 'build' / 'runtime'
    work.mkdir(parents=True, exist_ok=True)
    output = args.output.resolve()
    # A local signature has no Team ID, so library validation must be relaxed to run it at all.
    # That exception is for local test builds only: a Developer ID build grants nothing.
    entitlements = root / 'ops' / ('engine-local.entitlements' if args.identity == '-' else 'engine.entitlements')

    python = Path(sys.executable)
    if args.arch == 'universal2':
        python = build_env(root, work)
        for line in fuse(python, work):
            print('fused', line)
    # One directory avoids unpacking binaries on every chat startup.
    run(python, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--log-level', 'WARN',
        '--name', 'integra-engine', '--paths', root / 'src',
        '--distpath', output, '--workpath', work, '--specpath', work,
        *(['--target-arch', 'universal2'] if args.arch == 'universal2' else []),
        '--exclude-module', 'demo_agent', '--exclude-module', 'pytest',
        '--collect-data', 'integra_runtime',
        # Licence notices travel inside _internal/, the part both products copy whole.
        '--add-data', f"{root / 'THIRD_PARTY_NOTICES.md'}:.",
        root / 'runtime.py', cwd=root)

    engine = output / 'integra-engine'
    for line in bundle_models(root, work, engine, args.models, python=python):
        print('bundled', line)
    # The exact libraries inside, for Settings → Updates and for whoever maintains the build.
    listed = subprocess.run([str(python), '-m', 'pip', 'list', '--format=json'], capture_output=True, text=True, check=True).stdout
    (engine / 'versions.json').write_text(json.dumps({p['name'].lower(): p['version'] for p in json.loads(listed)}, indent=1) + '\n')
    binaries = [p for p in (engine / '_internal').rglob('*') if p.is_file() and archs(p)]
    for binary in binaries:                  # nested code first, the executable last
        sign(binary, args.identity, entitlements)
    print('apple', build_apple_helper(root, engine, args.identity))
    for line in bundle_llama(root, engine, args.identity, entitlements):
        print('llama', line)
    sign(engine / 'integra-engine', args.identity, entitlements, IDENTIFIER)

    wanted = ARCHS.get(args.arch)
    thin = [str(p.relative_to(engine)) for p in [engine / 'integra-engine', *binaries] if wanted and archs(p) != wanted]
    if thin:
        raise SystemExit('Not universal2: ' + ', '.join(thin[:8]))
    missing = unresolved_links(engine)
    if missing:
        raise SystemExit('Bundled code links libraries that are not in the bundle: ' + ', '.join(missing[:8]))
    run('codesign', '--verify', '--strict', '--deep', engine / 'integra-engine')
    granted = subprocess.run(['codesign', '-d', '--entitlements', '-', '--xml', str(engine / 'integra-engine')],
                             capture_output=True, text=True).stdout
    if args.identity != '-' and 'disable-library-validation' in granted:
        raise SystemExit('A release engine must not relax library validation')
    seen = models_seen(engine)
    if seen != {'verifier.status': {'local_ready': True}, 'search.status': {'ready': True}}:
        raise SystemExit(f'The built engine does not find its bundled models: {seen}')
    print(engine / 'integra-engine')


if __name__ == '__main__':
    main()
