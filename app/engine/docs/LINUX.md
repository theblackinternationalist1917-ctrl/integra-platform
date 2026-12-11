# Linux engine

The first Linux target is x86_64 Ubuntu 22.04+, also intended for Debian 12+.
Build on Ubuntu 22.04: PyInstaller bundles Python but does not bundle glibc.
The build rejects another distribution baseline rather than mislabelling its requirements.
Protocol v2, approval requests, vault formats and model formats are unchanged.

On a disposable Ubuntu 22.04 x64 VM, install `build-essential cmake pkg-config libseccomp2`
and Python 3.11 or newer. With this checkout available:

```sh
python3.11 ops/package_runtime.py --platform linux --arch native --output dist/linux
```

The builder creates a fresh virtual environment in `build/runtime-linux`, installs the
engine and pinned PyInstaller 6.22.3, and freezes Python and its dependencies. Use
`--models /path/to/model-cache` to reuse `nli/` and `arctic-xs/`; otherwise the existing
pinned model download prepares `build/runtime/models`. The whole
`dist/linux/integra-engine` directory is the artifact, including `_internal`, models,
notices, dependency versions and platform metadata. It needs no system Python.

llama.cpp b11160 is compiled from a checksum-pinned source archive. CPU backends use
runtime dispatch (baseline, SSE4.2 and AVX2), without `-march=native`, GPU support or a dependency on build-directory
libraries. The Linux builder narrows the pinned source's CMake CPU matrix to these three
backends and bundles its GCC/OpenMP runtimes with their notices and version metadata.
CPU kernels and upstream feature detection are unchanged. Server web assets and
unrelated CLI tools are excluded. `/proc/meminfo` supplies available RAM. An unreadable probe refuses a new
model or unloads a running one. Existing idle unloading and parent-process cleanup apply.

Linux shell isolation requires the system `bubblewrap` package and working user namespaces.
The engine ships libseccomp. Bubblewrap creates new mount, PID, IPC, network and user
namespaces, a fresh session, a read-only host tree and writable session scratch. Private
stores, resolved credential links, XDG keyrings and the GUI's actual user-data directory
are masked. Existing `.env` and private-key files in the active vault and scratch
are masked. These are **location-based exclusions**, not filesystem-wide name filtering.
Private `/run` and device mounts contain no host service sockets; host temporary directories
stay read-only, and commands use scratch for writable temporary files.
seccomp refuses new sockets, namespace changes and other host access mechanisms.
Setup failures fail closed. A session explicitly set to full access runs commands directly without per-command approval.

Native policy acceptance:

```sh
python3.11 -m pip install '.[dev]'
python3.11 -m pytest tests/test_runtime_linux.py
python3.11 -m pytest
```

The native tests require functional isolation. They check broad reads and ordinary tools,
external and symlink writes, credential masks, network and Unix socket denial, descendant
cancellation, timeouts and missing-Bubblewrap failure. macOS keeps its Seatbelt policy.

See the GUI repository's `docs/LINUX.md` for installers and desktop validation.
After its smoke driver downloads a pinned model with `INTEGRA_SMOKE_LOCAL_DIR`, run
`python3 ops/smoke_local_linux.py /opt/Integra/resources/engine /path/to/model.gguf`
to check a native CPU completion and actual child cleanup. This is test coordination;
the installed application uses its bundled Python and does not need system Python.
References: [PyInstaller's Linux compatibility guidance](https://pyinstaller.org/en/stable/usage.html#making-gnu-linux-apps-forward-compatible)
and [Bubblewrap's policy responsibility](https://github.com/containers/bubblewrap#sandbox-security).
