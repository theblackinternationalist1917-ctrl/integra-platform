import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { mountModule } from '../src/host.js';

test('an existing Integra peer relays an unfamiliar module record while the author is offline', async t => {
  const checkout = process.env.INTEGRA_CHECKOUT;
  assert.ok(checkout, 'Set INTEGRA_CHECKOUT to the existing Integra source checkout with dependencies installed');
  const root = resolve(checkout);
  const require = createRequire(join(root, 'package.json'));
  const { room, connect, until } = require('./test/collabRoom.js');
  const { wikilink } = await import(pathToFileURL(join(root, 'src/renderer/js/refsLinks.js')));
  const manifest = JSON.parse(readFileSync(new URL('../examples/bulletin/module.json', import.meta.url)));
  const group = await room(t);
  const author = await group.member('author');
  const relay = await group.member('relay');
  const reader = await group.member('reader');
  const first = connect(author, relay);
  const moduleFor = (peer, definition = manifest) => mountModule(definition, {
    create: (path, bytes) => peer.vault.create(path, bytes),
    read: peer.read
  }, (_, action) => peer !== reader || action === 'read');
  const fields = { title: 'Test the new module', description: 'No module handler on the relay.' };
  const item = await moduleFor(author).create(fields);
  const journal = { ...manifest, id: 'field.journal', record: { kind: 'observation', fields: ['body'] } };
  const observation = await moduleFor(author, journal).create({ body: 'Second schema on the same relay' });
  assert.equal(item.link, wikilink(item.path));
  await until(() => relay.read(item.path));
  await until(() => relay.read(observation.path));
  first.close();
  await until(() => author.online().length === 0);
  connect(relay, reader);
  await until(() => reader.read(item.path));
  await until(() => reader.read(observation.path));
  assert.deepEqual(await moduleFor(reader, journal).read(observation.recordId), { body: 'Second schema on the same relay' });
  assert.equal(await moduleFor(reader).read(observation.recordId), null);
  await assert.rejects(moduleFor(reader).create(fields), /Permission denied/);
  assert.deepEqual(await moduleFor(reader).read(item.recordId), fields);
  const { filesResolver } = require('./src/main/refs/files.js');
  const files = filesResolver(reader.vault);
  const ref = { kind: 'file', path: item.path };
  assert.equal((await files.resolve(ref)).access, 'ok');
  assert.equal(files.open(ref).args.path, item.path);
});
