'use strict';
const EventEmitter = require('node:events');
const { Budget } = require('./allocation');
const MAX_FRAME = 112 * 1024, MAX_QUEUE = 256 * 1024;
// Dedicated call connections, never the document synchronization stream.
class Link extends EventEmitter {
  constructor(conn, remoteKey, handshakeHash) {
    super(); Object.assign(this, { conn, remoteKey, handshakeHash });
    this.id = remoteKey.toString('hex'); this.pending = Buffer.alloc(0); this.authed = false;
    this.rate = new Budget(8 * 1024 * 1024); this.controls = new Budget(500);
    this.rx = 0; this.tx = 0; this.closed = false;
    this.timer = setTimeout(() => this.close(), 10000); this.timer.unref?.();
    conn.on('data', data => { try { this.receive(data); } catch { this.close(); } });
    conn.on('error', () => this.close()); conn.on('close', () => this.close()); conn.on('end', () => this.close());
  }
  receive(data) {
    if (this.closed || !this.rate.take(data.length)) return this.close();
    this.rx += data.length;
    // Stream chunks may contain several frames; retain at most one incomplete frame.
    let offset = 0;
    while (offset < data.length) {
      const want = this.pending.length < 4 ? 4 : this.pending.readUInt32BE(0) + 4;
      if (want > MAX_FRAME + 4 || want < 4) throw new Error('Oversized call frame');
      const take = Math.min(want - this.pending.length, data.length - offset);
      this.pending = Buffer.concat([this.pending, data.subarray(offset, offset + take)]); offset += take;
      if (this.pending.length < 4) continue;
      const length = this.pending.readUInt32BE(0);
      if (length < 2 || length > (this.authed ? MAX_FRAME : 4096)) throw new Error('Invalid call frame');
      if (this.pending.length !== length + 4) continue;
      const bytes = this.pending.subarray(4), head = bytes.readUInt16BE(0);
      if (head > 10000 || head + 2 > bytes.length) throw new Error('Invalid call header');
      const header = JSON.parse(bytes.subarray(2, head + 2).toString());
      const body = bytes.subarray(head + 2); this.pending = Buffer.alloc(0);
      if (!header || typeof header !== 'object' || Array.isArray(header) || typeof header.type !== 'string') throw new Error('Invalid call message');
      if (!['media', 'forward', 'probe'].includes(header.type) && !this.controls.take(1)) throw new Error('Call control flood');
      this.emit('message', header, body);
      if (this.closed) break;
    }
  }
  send(header, body = Buffer.alloc(0)) {
    if (this.closed || this.conn.writableLength > MAX_QUEUE) return false;
    const head = Buffer.from(JSON.stringify(header));
    if (head.length > 10000 || head.length + body.length + 2 > MAX_FRAME) return false;
    const out = Buffer.alloc(6 + head.length + body.length);
    out.writeUInt32BE(out.length - 4); out.writeUInt16BE(head.length, 4); head.copy(out, 6); body.copy(out, 6 + head.length);
    try { this.conn.write(out); this.tx += out.length; return true; } catch { this.close(); return false; }
  }
  authenticated() { this.authed = true; clearTimeout(this.timer); }
  close() {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer); this.pending = Buffer.alloc(0);
    this.conn.destroy(); this.emit('closed');
  }
}
module.exports = { Link, MAX_QUEUE };
