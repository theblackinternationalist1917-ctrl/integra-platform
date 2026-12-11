'use strict';
// Reuse the assistant's passage ranking against the draft's immutable source snapshot.
const { indexText, rankPassages, passages } = require('../search');
const { createHash } = require('node:crypto');
const { courseJobs } = require('./courseOutline');
const digest = text => createHash('sha256').update(text).digest('hex');
function sourceContext(sources, query, budget = 5000) {
  if (!sources.length) return [];
  const candidates = sources.map((s, i) => ({ path: String(i), content: s.text }));
  const docs = new Map(candidates.map(s => [s.path, indexText(s.content)]));
  const ranked = rankPassages(query, candidates, docs, { limit: 16 });
  // An outline gets samples from across every document, rather than just the first pages.
  const fallback = candidates.flatMap(s => {
    const spans = passages(s.content);
    return [...new Set([0, Math.floor(spans.length / 2), spans.length - 1])].filter(i => spans[i])
      .map(i => ({ path: s.path, start: spans[i][0], end: spans[i][1] }));
  });
  const selected = [], seen = new Set();
  let left = budget;
  for (const p of [...ranked, ...fallback]) {
    const key = `${p.path}:${p.start}`;
    if (seen.has(key) || selected.length >= 24 || left < 80) continue;
    seen.add(key);
    const s = sources[Number(p.path)], text = s.text.slice(p.start, Math.min(p.end, p.start + left));
    selected.push({ name: s.name, text, start: p.start, end: p.start + text.length,
      fingerprint: digest(s.text), ...(s.revision ? { revision: s.revision } : {}) });
    left -= text.length;
  }
  return selected;
}
function continuity(record, unitIndex, jobKey) {
  const rows = [];
  for (const [i, unit] of record.outline.units.slice(0, unitIndex + 1).entries()) {
    for (const job of courseJobs(unit, i)) {
      if (job.key === jobKey) break;
      if (job.kind !== 'lesson' && job.kind !== 'reading') continue;
      const item = record.jobs[job.key]?.item;
      if (!item) continue;
      const text = item.sections?.map(s => `${s.title}. ${s.body}`) ?? item.steps?.filter(s => s.type === 'read').map(s => s.body) ?? item.ideas?.map(idea => idea.text) ?? [];
      rows.push(`${job.title}: ${job.aim}. Taught: ${text.join(' ').slice(0, 450)}`);
    }
  }
  return rows.slice(-5).join('\n').slice(-3200);
}
module.exports = { sourceContext, continuity, digest };
