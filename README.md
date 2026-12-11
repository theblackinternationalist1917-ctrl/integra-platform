# Integra Platform

Developer prototype for the modular Integra workspace. The [platform specification](docs/INTEGRA_PLATFORM_SPEC.md) describes the intended product. This first slice tests whether an independently declared record type can persist locally, produce an Integra Quick Note reference, and travel through existing shared-vault peers.

## Run the prototype

Use Node.js 24 or later. The local demo and unit tests use Node's built-in SQLite and test runner. Run these commands from the checkout.

```sh
npm test
npm run demo
node demo.js <record-id-printed-by-demo>
```

The demo stores its records in a private-to-this-checkout, Git-ignored database under `.preview/`. The link it prints is usable in an Integra vault containing the corresponding Markdown record. Running the standalone demo writes only the local database.

## Try a module

For a contributor-supplied file, call `readModuleManifest(filename)` from
`src/load-module.js`, then pass the result to `createRegistry(store, authorize).enable(manifest)`.
The loader accepts a declarative JSON manifest up to 16 KiB. Keep the registry to
look up an active module or call `disable(id)`. Enabling the same module again
issues a fresh handle to its existing records. Previously issued handles stay revoked.

The [Bulletin manifest](examples/bulletin/module.json) declares a publisher-qualified module ID, record kind, and string fields. Copy the manifest, choose an ID and fields, and pass the parsed JSON to `mountModule(manifest, store, authorize)`. The host returns `create(values)` and `read(recordId)`. Creation returns the ID, vault-relative filename and wikilink. The trusted host supplies storage and a synchronous per-operation grant check. The module is data and loads no JavaScript.

For this experiment, the storage interface consists of `create(path, text)` and `read(path)`. Creating a record uses a generated UUID. An absent record reads as null. SQLite implements the standalone interface. The integration fixture writes through Integra's existing vault and replicates the serialized record as a Markdown file. This preview representation supports create and read. Mutable records, offline conflict policy, durable retry receipts, structured rendering, verified package installation and permanent protocol identity belong to later slices.

## Reproduce the peer integration

On Windows PowerShell with the original Integra source and its Node dependencies installed, set the path and run:

```powershell
$env:INTEGRA_CHECKOUT = (Resolve-Path '../Integra Rebuild').Path
npm run test:integra
```

The test loads the original checkout's collaboration fixture and creates three fresh temporary vaults. The writer sends a bulletin record to a relay, disconnects, and the reader retrieves it from the relay. It checks the record fields and uses Integra's own reference code on the resulting file. Connections use in-memory streams. The relay is an admitted peer. Live-network connectivity, blind relay confidentiality, and mobile behavior have separate acceptance gates in the spec.
