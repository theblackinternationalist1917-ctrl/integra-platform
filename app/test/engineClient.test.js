'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EngineClient } = require('../src/main/engineClient');
const fixture = `const rl=require('readline').createInterface({input:process.stdin});
rl.on('line',line=>{const m=JSON.parse(line);if(m.op==='late')return;
if(m.op==='bad'){console.log('not-json');return;}
if(m.op==='null'){console.log('null');return;}
console.log(JSON.stringify({v:2,type:'response',id:m.id,ok:true,result:m.op==='hello'?{protocol:2,capabilities:['host_callbacks']}:m.op}));});`;
test('negotiates v2 and correlates concurrent requests', async t => {
  const client = new EngineClient([process.execPath, '-e', fixture]); t.after(() => client.close());
  await client.hello(); assert.deepEqual(await Promise.all([client.request('a'),client.request('b')]), ['a','b']);
});
test('valid JSON without a protocol envelope fails cleanly', async t => {
  const client = new EngineClient([process.execPath, '-e', fixture]); t.after(() => client.close());
  await assert.rejects(client.request('null'), /Invalid assistant protocol/);
  assert.equal(client.failed, true);
});
test('timeouts and malformed responses reject callers', async t => {
  const client = new EngineClient([process.execPath, '-e', fixture], { timeout: 3000 }); t.after(() => client.close());
  await client.hello();
  await assert.rejects(client.request('late', {}, { timeout: 100 }), /timed out/);
  await assert.rejects(client.request('bad'), /Invalid/);
});
test('passes local credentials to the engine environment without sending them over the protocol', async t => {
  const probe = `const rl=require('readline').createInterface({input:process.stdin});
rl.on('line', line => { const m=JSON.parse(line); console.log(JSON.stringify({v:2,type:'response',id:m.id,ok:true,
result:{key:process.env.PROBE_API_KEY,received:Object.hasOwn(m,'value')}})); });`;
  const client = new EngineClient([process.execPath, '-e', probe], { env: { PROBE_API_KEY: 'test-secret' } });
  t.after(() => client.close());
  assert.deepEqual(await client.request('probe'), { key: 'test-secret', received: false });
});

test('old engines are closed when credential binding capability is absent', async t => {
  const client = new EngineClient([process.execPath, '-e', fixture], { env: { INTEGRA_CREDENTIAL_BINDINGS: '{}' } });
  t.after(() => client.close());
  await assert.rejects(client.hello(), /credential binding support is required/);
  assert.equal(client.failed, true);
  await assert.rejects(client.request('session.open'), /unavailable/);
});

test('unrelated inherited credentials and code injection variables never enter the engine', async t => {
  const old = { key: process.env.UNRELATED_API_KEY, node: process.env.NODE_OPTIONS };
  process.env.UNRELATED_API_KEY = 'FAKE_UNRELATED_ONLY'; process.env.NODE_OPTIONS = '--trace-warnings';
  t.after(() => {
    for (const [name, value] of [['UNRELATED_API_KEY', old.key], ['NODE_OPTIONS', old.node]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const probe = `const rl=require('readline').createInterface({input:process.stdin});rl.on('line',l=>{const m=JSON.parse(l);console.log(JSON.stringify({v:2,type:'response',id:m.id,ok:true,result:{unrelated:!!process.env.UNRELATED_API_KEY,node:!!process.env.NODE_OPTIONS,chosen:!!process.env.PROBE_API_KEY}}))});`;
  const client = new EngineClient([process.execPath, '-e', probe], { env: { PROBE_API_KEY: 'FAKE_SELECTED_ONLY' } });
  t.after(() => client.close());
  assert.deepEqual(await client.request('probe'), { unrelated: false, node: false, chosen: true });
});

test('an unterminated oversized engine message is stopped before unbounded buffering', async t => {
  const probe = `process.stdin.once('data',()=>process.stdout.write('x'.repeat(500)));`;
  const client = new EngineClient([process.execPath, '-e', probe], { maxMessageBytes: 256 });
  t.after(() => client.close());
  await assert.rejects(client.request('probe'), /exceeds the safety limit/);
  assert.equal(client.failed, true);
});

test('a partial old binding claim cannot enable the GUI credential handoff', async t => {
  const old = fixture.replace("['host_callbacks']", "['host_callbacks','credential_bindings','skill_approval']");
  const client = new EngineClient([process.execPath, '-e', old], { env: { INTEGRA_CREDENTIAL_BINDINGS: '{}' } });
  t.after(() => client.close());
  await assert.rejects(client.hello(), /GUI credential isolation support is required/);
  assert.equal(client.failed, true);
});
