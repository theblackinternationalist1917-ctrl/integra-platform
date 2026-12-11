import { randomUUID } from 'node:crypto';

const segment = /^[a-z][a-z0-9-]{0,31}$/;
const moduleId = /^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,31}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const format = 'integra.module.preview/1';

function valid(pattern, value) {
  return typeof value === 'string' && pattern.test(value) && value.trim() === value;
}

function validateFields(fields, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)
      || Object.keys(values).length !== fields.length
      || fields.some(key => !Object.hasOwn(values, key) || typeof values[key] !== 'string'
        || Buffer.byteLength(values[key]) > 8192)) {
    throw new Error('Record must contain the declared string fields (8 KiB each)');
  }
  return Object.fromEntries(fields.map(key => [key, values[key]]));
}

// Mount data only. The trusted caller supplies its own store and grant check.
export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object'
      || Object.keys(manifest).some(k => !['id', 'name', 'format', 'record'].includes(k))
      || (manifest.name !== undefined && (typeof manifest.name !== 'string' || manifest.name.length > 100)))
    throw new Error('Invalid module manifest');
  const { id, record } = manifest;
  if (manifest.format !== format || !valid(moduleId, id) || !valid(segment, record?.kind)
      || Object.keys(record).some(k => !['kind', 'fields'].includes(k))
      || !Array.isArray(record.fields) || !record.fields.length || record.fields.length > 16
      || record.fields.some(key => !valid(segment, key))
      || new Set(record.fields).size !== record.fields.length) {
    throw new Error('Invalid module manifest');
  }
  return manifest;
}

export function mountModule(manifest, store, authorize) {
  const { id, record } = validateManifest(manifest);
  const fields = [...record.fields];
  const kind = record.kind;
  const prefix = id + '.' + kind + '.';

  function location(recordId) {
    if (!valid(uuid, recordId)) throw new Error('Invalid record ID');
    return 'record-' + prefix + recordId + '.md';
  }

  function requireGrant(action) {
    if (authorize(id, action) !== true) throw new Error('Permission denied: ' + action);
  }

  return {
    async create(values) {
      const data = validateFields(fields, values);
      const recordId = randomUUID();
      const path = location(recordId);
      // One JSON object in a Markdown file. Vault peers already replicate these bytes.
      const bytes = JSON.stringify({ format, module: id, kind, recordId, data }) + '\n';
      requireGrant('create');
      await store.create(path, bytes);
      return { recordId, path, link: '[[' + path.slice(0, -3) + ']]' };
    },
    async read(recordId) {
      const path = location(recordId);
      requireGrant('read');
      const bytes = await store.read(path);
      requireGrant('read');
      if (bytes == null) return null;
      if (typeof bytes !== 'string' || Buffer.byteLength(bytes) > 1024 * 1024) throw new Error('Invalid record size');
      const entry = JSON.parse(bytes);
      if (entry.format !== format || entry.module !== id || entry.kind !== kind || entry.recordId !== recordId)
        throw new Error('Record identity mismatch');
      return validateFields(fields, entry.data);
    }
  };
}
