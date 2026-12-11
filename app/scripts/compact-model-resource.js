'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { localModels } = require('../src/main/localModels');
const { COMPACT_MODEL, COMPACT_DIR, COMPACT_NOTICES, bundledCompactModel } = require('../src/main/compactModel');

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyCompactModel(file) {
  if (fs.statSync(file).size !== COMPACT_MODEL.bytes || await sha256(file) !== COMPACT_MODEL.sha256) {
    throw new Error('The bundled compact model must match the pinned Qwen 3.5 0.8B catalog file');
  }
}

async function compactResources(root, work, supplied = process.env.INTEGRA_COMPACT_MODEL) {
  let model = supplied;
  if (!model) {
    const cache = localModels(work);
    await cache.download(COMPACT_MODEL.id);
    model = cache.pathOf(COMPACT_MODEL.id);
  }
  await verifyCompactModel(model);
  return [{ from: model, to: `${COMPACT_DIR}/${COMPACT_MODEL.file}` },
    ...COMPACT_NOTICES.map(name => ({ from: path.join(root, 'assets', 'models', name), to: `${COMPACT_DIR}/${name}` }))];
}

async function copyCompactResources(resources, destination) {
  for (const { from, to } of resources) {
    const file = path.join(destination, to);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(from, file);
  }
  await verifyCompactModel(bundledCompactModel(destination));
}

module.exports = { compactResources, copyCompactResources, verifyCompactModel, sha256 };
