'use strict';
/*
 * Universal Surface Adapters (`src/kernel/surfaceAdapters.js`).
 *
 * Bridges Integra's preserved domain surfaces — Plans, Atlas, Curricula, News Feed Sets,
 * and Shared Docs — seamlessly to and from the ONE canonical `.integra` package format
 * so every asset works identically in Solo Cells, Subnets, Global Networks, offline archives,
 * and the Public Commons without conversion friction.
 */
const { createPackage, readPackageFiles, verifyPackageManifest } = require('./mesh/package');

const SURFACE_SPECS = Object.freeze({
  plan: { primaryFile: 'plan.json', defaultTag: 'plan' },
  atlas: { primaryFile: 'atlas.json', defaultTag: 'atlas' },
  curriculum: { primaryFile: 'curriculum.json', defaultTag: 'curriculum' },
  news_set: { primaryFile: 'feeds.json', defaultTag: 'news' },
});

function normalizePlan(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid plan object');
  return {
    schema: 'integra.plan.v2',
    id: String(raw.id || ''),
    title: String(raw.title || raw.name || 'Untitled Plan').slice(0, 140),
    summary: String(raw.summary || raw.description || '').slice(0, 4000),
    branches: Array.isArray(raw.branches) ? raw.branches : [],
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

function normalizeAtlas(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid atlas object');
  return {
    schema: 'integra.atlas.v2',
    id: String(raw.id || ''),
    title: String(raw.title || raw.name || 'Untitled Atlas').slice(0, 140),
    summary: String(raw.summary || raw.description || '').slice(0, 4000),
    layers: Array.isArray(raw.layers) ? raw.layers : [],
    annotations: Array.isArray(raw.annotations) ? raw.annotations : [],
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

function normalizeCurriculum(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid curriculum object');
  return {
    schema: 'integra.curriculum.v2',
    id: String(raw.id || ''),
    title: String(raw.title || raw.name || 'Untitled Curriculum').slice(0, 140),
    summary: String(raw.summary || raw.description || '').slice(0, 4000),
    lessons: Array.isArray(raw.lessons) ? raw.lessons : Array.isArray(raw.modules) ? raw.modules : [],
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

function normalizeNewsSet(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid news feed set');
  return {
    schema: 'integra.news_set.v2',
    id: String(raw.id || ''),
    title: String(raw.title || raw.name || 'Untitled Feed Set').slice(0, 140),
    summary: String(raw.summary || raw.description || '').slice(0, 4000),
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    items: Array.isArray(raw.items) ? raw.items : [],
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

const NORMALIZERS = {
  plan: normalizePlan,
  atlas: normalizeAtlas,
  curriculum: normalizeCurriculum,
  news_set: normalizeNewsSet,
};

/**
 * Pack any Solo or Shared Plan / Atlas / Curriculum / News Feed Set (plus optional companion
 * notes, PDFs, or datasets) into a signed universal `.integra` package in CAS.
 */
async function packSurface({
  cas,
  identity,
  kind,
  data,
  companions = {},
  tags = [],
  parentHash = null,
  originScope = 'solo',
  areaId = 'general',
  publicCommons = true,
}) {
  const spec = SURFACE_SPECS[kind];
  if (!spec) throw new Error(`Unsupported surface package kind: ${kind}`);
  const normalized = NORMALIZERS[kind](data);
  const files = {
    [spec.primaryFile]: JSON.stringify(normalized, null, 2),
    ...companions,
  };
  return createPackage({
    cas,
    identity,
    kind,
    id: normalized.id || undefined,
    title: normalized.title,
    files,
    meta: {
      tags: [...new Set([spec.defaultTag, ...tags])],
      summary: normalized.summary,
      schema: normalized.schema,
    },
    parentHash,
    originScope,
    areaId,
    publicCommons,
  });
}

/**
 * Unpack a universal `.integra` package back into its normalized native surface object +
 * companion files — ready to mount identically into Solo OR Subnet/Global Network views.
 */
async function unpackSurface(manifest, cas, { peers = [], keyResolver = null } = {}) {
  verifyPackageManifest(manifest);
  const spec = SURFACE_SPECS[manifest.kind];
  if (!spec) throw new Error(`Manifest kind "${manifest.kind}" is not a surface package`);
  const files = await readPackageFiles(manifest, cas, { peers, keyResolver });
  const primaryBuf = files[spec.primaryFile];
  if (!primaryBuf) throw new Error(`Package is missing primary file ${spec.primaryFile}`);
  const parsed = JSON.parse(primaryBuf.toString('utf8'));
  const data = NORMALIZERS[manifest.kind](parsed);
  const companions = {};
  for (const [k, v] of Object.entries(files)) {
    if (k !== spec.primaryFile) companions[k] = v;
  }
  return { kind: manifest.kind, data, companions, manifest };
}

module.exports = {
  SURFACE_SPECS,
  normalizePlan,
  normalizeAtlas,
  normalizeCurriculum,
  normalizeNewsSet,
  packSurface,
  unpackSurface,
};
