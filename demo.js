import { mkdir, readFile } from 'node:fs/promises';
import { mountModule } from './src/host.js';
import { openLocalStore } from './src/local-store.js';

const manifest = JSON.parse(await readFile(new URL('./examples/bulletin/module.json', import.meta.url)));
await mkdir('.preview', { recursive: true });
const store = openLocalStore('.preview/local.sqlite');
try {
  const bulletin = mountModule(manifest, store, id => id === manifest.id);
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
