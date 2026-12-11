'use strict';
// Scripted, headless protocol probe: real engine transport and GUI private workflow store.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { EngineClient } = require(path.resolve(process.argv[2], 'src/main/engineClient'));
const { WorkflowStore } = require(path.resolve(process.argv[2], 'src/main/workflows'));
const root = path.resolve(__dirname, '..');
const deadline = (promise, label) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(label)), 12000); })]).finally(() => clearTimeout(timer));
};
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function run(command, polling) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'workorders-observe-'));
  const vault = path.join(scratch, 'vault'); await fs.mkdir(vault);
  const fixture = JSON.parse(await fs.readFile(path.join(__dirname, 'fixtures/workorders-migration.json')));
  for (const [name, content] of Object.entries(fixture.notes)) await fs.writeFile(path.join(vault, name), content);
  const store = new WorkflowStore(path.join(scratch, 'private')), trace = [], calls = [], contexts = [];
  let client, sid, terminal = deferred(), waiting = deferred(), pendingRequest;
  const stamp = (event, row = {}) => trace.push({ at: new Date().toISOString(), event, ...row });
  const server = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw), context = JSON.parse(body.messages.at(-1).content);
      const release = deferred(), done = deferred();
      pendingRequest = { context, release, done }; calls.push(context.assignment.id); contexts.push(context);
      stamp('provider.waiting', { order: context.assignment.id }); waiting.resolve();
      await release.promise;
      let answer;
      if (context.assignment.id === 'assess' && !context.handoffs.followup_4) {
        const recorded = JSON.parse(await fs.readFile(path.join(__dirname, 'results/gui-workorders-live-migration-luna-c/worker-response-2.json')));
        answer = JSON.parse(recorded.choices[0].message.content);
      } else answer = { decision: 'complete', reason: 'Scripted protocol observation probe',
        artifact: { name: context.assignment.criteria.artifact, content: 'Scripted draft; semantic quality is not evaluated.' },
        evidence: Object.entries(context.sources).map(([name, source]) => ({ path: name, revision: source.revision,
          quote: source.content.split('\n').filter(Boolean).at(-1) })), uncertainties: [] };
      const wire = { model: 'observation-fixture', choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 } };
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(wire));
      stamp('provider.ended', { order: context.assignment.id }); done.resolve();
    } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  async function open() {
    terminal = deferred();
    client = new EngineClient(command, { timeout: 10000, env: { WORKORDER_OBSERVE_API_KEY: 'fixture-only-no-secret',
      INTEGRA_CREDENTIAL_BINDINGS: JSON.stringify({ WORKORDER_OBSERVE_API_KEY: `127.0.0.1:${server.address().port}` }) },
      onHost: async msg => {
        stamp('host.begin', { id: msg.call_id, name: msg.name });
        let value;
        if (msg.name.startsWith('workflow.')) value = await store.handle(vault, msg.name, msg.arguments);
        else if (msg.name === 'vault.read') value = { exists: true, content: await fs.readFile(path.join(vault, msg.arguments.path), 'utf8') };
        else throw Error('Unexpected host operation ' + msg.name);
        stamp('host.end', { id: msg.call_id, name: msg.name }); return value;
      }, onEvent: event => {
        if (event.type === 'workflow_progress') {
          stamp('progress', { state: event.state, order: event.order_id, error: event.error });
          if (event.state !== 'running') terminal.resolve(event);
        } else if (event.type === 'unavailable') stamp('unavailable', { message: event.message });
      } });
    await client.hello();
    sid = (await client.request('session.open', { vault,
      capabilities: ['vault.search', 'vault.read', 'vault.apply', 'workflow.read', 'workflow.write'],
      settings: { provider: 'openai-compatible', model: 'observation-fixture', key_env: 'WORKORDER_OBSERVE_API_KEY',
        base_url: `http://127.0.0.1:${server.address().port}/v1`, timeout: 10, max_output_tokens: 8192, verifier: 'rules' } })).session_id;
  }
  const request = (op, args = {}) => client.request(op, { session_id: sid, workflow_id: 'observation', ...args });
  async function inspect() {
    const result = await request('workflow.inspect'); stamp('inspect.return', { revision: result.workflow.revision }); return result.workflow;
  }
  async function answer() {
    await deadline(waiting.promise, 'Worker request not dispatched'); waiting = deferred();
    const current = pendingRequest;
    if (polling) {
      const reads = await Promise.all(Array.from({ length: 20 }, () => inspect()));
      assert(reads.every(record => record.usage.in_flight.length === 1));
    }
    current.release.resolve();
    const reads = polling ? Promise.all(Array.from({ length: 20 }, () => inspect())) : Promise.resolve();
    await deadline(Promise.all([reads, current.done.promise]), 'HTTP response or concurrent inspection did not settle');
  }
  async function close() {
    if (!client) return;
    const child = client.child, exited = once(child, 'exit');
    client.close({ silent: true }); client = null;
    if (child.exitCode === null && child.signalCode === null) {
      try { await deadline(exited, 'Engine did not exit'); }
      catch { child.kill('SIGKILL'); await deadline(exited, 'Engine survived forced cleanup'); }
    }
  }
  let outcome;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await open();
    const definition = structuredClone(fixture.definition); definition.budget = { max_requests: 1 };
    await request('workflow.create', { definition }); await request('workflow.run');
    await answer(); await deadline(terminal.promise, 'Budget stop not published');
    const before = await inspect(); assert.equal(before.state, 'budget_exhausted');
    assert.equal(before.usage.requests, 1); assert.deepEqual(before.usage.in_flight, []);
    await close(); await open();
    const restored = await inspect(); assert.deepEqual(restored, before);
    await request('workflow.control', { action: 'budget', reason: 'Headless observation proof', change: { max_requests: 6 } });
    const accepted = await request('workflow.run');
    assert.equal(accepted.state, 'running'); assert(accepted.revision > before.revision);
    stamp('resume.accepted', accepted);
    const immediate = await inspect(); assert(immediate.revision >= accepted.revision);
    assert.notEqual(immediate.state, 'budget_exhausted');
    for (let n = 0; n < 4; n++) await answer();
    await deadline(terminal.promise, 'Completed workflow not published');
    const after = await inspect();
    assert.equal(after.state, 'completed'); assert.equal(after.adaptations, 1);
    assert.deepEqual(calls, ['extract', 'assess', 'followup_4', 'assess', 'draft']);
    assert.deepEqual(after.orders.find(o => o.id === 'extract'), before.orders[0]);
    assert.equal(after.usage.requests, 5); assert.equal(after.usage.input_tokens, 50); assert.equal(after.usage.output_tokens, 25);
    assert.deepEqual(after.usage.in_flight, []); assert.equal(after.usage.tokens_complete, true);
    const parent = calls.indexOf('assess', 2);
    assert(parent > calls.indexOf('followup_4'));
    assert.deepEqual(contexts[parent].handoffs.followup_4, after.orders.find(o => o.id === 'followup_4').result);
    for (const [name, content] of Object.entries(fixture.notes)) assert.equal(await fs.readFile(path.join(vault, name), 'utf8'), content);
    const begins = trace.filter(row => row.event === 'host.begin').map(row => row.id).sort();
    const ends = trace.filter(row => row.event === 'host.end').map(row => row.id).sort();
    assert.deepEqual(ends, begins, 'Every correlated host callback settled');
    const saved = record => { const { sources, ...rest } = record; return rest; };
    const executableSha256 = createHash('sha256').update(await fs.readFile(command[0])).digest('hex');
    outcome = { passed: true, polling, command, executableSha256, calls, before: saved(before), after: saved(after),
      traceSummary: { hostCallbacksSettled: ends.length, inspections: trace.filter(row => row.event === 'inspect.return').length,
        timeline: trace.filter(row => !row.event.startsWith('host.') && row.event !== 'inspect.return') },
      syntheticReceipts: true, upstreamRequests: 0 };
  } catch (error) { outcome = { passed: false, polling, command, calls, trace, error: String(error.stack || error) }; }
  finally {
    pendingRequest?.release.resolve();
    try { await close(); } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(scratch, { recursive: true, force: true }); }
  }
  return outcome;
}
(async () => {
  const command = process.argv[4] ? [path.resolve(process.argv[4])] : [path.join(root, '.venv/bin/python'), path.join(root, 'runtime.py')];
  const outcomes = [];
  for (const polling of [false, true]) { const result = await run(command, polling); outcomes.push(result); console.log(JSON.stringify({ passed: result.passed, polling, calls: result.calls, error: result.error })); }
  await fs.mkdir(path.resolve(process.argv[3]), { recursive: true });
  await fs.writeFile(path.join(path.resolve(process.argv[3]), 'result.json'), JSON.stringify({ measuredAt: new Date().toISOString(), outcomes }, null, 2));
  assert(outcomes.every(r => r.passed), 'Headless observation proof failed; inspect result.json');
})().catch(error => { console.error(error); process.exitCode = 1; });
