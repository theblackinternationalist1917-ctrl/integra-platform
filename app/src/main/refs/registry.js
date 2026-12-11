'use strict';
/*
 * One resolver per kind of thing a reference can point at (plan 07, section 5.2). Each feature
 * registers its own and nothing else: the registry parses, batches and keeps a resolver's mistakes
 * from reaching the page.
 *
 * A resolver answers `resolve(ref, ctx)` with { title, where, excerpt, glyph, access, card }, where
 * `access` is 'ok', 'none' (the person may not read it: nothing else is returned), 'missing'
 * (deleted) or 'elsewhere' (not on this computer). `open(ref, ctx)` says what the window shows,
 * and `search(query, ctx)` feeds the picker and the assistant. Resolving never writes anything.
 */
const { parseRef } = require('./parse');

const MAX_BATCH = 100;
const BLANK = { title: '', where: '', excerpt: '', glyph: '', card: null };
const resolvers = new Map();

function register(kind, resolver) { resolvers.set(kind, resolver); }

/** A ref as text (integra:// or a {kind, id} object) made into the parsed form. */
const parsed = (ref) => (typeof ref === 'string' ? parseRef(ref) : ref && typeof ref === 'object' && resolvers.has(ref.kind) ? ref : null);

async function resolveOne(ref, ctx) {
  const r = parsed(ref), resolver = r && resolvers.get(r.kind);
  if (!resolver) return { ...BLANK, access: 'missing', reason: 'Unknown' };
  try {
    const out = await resolver.resolve(r, ctx);
    return out.access === 'ok' ? { ...BLANK, ...out } : { ...BLANK, access: out.access, glyph: out.glyph || '' };
  } catch { return { ...BLANK, access: 'missing' }; }
}

/** Up to 100 at a time, in order; the rest are refused rather than silently dropped. */
async function resolve(refs, ctx = {}) {
  if (!Array.isArray(refs)) throw new Error('Expected a list of references');
  if (refs.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} references at a time`);
  return Promise.all(refs.map((ref) => resolveOne(ref, ctx)));
}

async function open(ref, ctx = {}) {
  const r = parsed(ref), resolver = r && resolvers.get(r.kind);
  if (!resolver) return null;
  const seen = await resolveOne(r, ctx);
  return seen.access === 'ok' ? resolver.open(r, ctx) : null;
}

async function search(query, ctx = {}, { kinds, limit = 20 } = {}) {
  const q = String(query || '').trim().slice(0, 200), cap = Math.min(Math.max(1, limit | 0), 50);
  const found = await Promise.all([...resolvers].filter(([kind, r]) => r.search && (!kinds || kinds.includes(kind)))
    .map(([kind, r]) => Promise.resolve(r.search(q, ctx)).then((rows) => rows.map((row) => ({ ...row, kind })), () => [])));
  return found.flat().slice(0, cap);
}

module.exports = { register, resolve, open, search, kinds: () => [...resolvers.keys()], MAX_BATCH };
