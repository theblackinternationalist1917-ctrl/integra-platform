'use strict';
/*
 * Finding the other members: one Hyperswarm per shared vault, announcing and looking up the
 * vault's topic on the HyperDHT and punching through home routers to connect directly.
 * Connections are Noise-encrypted end to end; the public bootstrap nodes only introduce
 * peers and never see vault data, and the topic is a hash that names nothing.
 *
 * One swarm per vault, each with that vault's device identity (keys.deviceFor), so a
 * connection always belongs to exactly one vault.
 *
 * Tests and the live bench point it at a local DHT instead: INTEGRA_DHT_BOOTSTRAP=host:port[,…]
 * (and INTEGRA_DHT_HOST to bind, which a loopback testnet on this Mac needs).
 */
const EventEmitter = require('node:events');
const Hyperswarm = require('hyperswarm');
const DHT = require('hyperdht');

function networkFromEnv(env = process.env) {
  const out = {};
  if (env.INTEGRA_DHT_BOOTSTRAP) {
    out.bootstrap = env.INTEGRA_DHT_BOOTSTRAP.split(',').map((s) => s.trim()).filter(Boolean).map((hp) => {
      const at = hp.lastIndexOf(':');
      return { host: hp.slice(0, at), port: Number(hp.slice(at + 1)) };
    });
  }
  if (env.INTEGRA_DHT_HOST) out.host = env.INTEGRA_DHT_HOST;
  return out;
}

class VaultSwarm extends EventEmitter {
  constructor({ keyPair, network = {}, onConnection }) {
    super();
    this.keyPair = keyPair;
    this.network = network;
    this.onConnection = onConnection;
    this.topics = new Map(); // hex -> discovery
  }

  start() {
    const dht = this.network.bootstrap || this.network.host
      ? new DHT({ bootstrap: this.network.bootstrap, host: this.network.host, keyPair: this.keyPair })
      : undefined;
    this.swarm = new Hyperswarm({ keyPair: this.keyPair, ...(dht ? { dht } : {}) });
    this.swarm.on('connection', (conn) => {
      conn.on('error', () => {}); // a dropped link is routine; the peer reports the close
      this.onConnection(conn, { remoteKey: conn.remotePublicKey, handshakeHash: conn.handshakeHash, remoteHost: conn.rawStream?.remoteHost || null });
    });
    this.swarm.on('update', () => this.emit('update'));
    return this;
  }

  join(topic) {
    const hex = topic.toString('hex');
    if (this.topics.has(hex)) return;
    this.topics.set(hex, this.swarm.join(topic, { server: true, client: true }));
  }

  async leave(topic) {
    const hex = topic.toString('hex');
    if (!this.topics.has(hex)) return;
    this.topics.delete(hex);
    await this.swarm.leave(topic);
  }

  /** Whether this Mac can reach the network at all (the DHT answered). */
  get online() {
    const dht = this.swarm?.dht;
    return Boolean(dht && dht.bootstrapped && dht.online !== false);
  }

  async destroy() {
    await this.swarm?.destroy();
  }
}

module.exports = { VaultSwarm, networkFromEnv };
