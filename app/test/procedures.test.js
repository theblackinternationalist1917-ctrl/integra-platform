'use strict';

// Increment 10's host half: the app asks the engine's procedure store what it holds. The rules live
// in the engine (procedures.py); what is tested here is this host's side of the wire — that it sends
// the *index* request and not a named one, that it closes the engine it opened, and that a reply it
// cannot read is refused by name rather than shown as an empty store.

const test = require('node:test');
const assert = require('node:assert');

const { createProcedures, shapeIndex, ProceduresUnreadable } = require('../src/main/procedures');

/** The one engine this module's constructor makes, with the reply the test wants it to give. */
const engines = [];

class FakeEngine {
  constructor(command, options) {
    this.command = command;
    this.options = options;
    this.requests = [];
    this.hungUp = 0;
    engines.push(this);
  }
  async hello() { return { protocol: 2, capabilities: ['procedures', 'procedure_evaluation'] }; }
  async request(op, fields, options) {
    this.requests.push({ op, fields, options });
    if (FakeEngine.failure) throw FakeEngine.failure;
    return FakeEngine.reply;
  }
  close(options) { this.hungUp += 1; this.closedWith = options; }
}
FakeEngine.reply = { procedures: [], count: 0 };
FakeEngine.failure = null;

function host() {
  engines.length = 0;
  FakeEngine.reply = { procedures: [], count: 0 };
  FakeEngine.failure = null;
  return createProcedures({
    EngineClient: FakeEngine,
    command: () => ['/nonexistent/integra-engine'],
    loadState: async () => ({ prefs: {} }),
    timeout: 1234,
  });
}

/** The engine the host opened during its last read (it opens one per read, and only then). */
const opened = () => {
  assert.equal(engines.length, 1, 'one engine per read');
  return engines[0];
};

test('the app asks for the index, not for a named procedure', async () => {
  const procedures = host();
  await procedures.list();
  const engine = opened();
  assert.equal(engine.requests.length, 1);
  assert.equal(engine.requests[0].op, 'procedures.inspect');
  // The index request is the *absent* key; an explicit null is a name that failed to arrive and the
  // engine refuses it, so a host that sent `{procedure: null}` would get a refusal instead of a list.
  assert.deepEqual(Object.keys(engine.requests[0].fields), []);
  assert.equal(engine.options.timeout, 1234);
});

test('an empty store is an answer: no procedures, counted zero', async () => {
  const procedures = host();
  const answer = await procedures.list();
  assert.deepEqual(answer, { count: 0, procedures: [] });
  const engine = opened();
  assert.equal(engine.hungUp, 1, 'the engine it opened is closed again');
  assert.deepEqual(engine.closedWith, { silent: true });
});

test('a reply with no list is refused, not shown as an empty store', async () => {
  const procedures = host();
  // The failure this guards: `reply.procedures || []` would answer "there are none" to a person
  // when the truth is that this host could not read the store.
  FakeEngine.reply = { count: 0 };
  await assert.rejects(() => procedures.list(), (e) => {
    assert.ok(e instanceof ProceduresUnreadable);
    assert.match(e.message, /no procedure list/);
    return true;
  });
});

test('a reply whose count disagrees with its rows is refused', async () => {
  const procedures = host();
  FakeEngine.reply = { procedures: [{ procedure: 'triage', versions: 1 }], count: 2 };
  await assert.rejects(() => procedures.list(), /lists 1 procedures but counts 2/);
});

test('a row that names no procedure is refused', async () => {
  const procedures = host();
  FakeEngine.reply = { procedures: [{ versions: 3 }], count: 1 };
  await assert.rejects(() => procedures.list(), /names no procedure/);
});

test('the engine answer reaches the caller as rows', async () => {
  const procedures = host();
  FakeEngine.reply = {
    count: 1,
    procedures: [{
      procedure: 'triage',
      versions: 3,
      adopted: { candidate: 'c-2', version: 2, digest: 'sha256:aa', decision: { by: 'owner', why: 'fewer regressions' }, decided: true },
      candidates: 1, rejected: 0, rolled_back: 0, evidence: 2,
    }],
  };
  const answer = await procedures.list();
  assert.equal(answer.count, 1);
  assert.equal(answer.procedures[0].procedure, 'triage');
  assert.equal(answer.procedures[0].adopted.decided, true);
  assert.equal(answer.procedures[0].evidence, 2);
});

test('an adopted version carries its decider; an undecided record says so', async () => {
  const shaped = shapeIndex({
    count: 2,
    procedures: [
      {
        procedure: 'triage',
        versions: 3,
        adopted: { candidate: 'c-2', version: 2, digest: 'sha256:aa', decision: { by: 'owner', why: 'fewer regressions' }, decided: true },
        candidates: 1, rejected: 0, rolled_back: 0, evidence: 2,
      },
      {
        procedure: 'summarise',
        versions: 1,
        adopted: { candidate: 'c-1', version: 1, digest: 'sha256:bb', decision: null, decided: false },
        candidates: 0, rejected: 1, rolled_back: 1, evidence: 0,
      },
    ],
  });
  assert.equal(shaped.count, 2);
  assert.equal(shaped.procedures[0].adopted.decided, true);
  assert.deepEqual(shaped.procedures[0].adopted.decision, { by: 'owner', why: 'fewer regressions' });
  assert.equal(shaped.procedures[0].rolledBack, 0);
  assert.equal(shaped.procedures[1].adopted.decided, false);
  assert.equal(shaped.procedures[1].adopted.decision, null, 'an undecided record carries no decider');
  assert.equal(shaped.procedures[1].rolledBack, 1);
});

test('a procedure with nothing adopted reads as adopted: null rather than a blank record', async () => {
  const shaped = shapeIndex({ count: 1, procedures: [{ procedure: 'draft', versions: 2, adopted: null, candidates: 2, rejected: 0, rolled_back: 0, evidence: 0 }] });
  assert.equal(shaped.procedures[0].adopted, null);
  assert.equal(shaped.procedures[0].candidates, 2);
});

test('the engine is closed even when the request fails', async () => {
  const procedures = host();
  FakeEngine.failure = new Error('Assistant engine stopped.');
  await assert.rejects(() => procedures.list(), /stopped/);
  assert.equal(opened().hungUp, 1);
});

test('only explicit origins and decision fields reach mutating engine requests', async () => {
  const p = host();
  assert.throws(() => p.propose({ procedure: 'x', body: 'text', source: 'Alex' }), /origin/);
  assert.equal(engines.length, 0);
  FakeEngine.reply = { status: 'proposed' };
  await p.propose({ procedure: 'x', body: 'text', source: 'Alex', trust: 'external', op: 'credentials.delete' });
  assert.equal(opened().requests[0].op, 'procedures.propose');
  assert.equal(opened().requests[0].fields.provenance.trust, 'external');
  await assert.rejects(async () => p.adopt({ candidate: 'x@1', evidenceId: 'e' }), /name/);
});

test('comparison uses the saved model environment and ignores renderer configuration', async () => {
  engines.length = 0; FakeEngine.reply = { status: 'compared', evidence: { verdict: 'passes' } };
  const p = createProcedures({ EngineClient: FakeEngine, command: () => ['engine'], loadState: async () => ({}),
    context: async () => ({ settings: { model: 'saved-model' }, env: { SELECTED_KEY: 'test-only' } }) });
  await p.evaluate({ candidate: 'x@1', cases: [], settings: { model: 'forged' } });
  const e = opened();
  assert.equal(e.options.env.SELECTED_KEY, 'test-only');
  assert.equal(e.requests[0].fields.settings.model, 'saved-model');
  assert.equal(e.requests[0].op, 'procedures.evaluate');
  assert.equal(e.hungUp, 1);
});

test('rollback includes the reviewed version and engine refusals remain failures', async () => {
  const p = host(); FakeEngine.reply = { status: 'refused', reason: 'stale_baseline' };
  await assert.rejects(() => p.rollback({ procedure: 'x', expectedCandidate: 'x@2', by: 'Alex', why: 'Regressed' }), /changed/);
  assert.equal(opened().requests[0].fields.expected_candidate, 'x@2');
  assert.deepEqual(opened().requests[0].fields.decision, { by: 'Alex', why: 'Regressed' });
});

test('a running comparison is exclusive and cancellation releases it', async () => {
  let entered, reject;
  const ready = new Promise(resolve => { entered = resolve; });
  class Blocking extends FakeEngine {
    request() { entered(); return new Promise((_yes, no) => { reject = no; }); }
    close() { reject?.(new Error('engine stopped')); }
  }
  const p = createProcedures({ EngineClient: Blocking, command: () => ['engine'], loadState: async () => ({}) });
  const first = p.evaluate({ candidate: 'x@1', cases: [] });
  await ready;
  await assert.rejects(() => p.evaluate({ candidate: 'x@2', cases: [] }), /already running/);
  p.cancel();
  await assert.rejects(() => first, /cancelled/);
});


test('an older procedure engine cannot start a measured comparison', async () => {
  class Older extends FakeEngine {
    async hello() { return { protocol: 2, capabilities: ['procedures'] }; }
  }
  engines.length = 0;
  const p = createProcedures({ EngineClient: Older, command: () => ['engine'], loadState: async () => ({}) });
  await assert.rejects(() => p.evaluate({ candidate: 'x@1', cases: [] }), /Update the assistant engine/);
  assert.equal(opened().requests.length, 0);
  assert.equal(opened().hungUp, 1);
});
