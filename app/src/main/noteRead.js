'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { openNoFollow } = require('./noFollow');
const NOTE_BYTES = 32 * 1024 * 1024;
async function readHandle(handle, limit = NOTE_BYTES) {
  const stat = await handle.stat();
  if (!stat.isFile()) throw new Error('Only files can be read as notes');
  if (stat.size > limit) throw new Error('Note is too large to open safely');
  const bytes = Buffer.alloc(stat.size + 1);
  let total = 0;
  while (total < bytes.length) {
    const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  const after = await handle.stat();
  if (total !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
    throw new Error('Note changed while reading; try again');
  return { content: bytes.subarray(0, total).toString('utf8'), mtimeMs: stat.mtimeMs, size: stat.size };
}
async function readNoteFile(file, limit) {
  const handle = await openNoFollow(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try { return await readHandle(handle, limit); } finally { await handle.close(); }
}
module.exports = { readHandle, readNoteFile, NOTE_BYTES };
