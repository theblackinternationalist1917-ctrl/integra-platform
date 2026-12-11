"""Build the same pinned llama.cpp release on the Linux compatibility baseline."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import urllib.request

RELEASE = 'b11160'
SOURCE_SHA256 = 'd432694c7472eaccb522e5bc9c20c41dc2365acd29dc1ffaccbf656d6aa4d56c'
CPU_VARIANTS = ('x64', 'sse42', 'haswell')


def bundle_compiler_runtime(destination):
    """Keep optional compiler runtimes beside the CPU backends, with redistribution notices."""
    cache = subprocess.run(['ldconfig', '-p'], check=True, capture_output=True, text=True).stdout
    versions = {}
    notices = destination / 'notices'; notices.mkdir(exist_ok=True)
    for soname, package in (('libgomp.so.1', 'libgomp1'), ('libstdc++.so.6', 'libstdc++6'), ('libgcc_s.so.1', 'libgcc-s1')):
        file = next((line.split('=>')[-1].strip() for line in cache.splitlines()
                     if line.strip().startswith(soname + ' ') and 'x86-64' in line), None)
        if not file: raise SystemExit('Missing compiler runtime: ' + soname)
        shutil.copy2(Path(file).resolve(), destination / soname)
        shutil.copy2(Path('/usr/share/doc') / package / 'copyright', notices / (package + '-copyright'))
        version = subprocess.run(['dpkg-query', '-W', '-f=${Version}', package], check=True, capture_output=True, text=True).stdout
        versions[soname] = {'package': package, 'version': version,
                            'sha256': hashlib.sha256((destination / soname).read_bytes()).hexdigest()}
    shutil.copy2('/usr/share/common-licenses/GPL-3', notices / 'GPL-3')
    (destination / 'runtime-libraries.json').write_text(json.dumps(versions, indent=2) + '\n')


def configure_cpu_variants(archive, source):
    """Use the pinned CMake source with a smaller runtime-dispatch matrix; kernels are unchanged."""
    with tarfile.open(archive) as package:
        original = package.extractfile(f'llama.cpp-{RELEASE}/ggml/src/CMakeLists.txt').read().decode()
    start = original.index('    if (GGML_SYSTEM_ARCH STREQUAL "x86")', original.index('if (GGML_CPU_ALL_VARIANTS)'))
    end = original.index('    elseif(GGML_SYSTEM_ARCH STREQUAL "ARM")', start)
    matrix = ('    if (GGML_SYSTEM_ARCH STREQUAL "x86")\n'
              '        # Integra: baseline, SSE4.2 and AVX2; upstream runtime feature detection.\n'
              '        ggml_add_cpu_backend_variant(x64)\n'
              '        ggml_add_cpu_backend_variant(sse42 SSE42)\n'
              '        ggml_add_cpu_backend_variant(haswell SSE42 AVX F16C FMA AVX2 BMI2)\n')
    file = source / 'ggml/src/CMakeLists.txt'
    configured = original[:start] + matrix + original[end:]
    if file.read_text() != configured: file.write_text(configured)


def build_llama(root: Path, destination: Path):
    work = root / 'build/llama-linux'
    work.mkdir(parents=True, exist_ok=True)
    archive = work / f'{RELEASE}.tar.gz'
    if not archive.exists():
        with urllib.request.urlopen(f'https://github.com/ggml-org/llama.cpp/archive/refs/tags/{RELEASE}.tar.gz', timeout=120) as response:
            with archive.open('wb') as out: shutil.copyfileobj(response, out)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != SOURCE_SHA256:
        raise SystemExit('llama.cpp source does not match its pinned checksum')
    source = work / f'llama.cpp-{RELEASE}'
    if not source.exists():
        with tarfile.open(archive) as package: package.extractall(work, filter='data')
    configure_cpu_variants(archive, source)
    output = work / 'cmake'
    # Upstream otherwise reuses stale downloaded UI assets even when fetching is disabled.
    for directory in (source / 'tools/ui/dist', output / 'tools/ui/dist', output / 'tools/ui/ui-gzip'):
        if directory.exists(): shutil.rmtree(directory)
    subprocess.run(['cmake', '-S', str(source), '-B', str(output), '-DCMAKE_BUILD_TYPE=Release',
                    '-DCMAKE_BUILD_WITH_INSTALL_RPATH=ON', '-DCMAKE_INSTALL_RPATH=$ORIGIN',
                    '-DGGML_NATIVE=OFF', '-DGGML_BACKEND_DL=ON', '-DGGML_CPU_ALL_VARIANTS=ON',
                    '-DGGML_CUDA=OFF', '-DGGML_VULKAN=OFF', '-DLLAMA_CURL=OFF',
                    '-DLLAMA_BUILD_UI=OFF', '-DLLAMA_USE_PREBUILT_UI=OFF', '-DLLAMA_BUILD_APP=OFF',
                    '-DLLAMA_BUILD_NUMBER=11160', '-DLLAMA_BUILD_COMMIT=b11160',
                    '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF', '-DLLAMA_BUILD_SERVER=ON'], check=True)
    subprocess.run(['cmake', '--build', str(output), '--target', 'llama-server', '-j', '4'], check=True)
    destination.mkdir(parents=True, exist_ok=True)
    for file in (output / 'bin').iterdir():
        if file.name.startswith('libggml-cpu-') and file.name.split('.so')[0] not in {f'libggml-cpu-{v}' for v in CPU_VARIANTS}: continue
        if file.name == 'llama-server' or '.so' in file.name: shutil.copy2(file.resolve(), destination / file.name)
    shutil.copy2(source / 'LICENSE', destination / 'LICENSE')
    bundle_compiler_runtime(destination)
    subprocess.run([str(destination / 'llama-server'), '--version'], check=True)
