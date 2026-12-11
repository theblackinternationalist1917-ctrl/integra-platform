# Probe — the runtime engine rebuilt from current source (W1.1)

**Measured:** 2026-10-16 12:18:04Z → 12:19:11Z (67 s) by tick W. All readings below are from that run.

## Question

Is the shared runtime engine on disk built from the current source, and does the rebuilt artifact
actually carry the work that landed after the last build (tick L's `plan_revision`) — or is a green
build a no-op that a hash comparison alone would not catch?

## Answer

The engine at `dist/runtime/integra-engine` (built 04:41Z) **predated** `server.py` (05:12:59Z),
`goals.py` (05:12:27Z) and `planning.py` (05:13:47Z), so W1.1 was genuinely owed. The rebuild is clean
(`rc=0`), its binary is newer than every source file, and its `hello` advertises one capability the
previous build does not — so the rebuild moved behaviour, not just bytes.

Re-run:

```bash
cd ~/Documents/Experimental\ Harness
.venv/bin/python ops/package_runtime.py --output dist/runtime-20261016-w11   # universal2 by default
printf '{"v":2,"op":"hello","id":"1"}\n' | dist/runtime-20261016-w11/integra-engine/integra-engine
find src runtime.py THIRD_PARTY_NOTICES.md -newer dist/runtime-20261016-w11/integra-engine/integra-engine \
  -not -path '*__pycache__*'                                                 # empty = the build is current
```

## Readings

| engine | built (UTC) | md5 | capabilities | `conversation_state` | `plan_revision` |
| --- | --- | --- | --- | --- | --- |
| `dist/runtime-20261016-w11/integra-engine/integra-engine` (this build) | 2026-10-16 12:19Z | `4facc7517cfd465f469a8232cb14640c` | 17 | yes | **yes** |
| `dist/runtime/integra-engine/integra-engine` (superseded) | 2026-10-16 04:41Z | `48431861e712d5899dd0d81b6090e755` | 16 | yes | no |
| `~/Applications/Integra.app/Contents/Resources/engine/integra-engine` (installed) | 2026-10-13 03:02Z | `bf9e1288be556dcb29e2a85ee12399a9` | 13 | no | no |

- Build: `BUILD_RC=0`, 67 s, 227 MB / **150 files**, `models/nli/{weights.npz,spm.model}` and
  `models/arctic-xs/{weights.npz,vocab.txt}` bundled. The script's own `models_seen()` assertion passed
  (`verifier.status.local_ready` and `search.status.ready` both true), which is a `SystemExit` if unmet.
- `shasum -a 256` of the new binary: `50253bb7a96aa342bb71a126e82bf43f235c0b3cc332edb04631a044be3ea6c9`.
- `lipo -archs`: `x86_64 arm64` (universal2, as built). `codesign --verify --strict --deep` **rc=0**.
- `find src runtime.py THIRD_PARTY_NOTICES.md -newer <new binary>`: **empty** (0 lines) — no source file
  is newer than the binary, so the build is current. Run against the superseded binary the same command
  printed 12 paths (`server.py`, `goals.py`, `planning.py`, `goals_apple.py`, `engine.py`, plus their
  `__pycache__` entries) — that is the reading that established W1.1 was owed.
- Engine suite gate on the same tree: `.venv/bin/python -m pytest -q` **rc=0**, 1053 passed / 3 skipped
  (1056 collected) — read from the run, not from the state file's pinned number.

## What this does not show

- **Nothing about the app.** The engine is a build product; the GUI bundle was not repackaged and no
  window was launched against this directory. Whether the assistant path (P4's retained instruction,
  increment 3's branch write/repair) behaves in a *packaged app* carrying this engine is exactly what
  W1.2 and W1.3 are for, and remains unproven here.
- **Capability advertisement is not behaviour.** The `hello` listing shows the engine's `CAPABILITIES`
  constant; it does not show a live turn reaching `conversation.inspect` or `goals.expand`. Those need a
  provider key (a live call), and the keyless demo provider cannot be asked for them.
- **The rebuild says nothing about the source being correct** — the suite reading above is that claim's
  evidence, and it was green before this tick as well.
- `dist/` is gitignored, so the built directory is not in any commit; the record of it is this file,
  the hash and the re-run line above.
