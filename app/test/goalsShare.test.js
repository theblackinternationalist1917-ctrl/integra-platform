'use strict';
/* Sharing a plan as a file: what leaves (the plan, never the person's use of it), and what an
   import will and will not do with a file from a stranger. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { GoalStore, walk } = require('../src/main/goals/store.js');
const { goalsAi } = require('../src/main/goals/ai.js');
const share = require('../src/main/goals/share.js');

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'integra-share-'));
const fresh = async () => new GoalStore(await tmp());
const nodes = (plan) => [...walk(plan.children)].map((h) => h.node);
const gz = (value) => zlib.gzipSync(Buffer.from(JSON.stringify(value)));
const b64 = (text) => Buffer.from(text).toString('base64');
const TODAY = share.dayOf(new Date(2026, 9, 1).getTime());
const plain = (goals, extra = {}) => ({ format: share.FORMAT, version: 1, plan: { title: 'Shared', goals, ...extra.plan }, files: extra.files || [] });

const CHOICE = { id: 'q1', type: 'choice', prompt: 'Which enzyme?', choices: ['Amylase', 'Lipase', 'Pepsin'], answer: 2, explanation: 'Stomach.' };
const NUMERIC = { id: 'q2', type: 'numeric', prompt: 'Km in mM?', answer: 2.5, tolerance: 0.1 };
const SHORT = { id: 'q3', type: 'short', prompt: 'Why?', answer: 'Because.', rubric: 'Says because' };

/** A used plan: progress, a note, an attempt, a spare, a vault note, an outside PDF and a script. */
async function used() {
  const store = await fresh();
  const vault = await tmp();
  const outside = await tmp();
  await fs.writeFile(path.join(vault, 'Enzymes.md'), '# Enzymes\n\nPepsin works in the stomach.');
  await fs.writeFile(path.join(outside, 'Kinetics.pdf'), '%PDF-1.4 kinetics');
  await fs.writeFile(path.join(outside, 'setup.command'), '#!/bin/sh\necho hi');
  const saved = await store.save({ title: 'Biochem', mode: 'ai', offline: true, request: 'my secret request', created: 0,
    children: [{ title: 'Read', due: '2026-10-05', status: 'done', note: 'private thoughts', children: [
      { title: 'Quiz one', kind: 'problems', due: '2026-10-08T09:30' },
      { title: 'Quiz two', kind: 'problems' },
    ] }] });
  const [read, one, two] = nodes(saved).map((n) => n.id);
  await store.update(saved.id, (p) => {
    const [r, a, b] = nodes(p);
    r.materials = [{ path: 'Enzymes.md', name: 'Enzymes.md', vault }, { path: path.join(outside, 'Kinetics.pdf'), name: 'Kinetics.pdf', external: true },
      { path: path.join(outside, 'setup.command'), name: 'setup.command', external: true }];
    a.set = { id: 's1', difficulty: 'standard', problems: [CHOICE, NUMERIC] };
    a.spare = { id: 's2', difficulty: 'standard', problems: [{ ...CHOICE, prompt: 'Which other enzyme?' }] };
    b.attempts = [{ id: 'a1', at: 1, problems: [NUMERIC], answers: { q2: '2.5' }, results: {}, disputes: [], score: 1, total: 1, pass: true }];
    b.status = 'done';
    p.created = new Date(2026, 9, 1).getTime();
  });
  await store.saveMaterial(saved.id, [{ name: 'Lecture 3', text: 'Enzymes lower activation energy.' }]);
  return { store, plan: await store.raw(saved.id), ids: { read, one, two }, outside, vault };
}

test('an export holds the plan and none of what the sender did with it', async () => {
  const { store, plan, outside, vault } = await used();
  const { pkg, summary } = await share.pack(plan, await store.material(plan.id), { vaults: [vault] });
  const text = zlib.gunzipSync(share.encode(pkg)).toString();
  for (const secret of ['my secret request', 'private thoughts', outside, vault, os.homedir(), '"status"', '"attempts"', '"answers"']) {
    assert.ok(!text.includes(secret), `leaks ${secret}`);
  }
  assert.deepEqual(summary.files, ['Enzymes.md', 'Kinetics.pdf']);
  assert.deepEqual(summary.skipped.map((s) => s.name), ['setup.command']);
  assert.equal(summary.sets, 3, 'the set, the spare, and the set already attempted');
  assert.deepEqual(summary.sources, ['Lecture 3']);
});

test('an import adds a fresh plan dated from today, its keys kept from the page, its files in a new folder', async () => {
  const { store, plan, vault: from } = await used();
  const { pkg } = await share.pack(plan, await store.material(plan.id), { vaults: [from] });
  const other = await fresh();
  const vault = await tmp();
  await fs.mkdir(path.join(vault, 'Biochem')); // taken: the import must not write into it
  const unpacked = share.unpack(share.encode(pkg), { today: TODAY });
  const { id, folder } = await share.install(other, unpacked, { vaultRoot: vault });
  assert.equal(folder, path.join(vault, 'Biochem 2'));
  assert.deepEqual((await fs.readdir(path.join(vault, 'Biochem'))), []);
  const got = await other.raw(id);
  const [read, one, two] = nodes(got);
  assert.ok(nodes(got).every((n) => n.status === 'open' && !n.note && !n.attempts.length));
  assert.equal(got.request, '');
  assert.equal(read.due, '2026-10-05', 'created counts as day 0 when it is earlier than any date');
  assert.equal(one.due, '2026-10-08T09:30');
  assert.deepEqual(read.materials.map((m) => [m.path, m.vault]), [['Biochem 2/Enzymes.md', vault], ['Biochem 2/Kinetics.pdf', vault]]);
  assert.equal(await fs.readFile(path.join(vault, 'Biochem 2', 'Enzymes.md'), 'utf8'), '# Enzymes\n\nPepsin works in the stomach.');
  assert.equal(one.set.problems[0].answer, 2);
  assert.ok(one.spare, 'the spare travels too');
  assert.equal(two.set.problems[0].answer, 2.5, 'a set the sender has seen is new to the recipient');
  const shown = (await other.list())[0];
  assert.equal(nodes(shown)[1].set.problems[0].answer, undefined, 'the page never sees a key');
  assert.deepEqual(await other.material(id), [{ name: 'Lecture 3', text: 'Enzymes lower activation energy.' }]);
  // Graded here by comparison, with no AI at all.
  const ai = goalsAi({ engine: {}, store: other, vault: { isOpen: false } });
  const { attempt } = await ai.submit(id, one.id, { q1: '2', q2: '2.45' });
  assert.equal(attempt.pass, true);
});

test('a note is read only from a vault Integra knows, whatever vault the page recorded', async () => {
  const { plan } = await used();
  const { summary } = await share.pack(plan, []);
  assert.deepEqual(summary.files, ['Kinetics.pdf']);
  assert.deepEqual(summary.skipped.map((s) => [s.name, s.why]), [['Enzymes.md', 'in a vault Integra no longer knows'], ['setup.command', 'not a kind of file Integra shares']]);
});

test('with no vault open, files go with Integra’s plans as outside files', async () => {
  const { store, plan, vault } = await used();
  const other = await fresh();
  const { id, folder } = await share.install(other, share.unpack(share.encode((await share.pack(plan, [], { vaults: [vault] })).pkg)));
  assert.equal(folder, path.join(other.dir, 'files', id));
  const [read] = nodes(await other.raw(id));
  assert.ok(read.materials.every((m) => m.external && m.path.startsWith(folder + path.sep)));
});

test('a package names files, never paths: nothing is written outside the new folder, and nothing runnable', async () => {
  const names = ['../../escape.md', '/etc/passwd.md', '..\\up.md', 'a/b.md', '.hidden.md', 'run.command', 'Tool.app', 'x.sh',
    'page.html', 'pic.svg', 'ok.md', 'OK.md', `bell\u0007.md`, 'invoice\u202Efdp.command', 'report\u202Edm.pdf'];
  const files = names.map((name) => ({ name, data: b64(`body of ${name}`) }));
  const goals = [{ title: 'G', files: names.map((_, i) => i), materials: [{ path: '/Applications/Calculator.app', external: true }] }];
  const vault = await tmp();
  const store = await fresh();
  const unpacked = share.unpack(gz(plain(goals, { files })));
  assert.deepEqual(unpacked.files.map((f) => f.name), ['escape.md', 'etcpasswd.md', 'up.md', 'ab.md', 'hidden.md', 'ok.md', 'OK.md', 'bell.md', 'reportdm.pdf']);
  assert.deepEqual(unpacked.skipped.map((s) => s.name), ['run.command', 'Tool.app', 'x.sh', 'page.html', 'pic.svg', 'invoice\u202Efdp.command']);
  const { id, folder } = await share.install(store, unpacked, { vaultRoot: vault });
  assert.deepEqual((await fs.readdir(vault)), ['Shared']);
  assert.deepEqual((await fs.readdir(folder)).sort(), ['OK 2.md', 'ab.md', 'bell.md', 'escape.md', 'etcpasswd.md', 'hidden.md', 'ok.md', 'reportdm.pdf', 'up.md']);
  const [g] = nodes(await store.raw(id));
  assert.ok(g.materials.every((m) => !m.external && m.vault === vault && m.path.startsWith('Shared/')), 'a path in the package is never a material');
});

test('answers are rebuilt from their type; a question that cannot be graded is dropped', () => {
  const set = { difficulty: 'impossible', problems: [
    CHOICE, { ...CHOICE, answer: 7 }, { ...CHOICE, answer: '2' }, { ...CHOICE, choices: ['only'] },
    NUMERIC, { ...NUMERIC, answer: 'NaN' }, { ...NUMERIC, answer: Infinity }, { ...NUMERIC, tolerance: -3 },
    SHORT, { type: 'essay', prompt: 'x' }, { ...CHOICE, prompt: '   ' }, JSON.parse(`{"__proto__": {"polluted": true}, "extra": "field", ${JSON.stringify(CHOICE).slice(1)}`),
  ] };
  const got = share.unpack(gz(plain([{ title: 'Q', kind: 'problems', sets: [set] }], { plan: { ai: true } })));
  const [only] = [...got.extras.values()];
  const problems = only.sets[0].problems;
  assert.equal(only.sets[0].difficulty, 'standard');
  assert.deepEqual(problems.map((p) => p.type), ['choice', 'numeric', 'numeric', 'short', 'choice']);
  assert.deepEqual(problems.map((p) => p.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
  assert.equal(problems[2].tolerance, 3);
  assert.equal(problems[4].extra, undefined);
  assert.equal({}.polluted, undefined);
  const offline = share.unpack(gz(plain([{ title: 'Q', kind: 'problems', sets: [set] }], { plan: { ai: true, offline: true } })));
  assert.ok(![...offline.extras.values()][0].sets[0].problems.some((p) => p.type === 'short'), 'an offline plan carries nothing it cannot grade');
});

test('a file that is not a plan, is damaged, too large or too new is refused in words', () => {
  assert.throws(() => share.unpack(Buffer.from('hello')), /not an Integra plan/);
  assert.throws(() => share.unpack(gz({ format: 'other', plan: {} })), /not an Integra plan/);
  assert.throws(() => share.unpack(gz({ ...plain([{ title: 'x' }]), version: 3 })), /newer Integra/);
  assert.throws(() => share.unpack(gz(plain([]))), /no goals/);
  const bomb = zlib.gzipSync(Buffer.alloc(share.LIMITS.unpacked + 1, 32));
  assert.ok(bomb.length < 1024 * 1024);
  assert.throws(() => share.unpack(bomb), /more than a shared plan/);
});

test('size and shape are bounded: depth, goal count, dates, and files over their limits', () => {
  let deep = { title: 'leaf' };
  for (let i = 0; i < 50; i += 1) deep = { title: `level ${i}`, children: [deep] };
  const got = share.unpack(gz(plain([deep])), { today: TODAY });
  assert.equal(got.summary.goals, share.LIMITS.depth + 1);
  const wide = Array.from({ length: 60 }, () => ({ title: 'b', children: Array.from({ length: 200 }, () => ({ title: 'g' })) }));
  assert.equal(share.unpack(gz(plain(wide))).summary.goals, share.LIMITS.goals);
  const dated = share.unpack(gz(plain([{ title: 'a', day: -4 }, { title: 'b', day: 99999 }, { title: 'c', day: 3, time: '25:00' }, { title: 'd', day: 1, time: '07:15' }])), { today: TODAY });
  assert.deepEqual(dated.input.children.map((c) => c.due), [null, null, '2026-10-04', '2026-10-02T07:15']);
  const big = share.unpack(gz(plain([{ title: 'a' }], { files: [{ name: 'big.pdf', data: Buffer.alloc(share.LIMITS.file + 1).toString('base64') }, { name: 'bad.pdf', data: '<<not base64>>' }] })));
  assert.deepEqual(big.skipped.map((s) => s.why), ['too large', 'damaged']);
});

test('an import that fails half way leaves no plan and no folder behind', async () => {
  const store = await fresh();
  const vault = await tmp();
  const unpacked = share.unpack(gz(plain([{ title: 'a', files: [0, 1] }], { files: [{ name: 'a.md', data: b64('a') }, { name: 'b.md', data: b64('b') }] })));
  unpacked.files[1].data = null; // a write that throws
  await assert.rejects(share.install(store, unpacked, { vaultRoot: vault }));
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await fs.readdir(vault), []);
});

test('goal exports exclude files linked outside an authorized vault', async t => {
  const base = await tmp(), root = path.join(base, 'vault'); await fs.mkdir(root);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const outside = path.join(base, 'outside.txt'); await fs.writeFile(outside, 'FAKE_PRIVATE_ONLY');
  await fs.symlink(outside, path.join(root, 'linked.txt'));
  const plan = { id: 'fixture', title: 'Fixture', created: Date.now(), children: [{ id: 'g', title: 'Goal', materials: [{ name: 'linked.txt', path: 'linked.txt', vault: root }], children: [] }] };
  const { pkg, summary } = await share.pack(plan, [], { vaults: [root] });
  assert.deepEqual(pkg.files, []); assert.equal(summary.skipped.length, 1);
  assert.ok(!share.encode(pkg).includes(Buffer.from('FAKE_PRIVATE_ONLY')));
});

test('goal import checks lockdown before creating a shared folder or writing its materials', async t => {
  const store = await fresh(), vault = await tmp();
  t.after(() => fs.rm(vault, { recursive: true, force: true }));
  const unpacked = share.unpack(gz(plain([{ title: 'a', files: [0] }], { files: [{ name: 'a.md', data: b64('a') }] })));
  await assert.rejects(share.install(store, unpacked, { vaultRoot: vault, guard: () => { throw new Error('The shared vault is locked'); } }), /locked/);
  assert.deepEqual(await fs.readdir(vault), []); assert.deepEqual(await store.list(), []);
});
