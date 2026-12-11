'use strict';
/* The histories: saves grouped into sessions, file operations, and the assistant's turns. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { History, delta } = require('../src/main/history.js');

async function fresh() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-history-'));
  return new History(base, () => '/vault');
}

test('delta counts lines added and removed', () => {
  assert.deepEqual(delta('a\nb\nc', 'a\nc\nd\ne'), { added: 2, removed: 1 });
});

test('saves of one note close together are one entry, with the first and last text', async () => {
  const h = await fresh();
  await h.edit('Note.md', 'one', 'one two');
  await h.edit('Note.md', 'one two', 'one two three');
  await h.edit('Other.md', 'x', 'y');
  const edits = await h.list('edits');
  assert.equal(edits.length, 2);
  const note = edits.find((e) => e.path === 'Note.md');
  assert.equal(note.saves, 2);
  assert.equal(await h.snapshot(note.before), 'one');
  assert.equal(await h.snapshot(note.after), 'one two three');
});

test('a trashed note keeps its text; a filter finds entries by path', async () => {
  const h = await fresh();
  await h.file('trash', { path: 'Gone.md' }, '# Gone\n');
  await h.file('rename', { from: 'A.md', to: 'B.md' });
  const gone = (await h.list('edits', { path: 'Gone.md' }))[0];
  assert.equal(await h.snapshot(gone.before), '# Gone\n');
  assert.equal((await h.list('edits', { path: 'B.md' }))[0].kind, 'rename');
});

test('a turn records its request, answer, sources and tools; an accept joins it, an undo stands alone', async () => {
  const h = await fresh();
  await h.event({ type: 'turn_started', message: 'Tidy the intro', note: 'Note.md' });
  await h.event({ type: 'tool', status: 'started', name: 'vault.read' });
  await h.event({ type: 'proposal', proposal: { path: 'Note.md', reason: 'Shorter intro' } });
  await h.event({ type: 'answer', text: 'Proposed a shorter intro.', sources: [{ path: 'Note.md' }] });
  await h.event({ type: 'done', status: 'completed' });
  await h.event({ type: 'applied', ok: true, path: 'Note.md', old_text: 'long', new_text: 'short' });
  await h.event({ type: 'applied', ok: true, undo: true, path: 'Note.md', old_text: 'short', new_text: 'long' });
  const [undo, turn] = await h.list('ai');
  assert.equal(turn.prompt, 'Tidy the intro');
  assert.equal(turn.status, 'completed');
  assert.deepEqual(turn.sources, ['Note.md']);
  assert.deepEqual(turn.tools, ['vault.read']);
  assert.equal(turn.applied.length, 1);
  assert.equal(await h.snapshot(turn.applied[0].after), 'short');
  assert.equal(undo.kind, 'undo');
});

test('versions no entry refers to are pruned once they are a day old', async () => {
  const h = await fresh();
  await h.edit('Keep.md', 'a', 'b');
  const dir = path.join(h.loaded, 'snaps');
  const stray = path.join(dir, `${'f'.repeat(32)}.md`);
  const fresh1 = path.join(dir, `${'e'.repeat(32)}.md`);
  await fs.writeFile(stray, 'old');
  await fs.writeFile(fresh1, 'new');
  const past = new Date(Date.now() - 2 * 86400000);
  await fs.utimes(stray, past, past);
  await h.prune();
  const left = await fs.readdir(dir);
  assert.ok(!left.includes(path.basename(stray)));
  assert.ok(left.includes(path.basename(fresh1)));
  assert.equal(left.length, 3); // the two versions of Keep.md, and the fresh stray
});

test('a pending persistence timer never substitutes another vault logs', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-history-race-'));
  let root = '/A', generation = 1;
  const h = new History(base, () => root, () => {}, () => generation);
  await h.edit('A.md', '', 'ONLY_A'); const aDir = h.loaded;
  root = '/B'; generation++;
  const bDir = h.dir(); await fs.mkdir(bDir, { recursive: true });
  await fs.writeFile(path.join(bDir, 'edits.json'), JSON.stringify([{ path: 'B.md', marker: 'ONLY_B' }]));
  await h.load();
  await new Promise(resolve => setTimeout(resolve, 850));
  for (const pending of h.contexts.values()) await (await pending).writes;
  const saved = await fs.readFile(path.join(aDir, 'edits.json'), 'utf8');
  assert.ok(saved.includes('A.md')); assert.ok(!saved.includes('ONLY_B'));
  assert.ok((await fs.readFile(path.join(bDir, 'edits.json'), 'utf8')).includes('ONLY_B'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
});

test('queued assistant events and reset persist only to their original vault history', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-history-race-'));
  let root = '/A', generation = 1;
  const h = new History(base, () => root, () => {}, () => generation);
  const start = h.event({ type: 'scheduled', message: 'ONLY_A', taskId: 'task', engine_generation: 1 });
  const answer = h.event({ type: 'answer', text: 'SECRET_A', engine_generation: 1 });
  root = '/B'; generation++;
  await h.event({ type: 'reset', engine_generation: 2 }); await Promise.all([start, answer]);
  assert.deepEqual(await h.list('ai'), []);
  root = '/A'; generation++;
  const entries = await h.list('ai'); assert.equal(entries[0].answer, 'SECRET_A'); assert.equal(entries[0].status, 'reset');
  for (const pending of h.contexts.values()) clearTimeout((await pending).timers.ai);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
});

test('a delayed file record from a prior generation cannot reset the current assistant turn', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'integra-history-owner-'));
  let generation = 1;
  const h = new History(base, () => '/A', () => {}, () => generation);
  await h.load(); const old = { root: '/A', generation };
  generation++;
  await h.event({ type: 'turn_started', message: 'Current', engine_generation: 2 });
  await h.file('create', { path: 'Old.md' }, undefined, old);
  await h.event({ type: 'answer', text: 'CURRENT_ANSWER', engine_generation: 2 });
  await h.event({ type: 'done', status: 'completed', engine_generation: 2 });
  assert.equal((await h.list('ai'))[0].answer, 'CURRENT_ANSWER');
  for (const pending of h.contexts.values()) { const ctx = await pending; clearTimeout(ctx.timers.ai); clearTimeout(ctx.timers.edits); }
  t.after(() => fs.rm(base, { recursive: true, force: true }));
});

test('assistant turns group into chats: by conversation id, or for older turns by engine session and time', () => {
  const { chatKeys } = require('../src/main/history');
  const H = 3600000;
  const log = [
    { id: 'a1', kind: 'chat', start: 0, end: 1, engine_generation: 1, vault_generation: 1 },
    { id: 'a2', kind: 'chat', start: 2, end: 3, engine_generation: 1, vault_generation: 1 },
    { id: 's1', kind: 'scheduled', start: 4, end: 5, engine_generation: 1, vault_generation: 1 },
    { id: 'a3', kind: 'chat', start: 6, end: 7, engine_generation: 2, vault_generation: 1 },
    { id: 'a4', kind: 'chat', start: 7 + 7 * H, end: 8 + 7 * H, engine_generation: 2, vault_generation: 1 },
    { id: 'c1', kind: 'chat', chat: 'x', start: 9 * H, end: 9 * H },
    { id: 'c2', kind: 'chat', chat: 'x', start: 10 * H, end: 10 * H },
    { id: 'e1', kind: 'edit', start: 11 * H },
  ];
  const keys = chatKeys(log), key = (id) => keys.get(log.find((e) => e.id === id));
  assert.equal(key('a1'), 'g:a1'); assert.equal(key('a2'), 'g:a1');
  assert.equal(key('s1'), undefined, 'scheduled runs are not chats');
  assert.equal(key('a3'), 'g:a3', 'another engine session');
  assert.equal(key('a4'), 'g:a4', 'hours later');
  assert.equal(key('c1'), 'x'); assert.equal(key('c2'), 'x');
  assert.equal(key('e1'), undefined);
});

test('AI history keeps completion stop reasons and the session permission mode', async () => {
  const h = await fresh();
  await h.event({ type: 'turn_started', message: 'Rebuild the folder', permissions: 'full-access' });
  await h.event({ type: 'completion', finish_reason: 'length', has_text: false, tool_calls: 0, output_tokens: 4096 });
  await h.event({ type: 'completion', finish_reason: 'stop', has_text: true, tool_calls: 0, output_tokens: 35 });
  await h.event({ type: 'answer', text: 'Completed the rebuild.' });
  await h.event({ type: 'done', status: 'completed' });
  const [turn] = await h.list('ai');
  assert.equal(turn.permissions, 'full-access');
  assert.deepEqual(turn.completions.map(c => c.finish_reason), ['length','stop']);
  assert.equal(turn.completions[0].has_text, false);
});

test('AI activity retains context diagnostics, retries, usage and full tool counts without request bodies', async () => {
  const h = await fresh();
  try {
    await h.event({ type: 'turn_started', message: 'Research' });
    await h.event({ type: 'action', action: 'request_context', message_chars: 2800,
      tool_schema_chars: 14000, input_char_budget: 16000, output_token_budget: 2048, secret: 'must-not-be-saved' });
    await h.event({ type: 'intervention', mechanism: 'provider_retry', retry: 1, status: 503 });
    await h.event({ type: 'accounting', source: 'reasoning', ok: true, input_tokens: 1200,
      output_tokens: 40, latency_ms: 100, usd: null, request_body: 'must-not-be-saved' });
    for (let i = 0; i < 45; i++) await h.event({ type: 'tool', status: 'started', name: 'read_note' });
    await h.event({ type: 'error', error_type: 'RuntimeError', message: 'Explicit local input cap exceeded' });
    await h.event({ type: 'done', status: 'incomplete', totals: { cost_complete: false } });
    const [turn] = await h.list('ai');
    assert.equal(turn.toolCount, 45); assert.equal(turn.tools.length, 45);
    assert.equal(turn.diagnostics[0].message_chars, 2800);
    assert.equal(turn.diagnostics[1].status, 503);
    assert.equal(turn.accounting[0].input_tokens, 1200);
    assert.equal(turn.totals.cost_complete, false);
    assert.ok(!JSON.stringify(turn).includes('must-not-be-saved'));
  } finally { h.flushSync(); await fs.rm(h.base, { recursive: true, force: true }); }
});

test('a sync that overtook someone’s text is one restorable entry per session, keeping the earliest text', async () => {
  const h = await fresh();
  await h.superseded('Note.md', 'mine\nshared\n', 'shared\ntheirs\n', 'merged');
  await h.superseded('Note.md', 'mine\nmore\nshared\n', 'shared\ntheirs\nlater\n', 'merged');
  await h.superseded('Other.md', 'x', 'y', 'conflict');
  const entries = await h.list('edits');
  assert.equal(entries.length, 2);
  const note = entries.find((e) => e.path === 'Note.md');
  assert.equal(note.kind, 'resync');
  assert.equal(note.saves, 2);
  assert.equal(await h.snapshot(note.before), 'mine\nshared\n', 'the person’s text from before the first sync');
  assert.equal(await h.snapshot(note.after), 'shared\ntheirs\nlater\n');
  await h.superseded('Same.md', 'a', 'a', 'merged');
  assert.equal((await h.list('edits', { path: 'Same.md' })).length, 0, 'nothing changed, nothing recorded');
});

test('a refused save keeps the newest typed text while the note stays in conflict', async () => {
  const h = await fresh();
  await h.superseded('Note.md', 'typed', 'on disk', 'refused');
  await h.superseded('Note.md', 'typed more', 'on disk', 'refused');
  const [entry] = await h.list('edits', { path: 'Note.md' });
  assert.equal(entry.saves, 2);
  assert.equal(await h.snapshot(entry.before), 'typed more');
  assert.equal(await h.snapshot(entry.after), 'on disk');
});
