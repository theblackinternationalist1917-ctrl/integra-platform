'use strict';
/*
 * Frames on a member-to-member connection (already Noise-encrypted by Hyperswarm).
 *
 *   [u32 length][u8 type][u16 header length][JSON header][payload bytes]
 *
 * The header is small JSON (which document, which file); the payload is raw bytes (a Yjs
 * update, a slice of a file). Everything is bounded and checked: a frame over the size
 * limit, a header that is not a plain object, or an unknown type ends the connection.
 */
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_HEADER = 1024 * 1024;

const TYPES = {
  AUTH: 1, DIGEST: 2, SYNC1: 3, SYNC2: 4, UPDATE: 5, AWARENESS: 6, BLOB_WANT: 7, BLOB_PART: 8, ROTATE: 9,
  POLICY: 10, BASE_WANT: 11, BASE_PART: 12, STATE_PART: 13, WORKFLOW: 14,
  // Continuity: what this replica holds (REUNION), a checkpoint it does not hold (BASE_NONE),
  // and a coordinator's signed choice of continuation (RECOVERY).
  REUNION: 15, BASE_NONE: 16, RECOVERY: 17, COPY_REQUEST: 18, RECOVERY_COPY: 19, SERVICE: 20, GRANT_SET: 21, GRANT: 22, AUTHORITY: 23, HANDOVER: 24, RECEIPT: 25, QUORUM: 26,
  // Network library objects on demand (libraryTransfer.js); sent only to members whose AUTH says library: 1.
  LIB_WANT: 27, LIB_PART: 28, LIB_NONE: 29,
};
const NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k]));

function encode(type, header = {}, payload = null) {
  const code = TYPES[type];
  if (!code) throw new Error(`Unknown frame type ${type}`);
  const head = Buffer.from(JSON.stringify(header), 'utf8');
  const body = payload ? Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength) : Buffer.alloc(0);
  const length = 1 + 2 + head.length + body.length;
  if (head.length > 0xffff || length > MAX_FRAME) throw new Error('Frame too large');
  const out = Buffer.alloc(4 + length);
  out.writeUInt32BE(length, 0);
  out[4] = code;
  out.writeUInt16BE(head.length, 5);
  head.copy(out, 7);
  body.copy(out, 7 + head.length);
  return out;
}

/**
 * Turns a byte stream into frames. `push(chunk)` returns the complete frames so far;
 * anything malformed throws, and the caller ends the connection.
 *
 * `limit` is the largest frame accepted, and the caller raises it once the other side has
 * proved itself: before that, a stranger may not make this Mac hold megabytes for it. Chunks
 * are joined only once a whole frame is there, so a large frame costs one copy, not one per
 * chunk.
 */
class FrameReader {
  constructor(limit = MAX_FRAME) { this.chunks = []; this.size = 0; this.limit = limit; }

  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    const frames = [];
    while (this.size >= 4) {
      if (this.chunks[0].length < 4) this.#join();
      const length = this.chunks[0].readUInt32BE(0);
      if (length < 3 || length > Math.min(this.limit, MAX_FRAME)) throw new Error('Bad frame length');
      if (this.size < 4 + length) break;
      this.#join();
      const buffer = this.chunks[0];
      frames.push(decode(buffer.subarray(4, 4 + length)));
      const rest = buffer.subarray(4 + length);
      this.chunks = rest.length ? [rest] : [];
      this.size = rest.length;
    }
    return frames;
  }

  #join() { if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks, this.size)]; }
}

function decode(frame) {
  const type = NAMES[frame[0]];
  if (!type) throw new Error('Unknown frame type');
  const headLength = frame.readUInt16BE(1);
  if (headLength > MAX_HEADER || 3 + headLength > frame.length) throw new Error('Bad frame header');
  let header;
  try { header = JSON.parse(frame.subarray(3, 3 + headLength).toString('utf8')); } catch { throw new Error('Bad frame header'); }
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('Bad frame header');
  return { type, header, payload: Buffer.from(frame.subarray(3 + headLength)) };
}

/** Wait for a backpressured peer stream to drain, or fail if it closes or stalls. */
function drained(conn, ms = 30 * 1000) {
  return new Promise((resolve, reject) => {
    const done = (error) => { clearTimeout(timer); conn.off?.('drain', ok); conn.off?.('close', gone); if (error) reject(error); else resolve(); };
    const ok = () => done(), gone = () => done(new Error('closed'));
    const timer = setTimeout(() => done(new Error('The other member stopped receiving')), ms);
    conn.once('drain', ok); conn.once('close', gone);
  });
}

module.exports = { encode, FrameReader, TYPES, MAX_FRAME, drained };
