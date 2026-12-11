"""Native Linux x64 engine build; invoked by package_runtime.py --platform linux."""
import ctypes.util
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

PYINSTALLER = '6.22.3'


def run(*args, **kwargs):
    return subprocess.run([str(a) for a in args], check=True, **kwargs)


def build(root, args):
    if sys.platform != 'linux' or platform.machine() != 'x86_64' or args.arch != 'native':
        raise SystemExit('Linux packaging needs Linux x86_64 and --arch native (build on Ubuntu 22.04)')
    if args.identity != '-': raise SystemExit('Linux engines do not use macOS signing identities')
    release = dict(line.split('=', 1) for line in Path('/etc/os-release').read_text().splitlines() if '=' in line)
    if release.get('ID', '').strip('"') != 'ubuntu' or release.get('VERSION_ID', '').strip('"') != '22.04':
        raise SystemExit('Build release engines on Ubuntu 22.04 so glibc requirements match the oldest supported system')
    work = root / 'build/runtime-linux'
    work.mkdir(parents=True, exist_ok=True)
    env = work / 'venv'
    if env.exists(): shutil.rmtree(env)
    run(Path(sys.executable).resolve(), '-m', 'venv', env)
    python = env / 'bin/python'
    run(python, '-m', 'pip', 'install', str(root), 'pyinstaller==' + PYINSTALLER)
    # Ship libseccomp with the engine. The distribution supplies Bubblewrap and its userns policy.
    soname = ctypes.util.find_library('seccomp')
    if not soname: raise SystemExit('Install libseccomp2 before building the Linux engine')
    cache = run('ldconfig', '-p', capture_output=True, text=True).stdout
    seccomp = next((line.split('=>')[-1].strip() for line in cache.splitlines()
                    if soname in line and 'x86-64' in line), None)
    if not seccomp: raise SystemExit('Cannot locate the x64 libseccomp library')
    output = args.output.resolve()
    run(python, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--log-level', 'WARN',
        '--name', 'integra-engine', '--paths', root / 'src', '--distpath', output,
        '--workpath', work, '--specpath', work, '--exclude-module', 'demo_agent', '--exclude-module', 'pytest',
        '--collect-data', 'integra_runtime',
        '--add-data', f'{root / "THIRD_PARTY_NOTICES.md"}:.', '--add-binary', f'{seccomp}:.', root / 'runtime.py', cwd=root)
    engine = output / 'integra-engine'
    finish(root, args, python, engine)


def finish(root, args, python, engine):
    """Validate and complete a freshly frozen directory (also useful after interrupted C++ builds)."""
    shutil.copy2(root / 'THIRD_PARTY_NOTICES.md', engine / 'THIRD_PARTY_NOTICES.md')
    notices = engine / 'notices'
    notices.mkdir(exist_ok=True)
    seccomp_notice = Path('/usr/share/doc/libseccomp2/copyright')
    if not seccomp_notice.is_file(): raise SystemExit('Missing libseccomp redistribution notice')
    shutil.copy2(seccomp_notice, notices / 'libseccomp-copyright')
    shutil.copy2('/usr/share/common-licenses/LGPL-2.1', notices / 'LGPL-2.1')
    from package_runtime import bundle_models, models_seen
    for line in bundle_models(root, root / 'build/runtime', engine, args.models, python=python): print('bundled', line)
    from build_llama_linux import build_llama, CPU_VARIANTS, RELEASE, SOURCE_SHA256
    build_llama(root, engine / 'llama/linux-x64')
    versions = run(python, '-m', 'pip', 'list', '--format=json', capture_output=True, text=True).stdout
    (engine / 'versions.json').write_text(json.dumps({p['name'].lower(): p['version'] for p in json.loads(versions)}, indent=1) + '\n')
    (engine / 'build-platform.json').write_text(json.dumps({'platform': 'linux', 'arch': 'x64', 'baseline': 'Ubuntu 22.04',
        'llama': {'release': RELEASE, 'source_sha256': SOURCE_SHA256, 'cpu_variants': CPU_VARIANTS, 'web_ui': False}}, indent=2) + '\n')
    for file in engine.rglob('*'):
        if not file.is_file(): continue
        with file.open('rb') as source: header = source.read(20)
        if header[:4] == b'\x7fELF':
            if header[4] != 2 or header[5] != 1 or int.from_bytes(header[18:20], 'little') != 62:
                raise SystemExit('Not Linux x64: ' + str(file))
            env_links = {**os.environ, 'LD_LIBRARY_PATH': ':'.join(str(p) for p in (engine / '_internal', engine / 'llama/linux-x64'))}
            linked = subprocess.run(['ldd', str(file)], capture_output=True, text=True, env=env_links)
            links = linked.stdout + linked.stderr
            if linked.returncode and 'not a dynamic executable' not in links and 'statically linked' not in links:
                raise SystemExit('Cannot inspect Linux library: ' + str(file) + '\n' + links)
            if 'not found' in links: raise SystemExit('Unresolved Linux library: ' + str(file) + '\n' + links)
    if models_seen(engine) != {'verifier.status': {'local_ready': True}, 'search.status': {'ready': True}}:
        raise SystemExit('The Linux engine cannot find its bundled models')
    print(engine / 'integra-engine')
