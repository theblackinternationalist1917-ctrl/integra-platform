'use strict';
/*
 * The entity index (plan 02 §5.5, A9): companies, banks and people named by features in different layers, joined so
 * that one bank in Carbon Bombs and in BankTrack is one entity. Matching is exact after normalising — case, accents,
 * punctuation and legal suffixes (plc, Ltd, S.A., AG, Inc., Group…) — or through an alias a person (or an accepted
 * assistant proposal) recorded. Near matches are only offered as suggestions; nothing is merged on a guess.
 *
 *   entities.jsonl   { id, kind, name, aliases: [..], links: ["<layer>:<feature>", ..] }   one per line
 */
const SUFFIXES = /\b(plc|ltd|limited|llc|inc|incorporated|corp|corporation|co|company|sa|s a|ag|nv|bv|se|spa|s p a|gmbh|ab|asa|oyj|group|holdings?|the|bank of)\b/g;
const keyOf = (name) => String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(SUFFIXES, ' ').replace(/\s+/g, ' ').trim();
const KIND = /^[a-z][a-z-]{0,30}$/;

function readEntities(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) { try { const e = JSON.parse(line); if (e && typeof e.id === 'string' && KIND.test(e.kind || '')) out.push({ aliases: [], links: [], ...e }); } catch { /* kept in the file */ } }
  return out;
}
const writeEntities = (list) => (list.length ? `${list.map((e) => JSON.stringify({ id: e.id, kind: e.kind, name: e.name, aliases: e.aliases || [], links: [...new Set(e.links || [])].sort() })).join('\n')}\n` : '');

/**
 * Fold the `entities:<kind>` properties of `layers` (data layers' features) into `existing`. Links from these layers
 * are recomputed; entities and aliases from elsewhere are kept.
 */
function rebuild(existing, layers) {
  const layerIds = new Set(layers.map((l) => l.id));
  const list = existing.map((e) => ({ ...e, links: (e.links || []).filter((l) => !layerIds.has(l.split(':')[0])) }));
  const byKey = new Map();
  for (const e of list) for (const name of [e.name, ...(e.aliases || [])]) byKey.set(`${e.kind}|${keyOf(name)}`, e);
  for (const layer of layers) {
    for (const f of layer.features) {
      for (const [prop, names] of Object.entries(f.properties || {})) {
        const m = /^entities:([a-z][a-z-]{0,30})$/.exec(prop);
        if (!m) continue;
        for (const name of (Array.isArray(names) ? names : String(names).split(';')).map((n) => String(n).trim()).filter(Boolean).slice(0, 50)) {
          const k = `${m[1]}|${keyOf(name)}`;
          if (!keyOf(name)) continue;
          let e = byKey.get(k);
          if (!e) { e = { id: `${m[1]}:${keyOf(name).replace(/ /g, '-').slice(0, 60)}`, kind: m[1], name: name.slice(0, 200), aliases: [], links: [] }; list.push(e); byKey.set(k, e); }
          e.links.push(`${layer.id}:${f.id}`);
        }
      }
    }
  }
  return list.filter((e) => e.links.length || (e.aliases || []).length);
}

/** Pairs that look like one entity (same kind, token overlap ≥ 0.8): offered, never applied. */
function suggestions(list, limit = 50) {
  const out = [];
  const tokens = list.map((e) => new Set(keyOf(e.name).split(' ').filter(Boolean)));
  for (let i = 0; i < list.length && out.length < limit; i++) {
    for (let j = i + 1; j < list.length && out.length < limit; j++) {
      if (list[i].kind !== list[j].kind) continue;
      const a = tokens[i], b = tokens[j]; const shared = [...a].filter((t) => b.has(t)).length;
      const score = shared / Math.max(a.size, b.size, 1);
      if (score >= 0.8 && score < 1) out.push({ a: list[i].id, b: list[j].id, names: [list[i].name, list[j].name], score: Number(score.toFixed(2)) });
    }
  }
  return out;
}

module.exports = { keyOf, readEntities, writeEntities, rebuild, suggestions };
