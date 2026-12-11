#!/usr/bin/env node
'use strict';
// Real framing, encryption, authentication and scheduling over in-memory duplex streams.
// This is a synthetic transport/CPU benchmark, NOT a WAN or camera quality certification.
const { performance } = require('node:perf_hooks');
const { fixture, mesh, turn, connect } = require('../test/callFixtures');
async function run(n) {
  const f = fixture(), rooms = Array.from({ length: n }, (_, i) => f.member(i, (i % 4 + 1) * 1250000));
  const start = performance.now(); await mesh(rooms);
  if (!rooms.every(r => r.ready())) throw new Error(`${n}: roster did not converge`);
  const connectedMs = performance.now() - start;
  // Known synthetic capacity profile. Probe estimation is tested independently.
  for (const r of rooms) { r.capacity.estimate = r.capacity.limit; r.budget.set(r.capacity.limit); r.budget.tokens = r.capacity.limit / 2; r.announce(); }
  await turn();
  let delivered = 0; for (const r of rooms) r.on('media', () => delivered++);
  const audio = Buffer.alloc(100, 7), video = Buffer.alloc(2200, 9), began = performance.now();
  // Six cameras; four concurrent speakers. Yield to the actual transport after each frame.
  for (let tick = 0; tick < 100; tick++) {
    for (let s = 0; s < Math.min(4, n); s++) rooms[s].publish('audio', audio);
    if (tick % 5 === 0) for (let s = 0; s < Math.min(6, n); s++) rooms[s].publish('camera', video);
    await turn(); await turn();
  }
  const elapsedMs = performance.now() - began;
  const before = rooms.map(r => r.status());
  const full = n === 64 ? f.member(65) : null; let rejected = false;
  if (full) { full.on('problem', () => { rejected = true; }); await connect(rooms[0], full); await turn(); full.close(); }
  rooms[1].close(); await turn(); await turn();
  const recovered = rooms.filter(r => !r.closed).every(r => r.ready());
  const result = { participants: n, connectedMs: Math.round(connectedMs), workloadMs: Math.round(elapsedMs),
    delivered, dropped: before.reduce((v, s) => v + s.dropped, 0), forwarders: before.filter(s => s.forwarded > 0).length,
    forwardedMB: +(before.reduce((v, s) => v + s.forwarded, 0) / 1048576).toFixed(2),
    heapMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1), recoveredAfterDeparture: recovered, rejected65th: full ? rejected : null };
  rooms.forEach(r => r.close()); await turn();
  if (!recovered || (full && !rejected)) throw new Error(JSON.stringify(result));
  return result;
}
(async () => {
  const results = [];
  for (const n of [8, 16, 32, 64]) { const result = await run(n); results.push(result); console.log(JSON.stringify(result)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
