'use strict';
const keys = require('./keys');
const { VaultSwarm } = require('./swarm');
/** The vault's network: its key's topic, and old keys' topics, where members who were away still look (they are moved on there). */
async function createSwarm(service, id, shared, device, secret) {
  const swarm = new VaultSwarm({ keyPair: device, network: service.network, onConnection: (conn, info) => shared.attach(conn, info) });
  try {
    swarm.start();
    swarm.on('update', () => service.emit('changed', id));
    if (!shared.disabled) {
      swarm.join(keys.topicFor(secret.key));
      for (const { key } of (secret.previous || []).slice(-8)) swarm.join(keys.topicFor(key));
    }
    return swarm;
  } catch (error) { await swarm.destroy(); throw error; }
}

module.exports = { createSwarm };
