import { mkdir } from 'node:fs/promises';
import { readModuleManifest } from './src/load-module.js';
import { createRegistry } from './src/registry.js';
import { openLocalStore } from './src/local-store.js';

const manifest = await readModuleManifest(new URL('./examples/bulletin/module.json', import.meta.url));
await mkdir('.preview', { recursive: true });
const store = openLocalStore('.preview/local.sqlite');
try {
  const bulletin = createRegistry(store, id => id === manifest.id).enable(manifest);
  const previous = process.argv[2];
  if (previous) {
    const item = await bulletin.read(previous);
    if (!item) throw new Error('Record not found');
    console.log(item);
  } else {
    const item = await bulletin.create({ title: 'Review the workspace template', description: 'Try it in a fresh vault.' });
    console.log('Quick Note reference:', item.link);
    console.log('Reopen locally: node demo.js', item.recordId);
  }
} finally {
  store.close();
}
