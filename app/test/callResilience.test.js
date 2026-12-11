'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { Link, MAX_QUEUE } = require('../src/main/calls/link');
const { fixture, mesh, turn } = require('./callFixtures');

test('screen subscription is independent of the six camera subscriptions', async t => {
  const f = fixture(), rooms = Array.from({ length: 8 }, (_, i) => f.member(i));
  t.after(() => rooms.forEach(r => r.close())); await mesh(rooms);
  const source = rooms[7], viewer = rooms[0], received = [];
  assert.ok(!viewer.watch.includes(source.id)); viewer.screenWatch = source.id; viewer.announce();
  viewer.on('media', frame => received.push(frame)); await turn();
  assert.ok(source.publish('screen', Buffer.from('screen outside camera page'))); await turn(); await turn();
  assert.equal(received.length, 1); assert.equal(received[0].kind, 'screen');
  source.publish('camera', Buffer.from('unsubscribed camera')); await turn(); await turn();
  assert.equal(received.length, 1);
});

test('slow streams reject excess output without growing an unbounded queue', () => {
  const conn = new Writable({ write(_chunk, _encoding, _callback) { /* deliberately stalled receiver */ } });
  const link = new Link(conn, Buffer.alloc(32), Buffer.alloc(64));
  const body = Buffer.alloc(64000); let accepted = 0;
  for (let i = 0; i < 1000; i++) accepted += Number(link.send({ type: 'media' }, body));
  assert.ok(accepted < 6); assert.ok(conn.writableLength <= MAX_QUEUE + 65000); link.close();
});

test('over-capacity media drops and simultaneous departures recover without rejoining', async t => {
  const f = fixture(), rooms = Array.from({ length: 8 }, (_, i) => f.member(i, 62500));
  t.after(() => rooms.forEach(r => r.close())); await mesh(rooms);
  for (let i = 0; i < 50; i++) { rooms[0].publish('audio', Buffer.alloc(16000)); await turn(); }
  assert.ok(rooms.reduce((sum, r) => sum + r.dropped, 0) > 0);
  for (const r of rooms.slice(4)) r.close(); await turn(); await turn();
  assert.ok(rooms.slice(0, 4).every(r => r.ready() && r.links.size === 3));
});

test('congested senders can still probe and recover their capacity estimate', async t => {
  const f = fixture(), rooms = [f.member(0), f.member(1)]; t.after(() => rooms.forEach(r => r.close())); await mesh(rooms);
  const a = rooms[0]; a.capacity.estimate = 16000; a.budget.set(16000); a.budget.tokens = 8000;
  for (let i = 0; i < 5; i++) a.tick();
  assert.equal(a.links.values().next().value.probe.bytes, 4000);
  await turn(); await turn();
});
