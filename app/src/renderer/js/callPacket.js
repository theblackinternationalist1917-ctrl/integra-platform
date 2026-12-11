export function pack(chunk) {
  const bytes = new Uint8Array(chunk.byteLength + 9);
  const view = new DataView(bytes.buffer); view.setUint8(0, chunk.type === 'key' ? 1 : 0); view.setFloat64(1, chunk.timestamp);
  chunk.copyTo(bytes.subarray(9)); return bytes;
}
export function unpack(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 10 || bytes.length > 96 * 1024) throw new Error('Invalid media packet');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), timestamp = view.getFloat64(1);
  if (!Number.isFinite(timestamp) || timestamp < 0 || view.getUint8(0) > 1) throw new Error('Invalid media timestamp');
  return { type: view.getUint8(0) ? 'key' : 'delta', timestamp, data: bytes.subarray(9) };
}
