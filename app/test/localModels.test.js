'use strict';
/* Local models: download (checked, resumable, cancellable), remove, and what the engine is given. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { localModels } = require('../src/main/localModels');

const BODY = Buffer.from('GGUF' + 'x'.repeat(5000));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const entry = (over = {}) => ({ id: 'tiny', name: 'Tiny', maker: 'Test', licence: 'MIT', memory: 1, tested: true, about: '',
  repo: 'test/tiny', revision: 'abc', file: 'tiny.gguf', bytes: BODY.length, sha256: sha(BODY), ...over });
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'integra-models-'));

/** A fake https.get: redirects once, honours Range unless told not to, serves `body`, can stall. */
function server({ body = BODY, ignoreRange = false, stall = false, contentRange } = {}) {
  const seen = [];
  const get = (url, options, callback) => {
    seen.push({ url, range: options.headers.Range });
    const req = { on() { return req; } };
    setImmediate(() => {
      if (url.includes('/resolve/')) {
        const res = Readable.from([]); res.statusCode = 302; res.headers = { location: 'https://cdn.example/tiny.gguf' }; return callback(res);
      }
      const start = !ignoreRange && options.headers.Range ? Number(/bytes=(\d+)-/.exec(options.headers.Range)[1]) : 0;
      const piece = body.subarray(start);
      const res = stall ? new Readable({ read() {} }) : Readable.from([piece.subarray(0, 1000), piece.subarray(1000)]);
      if (stall) { res.push(piece.subarray(0, 1000)); options.signal?.addEventListener('abort', () => res.destroy(new Error('aborted'))); }
      res.statusCode = start ? 206 : 200;
      res.headers = start ? { 'content-range': contentRange ?? `bytes ${start}-${body.length - 1}/${body.length}` } : {};
      callback(res);
    });
    return req;
  };
  return { get, seen };
}

test('a model downloads through the redirect, is checked, and is what the engine is given', async () => {
  const fake = server();
  const models = localModels(home(), { catalog: [entry()], get: fake.get });
  assert.equal((await models.list()).models[0].state, 'absent');
  const updates = [];
  assert.deepEqual(await models.download('tiny', (u) => updates.push(u)), { installed: true });
  assert.equal(fake.seen[0].url, 'https://huggingface.co/test/tiny/resolve/abc/tiny.gguf');
  assert.equal(fake.seen[1].url, 'https://cdn.example/tiny.gguf');
  assert.equal(updates.at(-1).received, BODY.length);
  assert.equal((await models.list()).models[0].state, 'installed');
  assert.equal(models.pathOf('tiny'), path.join(models.dir, 'tiny.gguf'));
  assert.equal(models.pathOf('nope'), null);
});

test('a file that does not match its pinned hash is deleted and refused in words', async () => {
  const models = localModels(home(), { catalog: [entry({ sha256: sha(Buffer.from('other')) })], get: server().get });
  await assert.rejects(models.download('tiny'), /did not arrive intact/);
  assert.equal(fs.existsSync(path.join(models.dir, 'tiny.gguf')), false);
  assert.equal(fs.existsSync(path.join(models.dir, 'tiny.gguf.part')), false);
  assert.equal(models.pathOf('tiny'), null);
});

test('an oversized response is stopped before excess bytes reach disk', async () => {
  const models = localModels(home(), { catalog: [entry()], get: server({ body: Buffer.concat([BODY, Buffer.alloc(5000)]) }).get });
  const updates = [];
  await assert.rejects(models.download('tiny', (u) => updates.push(u)), /more data than its pinned size/);
  assert.ok(updates.every((u) => u.received <= BODY.length));
  assert.equal(fs.existsSync(path.join(models.dir, 'tiny.gguf.part')), false);
  assert.equal(models.pathOf('tiny'), null);
});

test('a resumed response with the wrong range cannot be appended to a partial model', async () => {
  const dir = home();
  const models = localModels(dir, { catalog: [entry()], get: server({ contentRange: `bytes 0-${BODY.length - 1}/${BODY.length}` }).get });
  fs.mkdirSync(models.dir);
  const part = path.join(models.dir, 'tiny.gguf.part');
  fs.writeFileSync(part, BODY.subarray(0, 700));
  await assert.rejects(models.download('tiny'), /unexpected download range/);
  assert.deepEqual(fs.readFileSync(part), BODY.subarray(0, 700));
});

test('a stopped download keeps its part and resumes from it, even if the server then sends it whole', async () => {
  const dir = home();
  const stalled = server({ stall: true });
  const models = localModels(dir, { catalog: [entry()], get: stalled.get });
  const running = models.download('tiny');
  // Cancellation is after an actual partial write, independent of machine/VM speed.
  const deadline = Date.now() + 10000, part = path.join(models.dir, 'tiny.gguf.part');
  while (!fs.existsSync(part) || fs.statSync(part).size === 0) {
    assert.ok(Date.now() < deadline, 'the stalled response wrote its first chunk');
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal((await models.list()).models[0].state, 'downloading');
  models.cancel('tiny');
  assert.deepEqual(await running, { cancelled: true });
  const kept = fs.statSync(path.join(models.dir, 'tiny.gguf.part')).size;
  assert.ok(kept > 0 && kept < BODY.length);
  assert.equal((await models.list()).models[0].state, 'partial');

  const resumed = server();
  assert.deepEqual(await localModels(dir, { catalog: [entry()], get: resumed.get }).download('tiny'), { installed: true });
  assert.equal(resumed.seen[1].range, `bytes=${kept}-`);

  fs.rmSync(path.join(models.dir, 'tiny.gguf'));
  fs.writeFileSync(path.join(models.dir, 'tiny.gguf.part'), BODY.subarray(0, 700));
  assert.deepEqual(await localModels(dir, { catalog: [entry()], get: server({ ignoreRange: true }).get }).download('tiny'), { installed: true },
    'a server that ignores the range sends the whole file, and the check still passes');
});

test('remove deletes the model and any partial download', async () => {
  const models = localModels(home(), { catalog: [entry()], get: server().get });
  await models.download('tiny');
  fs.writeFileSync(path.join(models.dir, 'tiny.gguf.part'), 'leftover');
  await models.remove('tiny');
  assert.deepEqual(fs.readdirSync(models.dir), []);
  assert.equal((await models.list()).models[0].state, 'absent');
});

test('only HTTPS, only known models, and memory is judged against this Mac', async () => {
  const models = localModels(home(), { catalog: [entry({ repo: 'x', revision: 'y' }), entry({ id: 'huge', memory: 4096 })], get: server().get });
  await assert.rejects(models.download('nope'), /Unknown model/);
  const { models: listed, memory } = await models.list();
  assert.ok(memory > 0);
  assert.deepEqual(listed.map((m) => m.suits), [true, false]);
  const plain = localModels(home(), { catalog: [entry()], get: (url, o, cb) => { const r = Readable.from([]); r.statusCode = 302; r.headers = { location: 'http://cdn.example/x' }; setImmediate(() => cb(r)); return { on() { return this; } }; } });
  await assert.rejects(plain.download('tiny'), /HTTPS only/);
});
