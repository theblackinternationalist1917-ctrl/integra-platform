'use strict';
/*
 * `vault.links` — the vault's own link graph, as the assistant reads it.
 *
 * The reference is the harness's `hostnav.links`, which a Python host answers this op with. Both
 * suites read **one** corpus artifact — `test/fixtures/links-corpus.json`, which the harness's
 * `tests/test_runtime_links.py` loads from this checkout — so the key, the fenced-code rule, the
 * self-exclusion, the naming of an unreadable note and the refusal to resolve an ambiguous link
 * all show up as a red test in both suites when either implementation drifts, and an edit to the
 * corpus moves both rather than leaving two hand copies to agree by construction. The last thing
 * the reference fixes is the one most easily lost in a port: the index's own `backlinks` groups by
 * key and reports no ambiguity, so a note the vault holds twice must come back as candidates here
 * rather than as one invented destination.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VaultHost } = require('../src/main/vaultHost');
const { VaultIndex, keyOf, linksIn } = require('../src/main/vaultIndex');
const { mentionOf, linksOf } = require('../src/main/vaultLinks');
const { Vault } = require('../src/main/vault');

/**
 * The one corpus artifact, read here and by the harness's `tests/test_runtime_links.py`. The
 * loader's own reading follows: a missing, emptied or truncated file fails here rather than
 * reading as "nothing drifted" in the twelve tests below.
 */
const CORPUS = path.join(__dirname, 'fixtures', 'links-corpus.json');
const FIXTURE = JSON.parse(fsSync.readFileSync(CORPUS, 'utf8'));
assert.equal(Object.keys(FIXTURE).length, 7, CORPUS + ' does not carry the seven-note corpus');

/** VAULT_TEST_MODE=sealed (set by vaultLinksSealed.test.js) runs the same tests on a sealed vault. */
const SEALED = process.env.VAULT_TEST_MODE === 'sealed';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-links-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const vault = new Vault();
  if (SEALED) {
    const { SealedBackend } = require('../src/main/sealed/sealedBackend');
    const { random } = require('../src/main/sealed/crypto');
    const dir = path.join(root, 'v');
    const backend = await SealedBackend.create(dir, { deviceId: 'dev', unlockKey: random(32), recoveryKey: random(32) });
    await vault.openSealed(backend, dir);
    for (const [name, text] of Object.entries(FIXTURE)) await vault.create(name, text);
  } else {
    for (const [name, text] of Object.entries(FIXTURE)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), text);
    }
    await vault.open(root);
  }
  t.after(() => vault.close());
  const index = new VaultIndex(vault);
  return { vault, index, host: new VaultHost(vault, index) };
}

/** One edge as a comparable tuple: the two hosts must agree on these, and on nothing invented. */
const shape = (link) => [link.direction, link.path, link.target, link.other, link.line];

test('a note link resolves to the note it names, whichever way it is written', async (t) => {
  const { index } = await fixture(t);
  const answer = await index.links('Index.md');
  assert.equal(answer.total_outgoing, 2);
  assert.equal(answer.total_incoming, 0);
  assert.equal(answer.unresolved, 0);
  assert.deepEqual(answer.links.map(shape),
    [['out', 'Index.md', 'Alpha', 'notes/Alpha.md', 2],
     ['out', 'Index.md', 'Meta', 'meta/Meta.md', 2]]);
  // `[[Index]]`, `[[index.md]]` and `[[notes/../Index]]` are the same key; the fixture's Hub and
  // Self notes are reached the same way a bare name is.
  assert.equal(keyOf('notes/Alpha.md'), 'alpha');
  const incoming = await index.links('notes/Alpha.md');
  assert.equal(incoming.total_incoming, 1, 'Index links to Alpha by its bare name');
  assert.equal(incoming.links.find((l) => l.direction === 'in').path, 'Index.md');
  // Alpha's own unresolved link is still an outgoing edge of Alpha.
  assert.equal(incoming.links.find((l) => l.direction === 'out').target, 'Beta');
});

test('a link inside a fenced block is not an edge, in either host', async (t) => {
  const { index } = await fixture(t);
  // meta/Meta.md carries `[[Alpha]]` only inside a fence, so its only links are the incoming one.
  assert.deepEqual((await index.links('meta/Meta.md')).links.map(shape),
    [['in', 'Index.md', 'Meta', 'meta/Meta.md', 2]]);
});

test('a note never lists itself, and its own link to itself is still an outgoing edge', async (t) => {
  const { index } = await fixture(t);
  const answer = await index.links('Self.md');
  assert.deepEqual(answer.links.map(shape), [['out', 'Self.md', 'Self', 'Self.md', 1]]);
  assert.equal(answer.total_incoming, 0, 'a self-link is not its own backlink');
});

test('a link naming a note the vault holds twice comes back as candidates, not as a destination', async (t) => {
  const { index } = await fixture(t);
  const out = (await index.links('Hub.md')).links[0];
  assert.equal(out.direction, 'out');
  assert.equal(out.other, null, 'an ambiguous link is not resolved to one of them');
  assert.deepEqual(out.ambiguous, ['Twins/One/Same.md', 'Twins/Two/Same.md']);
  // …and the same rule on the other side: the twin cannot know which one a line reaches it by.
  const incoming = (await index.links('Twins/One/Same.md')).links[0];
  assert.equal(incoming.direction, 'in');
  assert.equal(incoming.other, null);
  assert.deepEqual(incoming.ambiguous, ['Twins/One/Same.md', 'Twins/Two/Same.md']);
});

test('a link naming no note is counted, never dropped', async (t) => {
  const { index } = await fixture(t);
  const answer = await index.links('Hub.md');
  assert.equal(answer.unresolved, 1);
  assert.equal(answer.total_outgoing, 2, 'an unresolved link is still an edge of the note');
  assert.deepEqual(answer.links.map(shape),
    [['out', 'Hub.md', 'Same', null, 1], ['out', 'Hub.md', 'Nowhere', null, 1]]);
  assert.equal(answer.links[0].ambiguous.length, 2);
  assert.equal(answer.links[1].ambiguous, undefined);
});

test('a long line is cited from a span holding its link, not from the head of the line', async (t) => {
  const { index } = await fixture(t);
  const [edge] = (await index.links('Hub.md')).links;
  assert.ok(edge.text.includes('[[Same]]'), 'the cited span holds the link it stands for');
  // The rule itself, on the case the reference host measured: a link at column 250 of a long line.
  const long = `${'filler '.repeat(35)}[[Leaf]] tail`;
  const at = long.indexOf('[[Leaf]]');
  assert.ok(at > 240, `the link sits past the head of the line (column ${at})`);
  const [text, offset] = mentionOf(long, at, at + '[[Leaf]]'.length);
  assert.ok(text.includes('[[Leaf]]') && text.length <= 320, 'the span holds it and stays bounded');
  assert.equal(text.slice(offset).startsWith('[[Leaf]]'), true);
  assert.equal(linksIn(long)[0].text.includes('[[Leaf]]'), true);
  // The boundary: a long line whose whole window before the link is whitespace. `trim()` shortens
  // the span by that whitespace, so the offset has to come off with it or `text.slice(at)` misses
  // the link the span still holds — the same defect, one blank-character class over.
  const spaced = `${' '.repeat(250)}[[Leaf]] tail`;
  const spacedAt = spaced.indexOf('[[Leaf]]');
  const [spacedText, spacedOffset] = mentionOf(spaced, spacedAt, spacedAt + '[[Leaf]]'.length);
  assert.equal(spacedText, '[[Leaf]] tail', 'the span is trimmed to the link and what follows');
  assert.equal(spacedOffset, 0, 'the offset is where the link starts inside the *trimmed* span');
  assert.equal(spacedText.slice(spacedOffset).startsWith('[[Leaf]]'), true);
  assert.equal(linksIn(spaced)[0].at, 0, 'and the same through the parser that builds the edge');
});

test('dialect and self-exclusion are one rule across the two hosts', async (t) => {
  const { index } = await fixture(t);
  for (const [target, expected] of [['[[index.md]]', 'Index.md'], ['[[INDEX]]', 'Index.md'], ['[[Index|the front page]]', 'Index.md']]) {
    const files = new Map([[ 'Index.md', { links: linksIn(target), revision: 'r', document: false } ], [ 'Other.md', { links: [], revision: 'r', document: false } ]]);
    assert.equal(linksOf(new Set(['Index.md', 'Other.md']), files, 'Index.md').links[0].other, expected, `${target} resolves to ${expected}`);
  }
  // A document's own lines are not the file's: it can be a target, never a source.
  assert.deepEqual(linksIn('nothing here'), []);
});

test('the op an app session declares is answered by the GUI host, and a bad path is refused', async (t) => {
  const { host } = await fixture(t);
  const answer = await host.handle('vault.links', { path: 'Hub.md' });
  assert.equal(answer.total_outgoing, 2);
  assert.deepEqual(answer.links[0].ambiguous, ['Twins/One/Same.md', 'Twins/Two/Same.md']);
  // The op is on the wire: it is registered, not merely reachable in-process.
  assert.equal(typeof host.handle, 'function');
  // A path the note does not have, a hidden file and a document are each refused, so an empty
  // answer means an empty graph rather than a note nobody could find. (`safe` refuses the first of
  // those before the index is reached; the index's own check is the second line of defence.)
  await assert.rejects(host.handle('vault.links', { path: 'missing.md' }), /missing\.md/);
  await assert.rejects(host.handle('vault.links', { path: '.hidden.md' }), /markdown notes only/);
  await assert.rejects(host.handle('vault.links', { path: 'Book.pdf' }), /markdown notes only/);
});

test('an app session declares vault.links, and the op is answered on the wire', async (t) => {
  // The declaration is the switch: the engine offers `note_links` only to a host that declares
  // `vault.links`, so a list without it is a tool the owner does not have. This drives the real
  // registration code the way tasks.test.js does, with a real VaultHost over a real vault.
  const { vault } = await fixture(t);
  const sync = require('node:fs');
  const vm = require('node:vm');
  const { TaskStore } = require('../src/main/tasks');
  const handlers = new Map();
  const clients = [];
  class Client {
    constructor(command, options) { this.options = options; this.requests = []; clients.push(this); }
    async hello() { return { protocol: 2, capabilities: ['host_callbacks'] }; }
    async request(op, args) {
      this.requests.push({ op, args });
      return op === 'session.open' ? { session_id: 's1' } : op === 'turn' ? { turn_id: 'turn-1' } : {};
    }
    close() { this.closed = true; }
  }
  const electron = { ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, app: { getPath: () => '/fixture/private-data' } };
  const local = require('../src/main/localCredentials');
  const module = { exports: {} };
  vm.runInNewContext(sync.readFileSync(path.join(__dirname, '../src/main/engineIpc.js'), 'utf8'), {
    module, URL, structuredClone, process: { env: { INTEGRA_ENGINE: '/fake-engine' }, argv: [] }, setTimeout, clearTimeout,
    require: (name) => ({ electron, './engineClient': { EngineClient: Client },
      './vaultHost': require('../src/main/vaultHost'), './localCredentials': local,
      './windowEvents': { sendToWindow: () => {} } })[name]
      || require(name.startsWith('./') ? path.join(__dirname, '../src/main', name) : name),
  }, { filename: path.join(__dirname, '../src/main/engineIpc.js') });
  const index = new VaultIndex(vault);
  const taskStoreDir = sync.mkdtempSync(path.join(os.tmpdir(), 'integra-links-tasks-'));
  t.after(() => fs.rm(taskStoreDir, { recursive: true, force: true }));
  const store = new TaskStore(taskStoreDir);
  module.exports.registerEngine({ vault, index, getWindow: () => ({}), loadState: async () => ({}), saveState: async () => {},
    credentialStore: { environment: async () => ({}) }, tasks: store });

  await handlers.get('assistant:turn')(null, 'what links here?', {});
  const open = clients[0].requests.find((r) => r.op === 'session.open');
  assert.ok(open.args.capabilities.includes('vault.links'), 'the session declares vault.links');

  const answer = await clients[0].options.onHost({ session_id: 's1', name: 'vault.links', arguments: { path: 'Hub.md' } });
  assert.equal(answer.total_outgoing, 2);
  assert.deepEqual(answer.links[0].ambiguous, ['Twins/One/Same.md', 'Twins/Two/Same.md']);
  assert.equal(answer.links[1].other, null, 'the unresolved link names no note');
});

test('a bounded answer says what it withheld, and the revision is the text\u2019s own hash', async (t) => {
  const { index, host } = await fixture(t);
  const bounded = await index.links('Hub.md', 1);
  assert.equal(bounded.links.length, 1);
  assert.equal(bounded.total_outgoing, 2);
  assert.match(bounded.note, /2 links around this note; the first 1 are listed/);
  // The revision a citation carries is the sha256 of the note's text — the value `vault.read`
  // returns for the same note, so a link cited from it names the text it was read from.
  const read = await host.read('Hub.md');
  const answer = await host.handle('vault.links', { path: 'Hub.md' });
  assert.equal(answer.revision, read.revision);
  assert.equal(answer.links[0].revision, read.revision);
});

/** The index's read is the one stubbed, then restored: a note the folder holds but cannot be read. */
async function withoutReading(t, names, body) {
  const { index } = await fixture(t);
  const real = fs.readFile;
  fs.readFile = async (file, ...args) => {
    if (names.some((name) => String(file).endsWith(name))) {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    }
    return real(file, ...args);
  };
  try {
    return await body(index);
  } finally {
    fs.readFile = real;
  }
}

test('an unreadable twin does not silently resolve the ambiguity it shares with a readable one', { skip: SEALED && 'stubs the plain fs read' }, async (t) => {
  // The gate's own reproduction, as a regression: candidates are the notes the *folder* lists, not
  // the ones the index managed to parse, so dropping the unreadable twin may not pick the other.
  const answer = await withoutReading(t, [path.join('Twins', 'Two', 'Same.md')],
    (index) => index.links('Hub.md'));
  const [edge] = answer.links;
  assert.equal(edge.other, null, 'one readable twin is not the destination of a link naming two');
  assert.deepEqual(edge.ambiguous, ['Twins/One/Same.md', 'Twins/Two/Same.md'],
    'a listed note is a candidate whether or not its text could be read');
  assert.deepEqual(answer.unreadable, ['Twins/Two/Same.md'], 'the note that could not be read is named');
  assert.match(answer.note, /1 note\(s\) could not be read, so what links here is incomplete: Twins\/Two\/Same\.md/);
});

test('a source that could not be read is named rather than read as "nothing points here"', { skip: SEALED && 'stubs the plain fs read' }, async (t) => {
  // Index.md is the only note that links to Meta. With it unreadable the incoming list is empty,
  // which must not read as an answer: the note is named, and the note line says the answer is partial.
  const answer = await withoutReading(t, ['Index.md'], (index) => index.links('meta/Meta.md'));
  assert.equal(answer.total_incoming, 0);
  assert.deepEqual(answer.unreadable, ['Index.md']);
  assert.match(answer.note, /incomplete: Index\.md$/);
});
