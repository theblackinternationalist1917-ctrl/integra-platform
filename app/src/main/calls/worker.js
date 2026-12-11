'use strict';
// Separate worker and dedicated swarm: media cannot queue behind vault writes.
// Receives a call-only secret and delegated ephemeral identity, never vault keys or paths.
const { parentPort, workerData } = require('node:worker_threads');
const { VaultSwarm } = require('../collab/swarm');
const { Link } = require('./link');
const { CallRoom } = require('./room');
const config = workerData;
config.pair = { publicKey: Buffer.from(config.pair.publicKey), secretKey: Buffer.from(config.pair.secretKey) };
const room = new CallRoom(config);
const post = (type, data) => parentPort.postMessage({ type, ...data });
let mediaPending = 0;
room.on('media', data => { if (mediaPending < 32) { mediaPending++; post('media', data); } });
room.on('changed', () => post('status', { status: room.status() }));
room.on('diagnostic', message => post('diagnostic', { message }));
room.on('problem', message => post('problem', { message }));
const swarm = new VaultSwarm({ keyPair: config.pair, network: config.network,
  onConnection: (conn, info) => room.attach(new Link(conn, info.remoteKey, info.handshakeHash)) }).start();
swarm.join(Buffer.from(config.topic));
let ticks = 0, refreshing = false;
const timer = setInterval(() => {
  room.tick(); ticks++;
  // Simultaneous first announcements can all finish before any peer is visible.
  // Retry discovery while the roster is incomplete, without overlapping queries.
  if (!room.closed && !room.ready() && ticks % (ticks <= 30 ? 5 : 30) === 0 && !refreshing) {
    refreshing = true;
    Promise.all([...swarm.topics.values()].map(discovery => discovery.refresh()))
      .catch(() => {}).finally(() => { refreshing = false; });
  }
}, 1000);
parentPort.on('message', async message => {
  try {
    if (message.type === 'publish') { room.publish(message.kind, Buffer.from(message.data)); post('published', { request: message.request }); }
    else if (message.type === 'consumed') mediaPending = Math.max(0, mediaPending - 1);
    else if (message.type === 'watch') {
      if (!Array.isArray(message.ids) || message.ids.length > 6 || !message.ids.every(id => /^[0-9a-f]{64}$/.test(id))) throw new Error('Invalid video subscriptions');
      if (message.screen && !/^[0-9a-f]{64}$/.test(message.screen)) throw new Error('Invalid screen subscription');
      room.watch = message.ids; room.screenWatch = message.screen || ''; room.announce();
    } else if (message.type === 'screen') {
      room.screen = message.active === true; room.announce();
    } else if (message.type === 'close') { clearInterval(timer); room.close(); await swarm.destroy(); parentPort.close(); }
  } catch (error) { post('problem', { message: error.message }); }
});
post('status', { status: room.status() });
