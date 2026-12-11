'use strict';
// Real local inference through the packaged engine and GUI journal, without an Electron window.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { EngineClient } = require(path.resolve(process.argv[2], 'src/main/engineClient'));
const { WorkflowStore } = require(path.resolve(process.argv[2], 'src/main/workflows'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const engine = path.resolve(process.argv[3]), out = path.resolve(process.argv[4]), model = path.resolve(process.argv[5]);
  await fs.mkdir(out, { recursive: true });
  const scriptBytes = await fs.readFile(__filename);
  await fs.writeFile(path.join(out, 'probe-source.js'), scriptBytes);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'workorders-local-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  const fixture = JSON.parse(await fs.readFile(path.join(__dirname, 'fixtures/workorders-migration.json')));
  const definition = structuredClone(fixture.definition), budget = structuredClone(fixture.resume_budget);
  delete definition.budget.max_usd; delete budget.max_usd;
  for (const [name, content] of Object.entries(fixture.notes)) await fs.writeFile(path.join(vault, name), content);
  const store = new WorkflowStore(path.join(scratch, 'private')), events = [];
  let client, sid, before, after, restored, failure;
  async function open() {
    client = new EngineClient([engine], { timeout: 10000, onHost: async msg => {
      if (msg.name.startsWith('workflow.')) return store.handle(vault, msg.name, msg.arguments);
      assert.equal(msg.name, 'vault.read');
      assert(Object.hasOwn(fixture.notes, msg.arguments.path));
      return { exists: true, content: await fs.readFile(path.join(vault, msg.arguments.path), 'utf8') };
    }, onEvent: event => { if (event.type === 'workflow_progress') events.push(event); } });
    await client.hello();
    sid = (await client.request('session.open', { vault, capabilities: ['vault.search', 'vault.read', 'vault.apply', 'workflow.read', 'workflow.write'],
      settings: { provider: 'local', model: 'qwen3.5-2b', local_model_path: model, max_output_tokens: 4096,
        timeout: 150, verifier: 'rules' } })).session_id;
  }
  async function close() {
    if (!client) return;
    const child = client.child, exit = once(child, 'exit'); client.close({ silent: true }); client = null;
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      try { await Promise.race([exit, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Engine exit timeout')), 10000); })]); }
      catch (error) { child.kill('SIGKILL'); await exit; throw error; }
      finally { clearTimeout(timer); }
    }
  }
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => {
    close().finally(async () => { await fs.rm(scratch, { recursive: true, force: true }); process.exit(code); });
  });
  const request = (op, args = {}) => client.request(op, { session_id: sid, workflow_id: 'local-proof', ...args });
  async function terminal() {
    const end = Date.now() + 420000; let previous;
    while (Date.now() < end) {
      const record = (await request('workflow.inspect')).workflow;
      const status = `${record.state}: ${record.orders.filter(o => o.state === 'completed').length}/${record.orders.length} drafts, ${record.usage.requests} requests`;
      if (status !== previous) { console.log(new Date().toISOString(), status); previous = status; }
      await fs.writeFile(path.join(out, 'latest.json'), JSON.stringify(record, null, 2));
      if (!['running', 'queued'].includes(record.state)) return record;
      await delay(1000);
    }
    throw Error('Local observation ceiling reached');
  }
  try {
    await open(); await request('workflow.create', { definition }); await request('workflow.run');
    before = await terminal(); assert.equal(before.state, 'budget_exhausted', before.error || 'Expected a budget stop');
    assert.equal(before.usage.requests, 1); assert(before.usage.tokens_complete);
    await close(); await open(); restored = (await request('workflow.inspect')).workflow;
    assert.deepEqual(restored, before);
    await request('workflow.control', { action: 'budget', reason: 'Resume within the declared six-request local proof', change: budget });
    await request('workflow.run'); after = await terminal();
    for (const old of before.orders.filter(o => o.state === 'completed')) assert.deepEqual(after.orders.find(o => o.id === old.id), old);
    for (const [name, content] of Object.entries(fixture.notes)) assert.equal(await fs.readFile(path.join(vault, name), 'utf8'), content);
    assert.equal(after.state, 'completed', after.error || 'Local workflow did not complete');
    assert(after.usage.tokens_complete && !after.usage.in_flight.length && after.usage.requests <= budget.max_requests);
  } catch (error) { failure = String(error.stack || error); console.error(failure); }
  finally {
    try { await close(); }
    catch (error) { failure ||= String(error.stack || error); }
    finally {
      await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: !failure, failure, measuredAt: new Date().toISOString(),
        engine, scriptSha256: createHash('sha256').update(scriptBytes).digest('hex'), engineSha256: createHash('sha256').update(await fs.readFile(engine)).digest('hex'), model,
        mode: 'real local inference; packaged engine, GUI store; no Electron UI', upstreamRequests: 0,
        before, restored, after, events }, null, 2));
      await fs.rm(scratch, { recursive: true, force: true });
    }
  }
  if (failure) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
