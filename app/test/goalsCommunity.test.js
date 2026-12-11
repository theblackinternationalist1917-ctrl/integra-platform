'use strict';
/* The community hub as Integra reads it: only its own index and the files that index pins, each
   exactly as reviewed; the last list kept for when the hub cannot be reached. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { community, cleanIndex, registryBase, slug, sha256, LIMITS, HUB } = require('../src/main/goals/community.js');

const BASE = 'https://hub.test/';
const env = { INTEGRA_PLAN_REGISTRY: BASE };
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'integra-community-'));
const PLAN = Buffer.from('the reviewed plan');
const entry = (over = {}) => ({ file: 'plans/biochem.integraplan', sha256: sha256(PLAN), author: 'alice', title: 'Biochem', summary: 'Enzymes', goals: 4, sets: 2, ...over });
const index = (plans = [entry()], removed = []) => ({ format: 'integra.community', version: 1, updated: '2026-10-01', plans, removed });

/** A hub that answers from `routes` (url → [status, body, headers]) and records what was asked. */
function fakeHub(routes) {
  const asked = [];
  const fetch = async (url, options) => {
    asked.push({ url, options });
    const route = routes[url];
    if (!route) throw new TypeError('fetch failed');
    const [status, body, headers = {}] = typeof route === 'function' ? route(options) : route;
    return new Response(status === 304 ? null : (Buffer.isBuffer(body) ? body : JSON.stringify(body)), { status, headers });
  };
  return { fetch, asked };
}

test('the list is read from the hub, cleaned, and kept', async () => {
  const bad = [entry({ file: 'plans/../../x.integraplan' }), entry({ file: 'https://evil.test/x.integraplan' }), entry({ file: 'plans/UPPER.integraplan' }),
    entry({ sha256: 'nope' }), entry({ author: 'bad author!' }), entry()];
  const hub = fakeHub({ [`${BASE}community-plans.json`]: [200, index([entry({ title: 'Biochem\u202e evil' }), ...bad])] });
  const dir = await tmp();
  const got = await community({ cacheDir: dir, fetch: hub.fetch, env }).list();
  assert.equal(got.ok, true);
  assert.deepEqual(got.plans.map((p) => [p.id, p.title]), [['biochem', 'Biochem  evil']], 'bad entries and duplicates dropped, control characters removed');
  assert.equal(hub.asked[0].options.redirect, 'error');
  assert.ok(JSON.parse(await fs.readFile(path.join(dir, 'community.json'), 'utf8')).plans.length === 1);
});

test('unchanged lists are not fetched again, and an unreachable hub shows the last list, marked stale', async () => {
  const dir = await tmp();
  let calls = 0;
  const hub = fakeHub({ [`${BASE}community-plans.json`]: (options) => (calls++ ? [304, null] : [200, index(), { etag: '"v1"' }]) });
  await community({ cacheDir: dir, fetch: hub.fetch, env }).list();
  const again = await community({ cacheDir: dir, fetch: hub.fetch, env }).list();
  assert.equal(hub.asked[1].options.headers['If-None-Match'], '"v1"');
  assert.equal(again.plans.length, 1);
  const offline = await community({ cacheDir: dir, fetch: fakeHub({}).fetch, env }).list();
  assert.equal(offline.stale, true);
  assert.equal(offline.plans[0].id, 'biochem');
  const never = await community({ cacheDir: await tmp(), fetch: fakeHub({}).fetch, env }).list();
  assert.equal(never.ok, false);
  assert.match(never.reason, /could not be reached/);
});

test('a download must be exactly the reviewed file, from the hub, and not too large', async () => {
  const dir = await tmp();
  const list = { [`${BASE}community-plans.json`]: [200, index()] };
  const good = fakeHub({ ...list, [`${BASE}plans/biochem.integraplan`]: [200, PLAN] });
  const c = community({ cacheDir: dir, fetch: good.fetch, env });
  await c.list();
  const { bytes, entry: e } = await c.download('biochem');
  assert.equal(bytes.toString(), 'the reviewed plan');
  assert.equal(e.author, 'alice');
  const swapped = community({ cacheDir: dir, fetch: fakeHub({ [`${BASE}plans/biochem.integraplan`]: [200, Buffer.from('something else')] }).fetch, env });
  await assert.rejects(swapped.download('biochem'), /not the file that was reviewed/);
  const huge = community({ cacheDir: dir, fetch: fakeHub({ [`${BASE}plans/biochem.integraplan`]: [200, Buffer.alloc(8), { 'content-length': String(LIMITS.plan + 1) }] }).fetch, env });
  await assert.rejects(huge.download('biochem'), /larger than 25 MB/);
  const streamed = community({ cacheDir: dir, fetch: fakeHub({ [`${BASE}plans/biochem.integraplan`]: [200, Buffer.alloc(LIMITS.plan + 1)] }).fetch, env });
  await assert.rejects(streamed.download('biochem'), /larger than 25 MB/);
  await assert.rejects(c.download('not-listed'), /no longer listed/);
});

test('a plan file shared directly is recognised as a listed plan, a removed one, or neither', async () => {
  const dir = await tmp();
  const removedBytes = Buffer.from('taken down');
  const hub = fakeHub({ [`${BASE}community-plans.json`]: [200, index([entry()], [{ sha256: sha256(removedBytes), title: 'Bad', reason: 'misleading' }])] });
  const c = community({ cacheDir: dir, fetch: hub.fetch, env });
  assert.equal(await c.recognise(PLAN), null, 'nothing known before the list has been seen');
  await c.list();
  assert.deepEqual([(await c.recognise(PLAN)).listed, (await c.recognise(PLAN)).author], [true, 'alice']);
  assert.deepEqual(await c.recognise(removedBytes), { removed: true, sha256: sha256(removedBytes), title: 'Bad', reason: 'misleading' });
  assert.equal(await c.recognise(Buffer.from('anything else')), null);
});

test('the hub is the project’s repository unless a test names another', () => {
  assert.equal(registryBase({}), 'https://raw.githubusercontent.com/theblackinternationalist1917-ctrl/integra-plans/main/');
});

test('with no hub set up, Integra says so rather than guessing one', async (t) => {
  const owner = HUB.owner;
  HUB.owner = '';
  t.after(() => { HUB.owner = owner; });
  assert.equal(registryBase({}), null);
  assert.equal(registryBase({ INTEGRA_PLAN_REGISTRY: 'http://127.0.0.1:9' }), 'http://127.0.0.1:9/');
  assert.equal(registryBase({ INTEGRA_PLAN_HUB: 'someone/plans' }), 'https://raw.githubusercontent.com/someone/plans/main/');
  assert.equal(registryBase({ INTEGRA_PLAN_HUB: '../evil' }), null, 'a malformed name is no hub');
  const got = await community({ cacheDir: await tmp(), fetch: () => assert.fail('no request'), env: {} }).list();
  assert.deepEqual(got, { ok: false, reason: 'The community hub is not set up in this copy of Integra yet.' });
  assert.throws(() => cleanIndex({ format: 'other' }), /damaged/);
});

test('a plan title becomes the file name the hub expects', () => {
  assert.equal(slug('Biochem: Enzymes & Kinetics (2026)'), 'biochem-enzymes-kinetics-2026');
  assert.equal(slug('Café crème'), 'cafe-creme');
  assert.equal(slug('!!!'), 'plan');
  assert.match(`plans/${slug('x'.repeat(200))}.integraplan`, /^plans\/[a-z0-9][a-z0-9-]{1,62}\.integraplan$/);
});

test('offline cache cannot bypass registry path and checksum validation', async t => {
  const dir = await tmp(); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'community.json'), JSON.stringify({ plans: [
    { ...entry(), id: 'biochem', file: '../outside.integraplan' }, entry({ file: 'https://evil.test/x' }),
    entry({ sha256: 'invalid' })], removed: 'malformed' }));
  const hub = fakeHub({}), c = community({ cacheDir: dir, fetch: hub.fetch, env });
  const list = await c.list(); assert.equal(list.stale, true); assert.deepEqual(list.plans, []);
  await assert.rejects(c.download('biochem'), /no longer listed/);
  assert.equal(hub.asked.length, 1, 'cache cannot cause an unlisted download');
});
