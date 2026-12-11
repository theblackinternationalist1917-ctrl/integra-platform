#!/usr/bin/env node
'use strict';
/*
 * Standalone Headless Blind Encrypted Seed Peer & Public Commons Mirror (`integra-seed`).
 *
 * Run on any $4 VPS, Raspberry Pi, or always-on desktop for 24/7 cross-timezone peer file
 * drops and Organic Centralism network continuity — holds ZERO vault decryption keys!
 *
 * Usage:
 *   node bin/integra-seed.js --dir ./seed-data --host 127.0.0.1 --port 7420 --quota-mb 1024
 */
const path = require('node:path');
const { CasStore } = require('../src/kernel/mesh/cas');
const { BlindSeedPeer } = require('../src/kernel/mesh/seedPeer');
const { CommonsCatalog } = require('../src/kernel/mesh/package');
const { createSeedHttpServer } = require('../src/kernel/mesh/commonsTransport');

function arg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  const dir = path.resolve(arg('--dir', './integra-seed-data'));
  const host = arg('--host', '127.0.0.1');
  const port = Number(arg('--port', '7420'));
  const quotaMb = Math.max(16, Number(arg('--quota-mb', '1024')));
  const id = arg('--id', 'integra-seed-0');

  const cas = await new CasStore(path.join(dir, 'cas')).open();
  const seedPeer = new BlindSeedPeer({ id, cas, quotaBytesPerScope: quotaMb * 1024 * 1024 });
  const commons = new CommonsCatalog();
  const server = createSeedHttpServer({ seedPeer, commons });

  server.listen(port, host, () => {
    console.log(`[integra-seed] Blind Encrypted Seed & Commons Mirror listening on http://${host}:${port}`);
    console.log(`[integra-seed] Data dir: ${dir} | Per-scope quota: ${quotaMb} MiB | Keys held: NONE`);
  });

  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[integra-seed] Fatal error:', err.message);
    process.exit(1);
  });
}

module.exports = { main };
