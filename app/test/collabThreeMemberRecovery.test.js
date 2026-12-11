'use strict';
// Real signed replicas and native files, simulated duplex transport (no networking).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');
const { room, connect, until } = require('./collabRoom');
const { SharedVault } = require('../src/main/collab/shared');

test('three members retain simultaneous edits and deliver binaries through a restarted member after creator departure', async t => {
  const r = await room(t), a = await r.member('creator', { 'Note.md': 'base', 'Paper.pdf': '%PDF-initial' });
  let b = await r.member('courier'); const c = await r.member('third');
  const ab = connect(a, b), bc = connect(b, c);
  await until(async () => await c.read('Note.md') === 'base' && await c.read('Paper.pdf') === '%PDF-initial').catch(error=>{error.message+='\n'+JSON.stringify([a,b,c].map(s=>({ready:s.permissions.ready,files:s.docs.live().map(([id,e])=>({id,path:e.path,kind:e.kind,hash:e.hash})),wanted:[...s.blobWants],disk:[...s.bridge.onDisk],problems:(s.problems||[]).map(e=>e.message),placement:[...s.bridge.materializationProblems],peers:[...s.peers].map(p=>({ready:p.policy.ready,closed:p.closed,deferred:[...p.deferredBlobs],wanted:[...p.wanted],sending:[...p.sending]}))})));throw error;});
  await until(() => ab.pa.policy.ready && ab.pb.policy.ready && bc.pa.policy.ready && bc.pb.policy.ready);
  const id = a.docs.live().find(([, e]) => e.path === 'Note.md')[0];
  const left = await b.docs.text(id), right = await c.docs.text(id);
  ab.close(); bc.close(); await a.close();
  left.getText('body').insert(0, 'courier '); right.getText('body').insert(4, ' third');
  await b.write('Paper.pdf', '%PDF-new-bytes-after-creator-left'); await b.bridge.ensure('Paper.pdf');
  await Promise.all([b.runtime.work(() => {}), c.runtime.work(() => {})]);
  // Drain signed evidence before destroying the replica; reopen the same native
  // storage and device identity, with no creator and no surviving connection.
  const options = { id: b.id, root: b.root, dataDir: b.dataDir, key: b.key, epoch: b.epoch,
    device: b.device, credential: b.credential, adminPublicKey: b.adminPublicKey, trash: b.trash, sweepMs: 700 };
  await b.close(); b = await new SharedVault(options).open(); r.members.push(b);
  b.on('problem', e => { (b.problems ||= []).push(e); });
  b.read = rel => fs.readFile(path.join(b.root, rel), 'utf8').catch(() => null);
  let link = connect(b, c);
  try {
    await until(async () => await b.read('Note.md') === 'courier base third' && await c.read('Note.md') === 'courier base third'
      && await c.read('Paper.pdf') === '%PDF-new-bytes-after-creator-left');
    link.close();
    (await c.docs.text(id)).getText('body').delete(0, 8); await c.runtime.work(() => {});
    link = connect(b, c);
    await until(async () => await b.read('Note.md') === 'base third' && await c.read('Note.md') === 'base third');
  } catch (error) {
    error.message += '\n' + JSON.stringify([b, c].map(s => ({ ready: s.permissions.ready, problems: (s.problems || []).map(e => e.message), placement: [...s.bridge.materializationProblems] })));
    throw error;
  }
  assert.equal(b.digest()[id], c.digest()[id]);
  assert.equal(b.bridge.materializationProblems.size, 0); assert.equal(c.bridge.materializationProblems.size, 0);
});

test('native Linux recovers a durable edit after SIGKILL and relays it with the creator absent', { skip: process.platform !== 'linux' }, async t => {
  const { spawn } = require('node:child_process'), { once } = require('node:events');
  const r = await room(t), a = await r.member('creator', { 'Note.md': 'base' }), b = await r.member('courier'), c = await r.member('third');
  const ab = connect(a, b), bc = connect(b, c);
  await until(async () => await c.read('Note.md') === 'base');
  await until(() => ab.pa.policy.ready && ab.pb.policy.ready && bc.pa.policy.ready && bc.pb.policy.ready);
  ab.close(); bc.close(); await a.close();
  const id = b.docs.live().find(([, e]) => e.path === 'Note.md')[0];
  const options = { id: b.id, root: b.root, dataDir: b.dataDir, key: b.key, epoch: b.epoch,
    device: b.device, credential: b.credential, adminPublicKey: b.adminPublicKey, sweepMs: 100000 };
  await b.close();
  const worker = spawn(process.execPath, ['-e', `
    const { SharedVault } = require('./src/main/collab/shared');
    const fs = require('node:fs/promises');
    process.on('message', async ({ options, id }) => {
      try {
        const shared = await new SharedVault({ ...options, trash: abs => fs.rm(abs) }).open();
        shared.on('problem', () => {});
        const doc = await shared.docs.text(id); doc.getText('body').insert(4, ' after crash');
        await shared.runtime.work(() => {});
        process.send({ durable: true });
        setInterval(() => {}, 1000);
      } catch (error) { process.send({ error: error.stack }); }
    });
  `], { cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced' });
  let stderr = ''; worker.stderr.on('data', data => { stderr += data; });
  t.after(() => { if (worker.exitCode === null) worker.kill('SIGKILL'); });
  const durable = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Child durability timeout: ${stderr}`)), 15000);
    worker.once('message', result => { clearTimeout(timer); result.durable ? resolve() : reject(new Error(result.error)); });
    worker.once('error', error => { clearTimeout(timer); reject(error); });
    worker.once('exit', () => { clearTimeout(timer); reject(new Error(`Child exited before acknowledgment: ${stderr}`)); });
  });
  worker.send({ options, id }); await durable;
  const exited = once(worker, 'exit'); worker.kill('SIGKILL');
  const [code, signal] = await exited; assert.equal(code, null); assert.equal(signal, 'SIGKILL');
  const recovered = await new SharedVault({ ...options, trash: abs => fs.rm(abs) }).open(); r.members.push(recovered);
  recovered.on('problem', () => {});
  assert.equal((await recovered.docs.text(id)).getText('body').toString(), 'base after crash');
  connect(recovered, c); await until(async () => await c.read('Note.md') === 'base after crash');
  assert.equal(recovered.digest()[id], c.digest()[id]);
});
