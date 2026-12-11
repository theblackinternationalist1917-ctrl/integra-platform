# Integra Platform

Developer prototype for the modular Integra workspace. The [platform specification](docs/INTEGRA_PLATFORM_SPEC.md) describes the intended product. This first slice tests whether an independently declared record type can persist locally, produce an Integra Quick Note reference, and travel through existing shared-vault peers.

## Run the prototype

The existing Integra desktop source, including the source checkout's in-progress
changes as of the initial platform import, is available in `app/`. Install its dependencies
with `npm --prefix app ci`, then launch it with `npm run app`. This development
checkout uses a separate settings and key directory named Integra Platform Preview.
The assistant needs its configured engine, as in the existing app.

Use `npm run app -- --edition=productivity` or `npm run app -- --edition=community`
to try the desktop startup selections. Each opens the shared Hub and Commons.
To stage an edition in a fresh directory, run
`node app/scripts/stage-edition.js productivity .preview/productivity`
(create `.preview` first). Substitute `community` or `full` to stage the other
editions. Launch the staged application with the same version of Electron used
by the desktop checkout, for example
`node app/node_modules/electron/cli.js .preview/productivity`.
Each stage records its default edition and contains
only the selected suites' desktop entry points. The staged directories still
share the underlying desktop services and runtime libraries. Downloadable
installers and adding suites through Commons are tracked in the platform specification.

Staged hosts also carry the exact entry-file hashes for the Productivity and
Community builds from the source checkout used for staging. Build a matching
signed archive with
`node app/scripts/package-desktop-suite.js community community.integra publisher.json`.
Use the same checkout for staging and packaging. `publisher.json` is a private
Ed25519 publisher identity file with `publicKey` and `secretKey`. The command
prints the signed package digest for maintainer review. Host verification checks
the suite ID, host version, and exact file digests. The desktop installer still
accepts declarative modules only.

Use Node.js 24 or later. The local demo and unit tests use Node's built-in SQLite and test runner. Run these commands from the checkout.

```sh
npm test
npm run demo
node demo.js <record-id-printed-by-demo>
```

The demo stores its records in a private-to-this-checkout, Git-ignored database under `.preview/`. The link it prints is usable in an Integra vault containing the corresponding Markdown record. Running the standalone demo writes only the local database.

## Try a module

In the desktop preview, a signed Commons package of kind `module` can carry one
`module.json` manifest. Open the catalog from Home and choose **Install module**.
The module appears under **Installed modules** on Home, where you can create a
record in the current vault, reopen it by ID, or copy its Quick Note link.
Disabling and re-enabling the module preserves those records. Installing requires
approval of the exact signed package digest by two of three configured maintainers.
The preview reads `commons-maintainers.json` and `commons-approvals.json` from
the profile's `kernel-v2` directory. The maintainers file contains the three trusted
hex Ed25519 public keys in `keys`. The approvals file contains `attestations` over
the same `integra.commons.approval.v1` snapshot with an integer `version`, Unix
millisecond `expiresAt`, and `approved` and `revoked` digest lists. Distribute those
maintainer keys through a trusted operator path for this preview. You can seed
approvals by placing a copy of `commons-approvals.json` in the `--dir` of
`node app/bin/integra-seed.js`. Attach that mirror in Commons and choose
**Sync mirrors** to receive approvals and revocations. The app verifies the
signatures against its local keys, persists accepted versions, and prevents a
revoked release from reopening. Maintainer key rotation still requires a design.

For a contributor-supplied file, call `readModuleManifest(filename)` from
`src/load-module.js`, then pass the result to `createRegistry(store, authorize).enable(manifest)`.
The loader accepts a declarative JSON manifest up to 16 KiB. Keep the registry to
look up an active module or call `disable(id)`. Enabling the same module again
issues a fresh handle to its existing records. Previously issued handles stay revoked.

The [Bulletin manifest](examples/bulletin/module.json) declares a publisher-qualified module ID, record kind, and string fields. Copy the manifest, choose an ID and fields, and pass the parsed JSON to `mountModule(manifest, store, authorize)`. The host returns `create(values)` and `read(recordId)`. Creation returns the ID, vault-relative filename and wikilink. The trusted host supplies storage and a synchronous per-operation grant check. The module is data and loads no JavaScript.

For this experiment, the storage interface consists of `create(path, text)` and `read(path)`. Creating a record uses a generated UUID. An absent record reads as null. SQLite implements the standalone interface. The integration fixture writes through Integra's existing vault and replicates the serialized record as a Markdown file. This preview representation supports create and read. Mutable records, offline conflict policy, durable retry receipts, structured rendering, verified package installation and permanent protocol identity belong to later slices.

## Reproduce the peer integration

### Fleet inference preview

The requester queue in `src/fleet/queue.js` persists the assigned worker, prompt,
and first accepted result in local SQLite. Callers authenticate the result before
completion. The worker adapter calls an operator-selected chat completions URL.
The ordinary test suite exercises the HTTP contract with a deterministic fixture.

For a live-model smoke, run Ollama with an installed chat model, then run:

```powershell
$env:INTEGRA_CHECKOUT = (Resolve-Path '../Integra Rebuild').Path
$env:FLEET_MODEL = 'gemma3:1b'
npm run test:fleet:peer
```

This opt-in test uses two temporary admitted vault peers on the same machine and a
synthetic math prompt. It disconnects the requester during inference, reconnects,
checks the worker signature against the durable assignment, and stores the reply.
`FLEET_ENDPOINT` optionally selects a full chat completions URL. The fixture
uses shared vault files visible to admitted members. Public worker discovery,
per-recipient encryption, token budgets, and multi-device delivery are future work.

### Module record relay

On Windows PowerShell with the original Integra source and its Node dependencies installed, set the path and run:

```powershell
$env:INTEGRA_CHECKOUT = (Resolve-Path '../Integra Rebuild').Path
npm run test:integra
```

The test loads the original checkout's collaboration fixture and creates three fresh temporary vaults. The writer sends a bulletin record to a relay, disconnects, and the reader retrieves it from the relay. It checks the record fields and uses Integra's own reference code on the resulting file. Connections use in-memory streams. The relay is an admitted peer. Live-network connectivity, blind relay confidentiality, and mobile behavior have separate acceptance gates in the spec.
