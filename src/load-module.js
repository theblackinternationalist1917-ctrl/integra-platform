import { open } from 'node:fs/promises';
import { validateManifest } from './host.js';

export async function readModuleManifest(filename) {
  const file = await open(filename, 'r');
  try {
    if (!(await file.stat()).isFile()) throw new Error('Expected a manifest file');
    const buffer = Buffer.alloc(16385);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset === buffer.length) throw new Error('Manifest exceeds 16 KiB');
    const json = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
    return validateManifest(JSON.parse(json));
  } finally {
    await file.close();
  }
}
