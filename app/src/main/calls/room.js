'use strict';
const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const keys = require('../collab/keys');
const { Allocator, Budget, Capacity } = require('./allocation');
const { MediaCrypto, verifyDelegation, HEX, MAX_MEMBERS } = require('./crypto');

class CallRoom extends EventEmitter {
  constructor(config) {
    super(); this.config = config; this.id = Buffer.from(config.pair.publicKey).toString('hex');
    this.media = new MediaCrypto({ publicKey: Buffer.from(config.pair.publicKey), secretKey: Buffer.from(config.pair.secretKey) });
    this.links = new Map(); this.pending = new Set(); this.allocator = new Allocator();
    this.capacity = new Capacity(config.limit); this.budget = new Budget(this.capacity.estimate);
    this.watch = []; this.screen = false; this.screenWatch = ''; this.sent = 0; this.forwarded = 0; this.dropped = 0; this.received = 0;
    this.closed = false; this.probeIndex = 0; this.round = 0;
  }
  attach(link) {
    if (this.closed || this.pending.size >= 8 || this.links.has(link.id)) { link.close(); return false; }
    this.pending.add(link);
    link.on('message', (h, body) => { try { this.message(link, h, body); } catch (error) { this.emit('diagnostic', error.message); link.close(); } });
    link.on('closed', () => {
      this.pending.delete(link);
      if (this.links.get(link.id) !== link) return;
      link.mediaKey?.fill(0); this.links.delete(link.id);
      if (!this.closed) { this.rotate(); this.announce(); this.emit('changed'); }
    });
    const proof = keys.proofFor(Buffer.from(this.config.secret), link.handshakeHash, Buffer.from(this.config.pair.publicKey));
    link.send({ type: 'auth', cert: this.config.cert, proof: proof.toString('hex'), alias: this.config.alias });
    return true;
  }
  message(link, h, body) {
    if (!link.authed) {
      if (h.type !== 'auth' || body.length || !verifyDelegation(h.cert, link.remoteKey, this.config) ||
          !keys.proofMatches(Buffer.from(this.config.secret), link.handshakeHash, link.remoteKey, Buffer.from(h.proof || '', 'hex'))) throw new Error('Call authentication failed');
      if (this.links.size >= MAX_MEMBERS - 1) { link.send({ type: 'full' }); setTimeout(() => link.close(), 100); return; }
      if ([...this.links.values()].some(p => p.device === h.cert.device)) throw new Error('Duplicate device');
      this.pending.delete(link); link.authenticated(); link.device = h.cert.device;
      link.alias = keys.cleanName(h.alias, 40) || 'Participant'; link.offer = null; link.seen = new Set(); link.maxSeq = 0;
      this.links.set(link.id, link); this.rotate(); this.announce(); this.emit('changed'); return;
    }
    if (h.type === 'full') { this.emit('problem', 'This call has reached its 64-participant limit.'); this.close(); return; }
    if (h.type === 'key') {
      if (body.length !== 32 || !/^[0-9a-f]{32}$/.test(h.generation)) throw new Error('Bad media key');
      link.mediaKey?.fill(0); link.mediaKey = Buffer.from(body); link.generation = h.generation; link.seen.clear(); link.maxSeq = 0; return;
    }
    if (h.type === 'offer') {
      if (body.length || !Number.isFinite(h.capacity) || h.capacity < 0 || h.capacity > 12500000 ||
          !Array.isArray(h.links) || h.links.length >= MAX_MEMBERS || !h.links.every(id => HEX.test(id)) ||
          !Array.isArray(h.watch) || h.watch.length > 6 || !h.watch.every(id => HEX.test(id)) ||
          (h.screenWatch && !HEX.test(h.screenWatch)) || typeof h.screen !== 'boolean') throw new Error('Bad capacity offer');
      link.offer = { capacity: h.capacity, links: new Set(h.links), watch: h.watch, screen: h.screen, screenWatch: h.screenWatch || '', time: Date.now() };
      const known = [...new Set([this.id, ...this.links.keys(), ...[...this.links.values()].flatMap(p => [...(p.offer?.links || [])])])].sort();
      if (known.length > MAX_MEMBERS) {
        const allowed = new Set(known.slice(0, MAX_MEMBERS));
        if (!allowed.has(this.id)) { this.emit('problem', 'This call has reached its 64-participant limit.'); this.close(); }
        else for (const p of this.links.values()) if (!allowed.has(p.id)) p.close();
      }
      return;
    }
    if (h.type === 'probe') {
      if ((body.length < 1024 || body.length > 32768) || !/^[0-9a-f]{16}$/.test(h.nonce) || Date.now() - (link.lastProbe || 0) < 1000) throw new Error('Bad capacity probe');
      link.lastProbe = Date.now(); link.send({ type: 'ack', nonce: h.nonce }); return;
    }
    if (h.type === 'ack') {
      if (body.length || !link.probe || link.probe.nonce !== h.nonce) return;
      this.capacity.sample(link.probe.bytes, Date.now() - link.probe.time); link.probe = null; this.budget.set(this.capacity.estimate); return;
    }
    if (h.type !== 'media' && h.type !== 'forward') throw new Error('Unknown call message');
    if (h.roster !== this.rosterHash || typeof h.dest !== 'string' || h.dest.length > 88) return;
    const indices = [...Buffer.from(h.dest, 'base64')];
    if (!indices.length || indices.some(i => i >= this.rosterIds.length)) throw new Error('Invalid media recipients');
    h = { ...h, targets: indices.map(i => this.rosterIds[i]) };
    const source = this.links.get(h.source);
    if (!source || !source.mediaKey || source.generation !== h.generation) return;
    if (!MediaCrypto.verify(h, body)) throw new Error('Unauthenticated media');
    if (h.type === 'forward' && h.source !== link.id) throw new Error('Relaying a relay is forbidden');
    if (h.seq <= source.maxSeq - 256 || source.seen.has(h.seq)) return;
    source.maxSeq = Math.max(source.maxSeq, h.seq); source.seen.add(h.seq);
    for (const seq of source.seen) if (seq <= source.maxSeq - 256) source.seen.delete(seq);
    if (h.type === 'forward') {
      const targets = h.targets.filter(id => id !== this.id);
      // Unknown destinations never cause arbitrary network connections.
      if (targets.some(id => !this.links.has(id))) { this.dropped++; return; }
      const cost = (body.length + 400) * targets.length;
      if (!this.budget.take(cost)) { this.dropped++; return; }
      for (const id of targets) {
        if (this.sendMedia(this.links.get(id), 'media', h, body)) this.forwarded += body.length;
        else { this.dropped++; this.capacity.congested(); }
      }
    }
    if (h.targets.includes(this.id)) {
      const data = MediaCrypto.decrypt(h, body, source.mediaKey);
      this.received += data.length; this.emit('media', { source: source.id, kind: h.kind, seq: h.seq, data });
    }
  }
  rotate() {
    this.media.rotate();
    for (const p of this.links.values()) {
      if (!p.send({ type: 'key', generation: this.media.generation }, this.media.key)) p.close();
    }
  }
  announce() {
    this.rosterIds = [this.id, ...this.links.keys()].sort();
    this.rosterHash = crypto.createHash('sha256').update(this.rosterIds.join('')).digest('hex').slice(0, 32);
    const h = { type: 'offer', capacity: this.capacity.estimate, links: [...this.links.keys()], watch: this.watch, screen: this.screen, screenWatch: this.screenWatch };
    for (const p of this.links.values()) p.send(h);
  }
  publish(kind, data) {
    if (this.closed || !this.ready()) return false;
    const targets = [...this.links.values()].filter(p => p.mediaKey && (kind === 'audio' ||
      (kind === 'screen' ? p.offer?.screenWatch === this.id : p.offer?.watch.includes(this.id)))).map(p => p.id);
    if (!targets.length) return false;
    const { h, body } = this.media.encrypt(kind, targets, data);
    const candidates = [{ id: this.id, capacity: this.capacity.estimate }, ...[...this.links.values()]
      .filter(p => p.offer && Date.now() - p.offer.time < 12000 && targets.every(id => id === p.id || p.offer.links.has(id)))
      .map(p => ({ id: p.id, capacity: p.offer.capacity }))];
    const relay = this.allocator.choose(candidates, body.length + 400, id => targets.length - Number(targets.includes(id)));
    if (!relay) return false;
    const destinations = relay === this.id ? targets : [relay];
    const cost = (body.length + 400) * destinations.length;
    if (!this.budget.take(cost)) { this.dropped++; return false; }
    let ok = true;
    for (const id of destinations) {
      const p = this.links.get(id);
      if (!p || !this.sendMedia(p, relay === this.id ? 'media' : 'forward', h, body)) { ok = false; this.dropped++; this.capacity.congested(); }
      else this.sent += body.length;
    }
    return ok;
  }
  sendMedia(peer, type, h, body) {
    const { targets, source, generation, seq, kind } = h;
    const indices = targets.map(id => this.rosterIds.indexOf(id));
    if (indices.some(i => i < 0)) return false;
    return peer.send({ source, generation, seq, kind, type, roster: this.rosterHash, dest: Buffer.from(indices).toString('base64') }, body);
  }
  tick() {
    if (this.closed) return;
    this.round++;
    this.budget.set(this.capacity.estimate);
    if (this.round % 5 === 0) {
      this.announce();
      const peers = [...this.links.values()]; const p = peers[this.probeIndex++ % peers.length];
      const bytes = Math.min(32768, Math.floor(this.capacity.estimate / 4));
      if (p && this.budget.take(bytes + 400)) {
        p.probe = { nonce: crypto.randomBytes(8).toString('hex'), time: Date.now(), bytes };
        p.send({ type: 'probe', nonce: p.probe.nonce }, Buffer.alloc(bytes));
      }
    }
    this.emit('changed');
  }
  status() {
    return { id: this.id, participants: [{ id: this.id, alias: this.config.alias || 'You', capacity: this.capacity.estimate, screen: this.screen },
      ...[...this.links.values()].map(p => ({ id: p.id, alias: p.alias, capacity: p.offer?.capacity || 0, screen: p.offer?.screen || false }))],
    sent: this.sent, forwarded: this.forwarded, received: this.received, dropped: this.dropped,
    capacity: this.capacity.estimate, samples: this.capacity.samples, limit: this.capacity.limit, ready: this.ready() };
  }
  ready() {
    // Do not publish into inconsistent partial rosters during simultaneous joins or partitions.
    const members = [this.id, ...this.links.keys()];
    return this.links.size > 0 && [...this.links.values()].every(p => p.offer && p.mediaKey &&
      Date.now() - p.offer.time < 12000 && p.offer.links.size === members.length - 1 && members.every(id => id === p.id || p.offer.links.has(id)));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const p of [...this.pending, ...this.links.values()]) p.close();
    this.media.destroy(); Buffer.from(this.config.secret).fill(0); this.links.clear(); this.pending.clear();
  }
}
module.exports = { CallRoom };
