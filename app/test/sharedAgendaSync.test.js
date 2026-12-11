'use strict';
/*
 * Shared plans and reminders between two "Macs" over a real HyperDHT (a local testnet on
 * 127.0.0.1): every change signed, checked and relayed the way a shared vault's notes are.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const createTestnet = require('hyperdht/testnet');
const { CollabService } = require('../src/main/collab/service');
const { SharedAgenda } = require('../src/main/sharedAgenda');
const { GoalStore } = require('../src/main/goals/store');
const { ReminderStore } = require('../src/main/reminders');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await delay(50);
  }
}
const protection = {
  encrypt: async (v) => Buffer.from(`sealed:${v}`).toString('base64'),
  decrypt: async (v) => Buffer.from(v, 'base64').toString().replace(/^sealed:/, ''),
};

test('a group plan and a group reminder sync both ways, signed; lockdown freezes them; a lift keeps them', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'integra-agenda-sync-')));
  const testnet = await createTestnet(3, { host: '127.0.0.1' });
  const network = { bootstrap: testnet.bootstrap, host: '127.0.0.1' };
  const running = [];
  const mac = async (name) => {
    const service = await new CollabService({ dataDir: path.join(base, name, 'collab'), protection, trash: (abs) => fs.rm(abs), network, sweepMs: 700 }).start();
    running.push(service);
    const agenda = new SharedAgenda();
    agenda.attach(service);
    const goals = new GoalStore(path.join(base, name));
    goals.useShared(agenda);
    const reminders = new ReminderStore(path.join(base, name));
    reminders.useShared(agenda);
    return { service, agenda, goals, reminders };
  };
  const alice = await mac('alice');
  const bob = await mac('bob');
  t.after(async () => { for (const s of running) await s.close(); await testnet.destroy(); await fs.rm(base, { recursive: true, force: true }); });

  const aliceRoot = path.join(base, 'Committee');
  await fs.mkdir(aliceRoot);
  const { id, invite } = await alice.service.createShared({ root: aliceRoot, name: 'Committee', alias: 'Alice' });
  const bobRoot = path.join(base, 'Bob committee');
  await bob.service.join({ invite, root: bobRoot, alias: 'Bob' });
  await until(async () => (await bob.agenda.forRoot(bobRoot))?.blocked === '');
  await delay(300);

  const mine = await alice.goals.save({ title: 'Newsletter', children: [{ title: 'Write the lead', due: '2026-12-01' }, { title: 'Print 200 copies' }] });
  await alice.goals.share(mine.id, await alice.agenda.forRoot(aliceRoot));
  await alice.reminders.add({ text: 'Committee call', at: Date.now() + 60 * 60000, vault: id });

  await until(async () => (await bob.goals.list()).some((p) => p.title === 'Newsletter'));
  await until(async () => (await bob.reminders.list()).some((r) => r.text === 'Committee call' && r.by === 'Alice'));
  const seen = (await bob.goals.list())[0];
  assert.equal(seen.shared.by, 'Alice');
  seen.children[0].status = 'done';
  seen.children[1].title = 'Print 250 copies';
  await bob.goals.save(seen);
  await until(async () => (await alice.goals.raw(mine.id)).children[0].status === 'done');
  const back = await alice.goals.raw(mine.id);
  assert.equal(back.children[0].doneBy, 'Bob');
  assert.equal(back.children[1].title, 'Print 250 copies');

  // Lockdown: nobody's change to the group's plan is taken, on either Mac.
  await alice.service.setLocked(id, true);
  await until(async () => /locked/.test((await bob.agenda.forRoot(bobRoot))?.blocked || ''), 60000);
  const frozen = await bob.goals.raw(mine.id);
  frozen.title = 'Bob renamed it';
  await assert.rejects(bob.goals.save(frozen), /locked/);
  await assert.rejects(bob.reminders.add({ text: 'x', at: Date.now() + 60000, vault: id }), /locked/);

  // Lifting it (a new permission checkpoint) keeps the plan and the reminder, and edits flow again.
  await alice.service.setLocked(id, false);
  await until(async () => (await bob.agenda.forRoot(bobRoot))?.blocked === '' && (await alice.agenda.forRoot(aliceRoot))?.blocked === '', 60000);
  assert.equal((await alice.goals.raw(mine.id)).children[0].doneBy, 'Bob');
  assert.ok((await bob.reminders.list()).some((r) => r.text === 'Committee call'));
  const open = await alice.goals.raw(mine.id);
  open.children[0].status = 'open';
  await alice.goals.save(open);
  await until(async () => (await bob.goals.raw(mine.id)).children[0].status === 'open');
});
