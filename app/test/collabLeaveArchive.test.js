'use strict';
/*
 * Leaving a shared vault keeps what the vault held: its data is moved to `left/` rather than
 * deleted, and its plans are written out as readable JSON — a creator who left once lost a plan
 * built over hours, with no way back.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const { writePlan } = require('../src/main/collab/agenda');

const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};
const goal = (title, children = []) => ({ id: crypto.randomBytes(5).toString('hex'), title, detail: '', kind: 'task', status: 'open', note: '', ordered: false, sources: [], materials: [], children });

test('a creator who leaves keeps the vault\'s data and plans, and the notes stay', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-leave-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const dataDir = path.join(base, 'userdata', 'collab');
  const service = await new CollabService({ dataDir, protection, trash: (abs) => fs.rm(abs), network: { bootstrap: testnet.bootstrap, host: '127.0.0.1' }, sweepMs: 700 }).start();
  t.after(async () => { await service.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const root = path.join(base, 'Committee');
  await fs.mkdir(root);
  const { id } = await service.createShared({ root, name: 'Committee', alias: 'Alice' });
  await fs.writeFile(path.join(root, 'Minutes.md'), '# Minutes\n');
  const plan = { id: crypto.randomBytes(5).toString('hex'), title: 'Editorial Foundations', summary: '', mode: 'manual', offline: false, points: false, passMark: 70, remind: [], request: '', created: 1, updated: 2,
    children: [goal('Issue 1', [goal('The Party')]), goal('Research')] };
  writePlan(service.live(id).docs.index, plan);

  await service.leave(id);

  assert.equal(await service.forRoot(root), null, 'the vault is no longer shared here');
  assert.equal(await fs.readFile(path.join(root, 'Minutes.md'), 'utf8'), '# Minutes\n', 'the notes stay');
  await assert.rejects(fs.access(path.join(dataDir, id)), 'the live data folder is gone…');
  const [kept] = await fs.readdir(path.join(dataDir, 'left'));
  assert.match(kept, new RegExp(`^${id}-\\d+$`), '…because it was moved, not deleted');
  await fs.access(path.join(dataDir, 'left', kept, 'manifest.json'));
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'left', kept, 'plans.json'), 'utf8'));
  assert.equal(saved.name, 'Committee');
  assert.equal(saved.plans[0].title, 'Editorial Foundations');
  assert.deepEqual(saved.plans[0].children.map((g) => g.title), ['Issue 1', 'Research']);
  assert.deepEqual(saved.plans[0].children[0].children.map((g) => g.title), ['The Party']);
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 30000) {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`); await delay(50); }
}

test('a member who leaves hands the creator their latest plans first; with no creator online nothing is claimed', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-handoff-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const start = async (name) => {
    const service = await new CollabService({ dataDir: path.join(base, name, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start();
    running.push(service);
    return service;
  };
  const alice = await start('alice'), bob = await start('bob');
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });
  const root = path.join(base, 'Committee');
  await fs.mkdir(root);
  const { id, invite } = await alice.createShared({ root, name: 'Committee', alias: 'Alice' });
  await bob.join({ invite, root: path.join(base, 'Bob committee'), alias: 'Bob' });
  const ready = (s) => s.live(id)?.permissions.ready && !s.live(id).permissions.busy;
  await until(() => ready(alice) && ready(bob) && alice.keepersOnline(id) === 1 && bob.keepersOnline(id) === 1);

  const plan = { id: crypto.randomBytes(5).toString('hex'), title: 'Bob\'s last plan', summary: '', mode: 'manual', offline: false, points: false, passMark: 70, remind: [], request: '', created: 1, updated: 2, children: [goal('Draft the issue')] };
  writePlan(bob.live(id).docs.index, plan);
  const { reached } = await bob.handoff(id);
  assert.equal(reached, 1, 'the creator was online and was asked to take it');
  await until(() => require('../src/main/collab/agenda').readPlans(alice.live(id).docs.index).some((p) => p.title === 'Bob\'s last plan'));

  await alice.leave(id); // the creator goes: no one who keeps the vault is left for Bob to hand to
  await until(() => bob.keepersOnline(id) === 0);
  assert.deepEqual(await bob.handoff(id, { timeoutMs: 500 }), { reached: 0 });
});
