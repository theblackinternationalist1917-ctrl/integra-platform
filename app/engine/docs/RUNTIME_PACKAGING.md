# Standalone Integra engine

The GUI and TUI are separate products. Each installer carries its own compatible
copy of the shared engine and negotiates protocol capabilities at startup. Neither
product requires the Experimental Harness checkout, system Python, another
Integra product, or a shared background daemon.

Build with the python.org (universal2) Python, 3.11 or newer:

```sh
python ops/package_runtime.py                                         # local test build
python ops/package_runtime.py --identity "Developer ID Application: NAME (TEAMID)"   # release
```

The build is **universal2** (Apple silicon and Intel) by default, made in its own virtual
environment under `build/runtime/`, never the development `.venv`. A dependency published only as
per-architecture wheels is fused: the other architecture's wheel of the same version is
downloaded and `lipo` joins the two (today that is `pydantic_core`). The script fails if any
bundled binary lacks a slice.

Every copy is signed alike: the executable with the identifier **`ai.integra.engine`**, every
bundled library with the same identity, all under the **hardened runtime**, with a secure
timestamp for a real identity. The GUI and TUI must bundle engines signed this way so the
Keychain sees one program (see RUNTIME_V2.md, Credentials). A release uses
`ops/engine.entitlements`, which grants nothing. A local build (`--identity -`, the default) has no
Team ID, which the hardened runtime's library validation refuses, so it alone uses
`ops/engine-local.entitlements` to relax that check; the script refuses a real identity combined
with it. Local builds do not open on other Macs and cannot be notarized.

Copy the **entire** `dist/runtime/integra-engine` directory into the product's
resources. Launch its `integra-engine` executable with pipes for JSONL stdin and
stdout. The PyInstaller directory includes Python and imported dependencies;
`demo_agent` is explicitly excluded. Resolve the bundled executable relative to
the installed product, never the working directory or a sibling source checkout.
A configured executable override is useful for development. Do not bundle `.env`,
API keys, user settings, traces, or development vaults.

Build separately for each supported CPU architecture, then sign and notarize the
complete product with its bundled engine. Signing identities and distribution
credentials are product release configuration, not engine source configuration.
Keep independent user settings and release versions for GUI and TUI; upgrade the
engine with each product and test protocol negotiation before release.

Sandboxed general-agent shell execution is self-contained: the engine applies its own
Seatbelt profile through macOS's built-in `/usr/bin/sandbox-exec`, so no other agent or CLI
needs to be installed. The profile adapts Apache-2.0 code; `THIRD_PARTY_NOTICES.md` ships
inside the engine's `_internal/` directory and so travels with both products. Full-access
shell execution is an explicit session choice and does not imply OS isolation.

Validate each release from a temporary directory with a clean environment: launch
the bundled engine, negotiate v2, open a session against a scratch vault, cancel a
turn, and exercise proposal rejection and stale-write refusal through the actual
app client. Verify the packaged executable has no dependency on source paths or a
local virtual environment. Live provider credentials are supplied at runtime.
