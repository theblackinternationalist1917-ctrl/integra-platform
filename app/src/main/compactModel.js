'use strict';

const path = require('node:path');
const { CATALOG } = require('./localModels');

// The compact model is bundled for Newsfeed.
const COMPACT_MODEL = CATALOG.find(entry => entry.id === 'qwen3.5-0.8b');
const COMPACT_DIR = 'models/compact';
const COMPACT_NOTICES = ['QWEN-LICENSE.txt', 'QWEN-NOTICE.txt'];

function bundledCompactModel(resourcesPath = process.resourcesPath) {
  return resourcesPath ? path.join(resourcesPath, COMPACT_DIR, COMPACT_MODEL.file) : '';
}

module.exports = { COMPACT_MODEL, COMPACT_DIR, COMPACT_NOTICES, bundledCompactModel };
