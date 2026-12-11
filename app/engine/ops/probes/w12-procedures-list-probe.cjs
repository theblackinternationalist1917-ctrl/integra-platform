'use strict';
// Keyless probe: does the app's new procedures host read a real engine's store? One real store
// written through the engine's own `procedures.propose`, then the host's list(); then an empty store;
// then a store file the engine refuses. No provider, no key, no network.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EngineClient } = require('/Users/anonymous/Documents/Integra GUI/src/main/engineClient');
const { createProcedures } = require('/Users/anonymous/Documents/Integra GUI/src/main/procedures');

const HARNESS = '/Users/anonymous/Documents/Experimental Harness';
const SHIM = [path.join(HARNESS, '.venv/bin/python'), '-c',
  `import sys; sys.path.insert(0, ${JSON.stringify(path.join(HARNESS, 'src'))}); from integra_runtime.server import main; main()`];

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'w12-procedures-'));
const store = path.join(root, 'procedures');
fs.mkdirSync(store, { recursive: true });
const empty = path.join(root, 'empty');
fs.mkdirSync(empty, { recursive: true });

/** The app's own client, spawned the app's way, with the store root pointed at a scratch folder. */
class Probed extends EngineClient {
  constructor(command, options = {}) {
    super(command, { ...options, env: { INTEGRA_PROCEDURES_DIR: Probed.store } });
  }
}

async function one(op, fields) {
  const client = new Probed(SHIM, { timeout: 30000 });
  try {
    await client.hello();
    return await client.request(op, fields);
  } finally {
    client.close({ silent: true });
  }
}

let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

(async () => {
  try {
    Probed.store = store;
    const proposed = await one('procedures.propose', {
      procedure: 'triage',
      body: 'Classify each request by the system it concerns before answering.',
      provenance: { source: 'owner', trust: 'trusted' },
    });
    check('engine proposes into the scratch store', proposed.status === 'proposed', JSON.stringify(proposed));

    const host = createProcedures({
      EngineClient: Probed,
      command: () => SHIM,
      loadState: async () => ({ prefs: {} }),
    });
    const held = await host.list();
    check('host lists the store the engine wrote', held.count === 1 && held.procedures[0].procedure === 'triage',
      JSON.stringify(held));
    check('the candidate is counted and nothing is adopted', held.procedures[0].candidates === 1 && held.procedures[0].adopted === null,
      `candidates=${held.procedures[0]?.candidates} adopted=${JSON.stringify(held.procedures[0]?.adopted)}`);

    Probed.store = empty;
    const none = await createProcedures({ EngineClient: Probed, command: () => SHIM, loadState: async () => ({}) }).list();
    check('an empty store answers empty rather than failing', none.count === 0 && none.procedures.length === 0,
      JSON.stringify(none));

    // A store file that lost its history: the engine refuses to read it, so the host must refuse too
    // rather than show the person an empty library.
    Probed.store = path.join(root, 'damaged');
    fs.mkdirSync(Probed.store, { recursive: true });
    fs.writeFileSync(path.join(Probed.store, 'procedures.json'), '{"procedures": null}');
    let refused = false;
    let message = '';
    try {
      await createProcedures({ EngineClient: Probed, command: () => SHIM, loadState: async () => ({}) }).list();
    } catch (e) {
      refused = true;
      message = e.message;
    }
    check('a damaged store is refused, not shown as empty', refused, message.slice(0, 160));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(failures === 0 ? 'ASSERT PASS' : `ASSERT FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
})();
