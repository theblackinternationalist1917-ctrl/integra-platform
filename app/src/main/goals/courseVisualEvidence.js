'use strict';
// Reject unsourced measurements and invented coordinates before a visual enters a course.
function visualEvidence(value, sources) {
  if (!value || !['chart', 'map'].includes(value.kind)) return;
  const text = sources.map(s => s.text).join('\n').toLowerCase();
  const numbers = new Set((text.replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '').match(/-?\d+(?:\.\d+)?/g) || []).map(Number));
  if (value.kind === 'chart') {
    const illustrative = /illustrative|hypothetical|made.up|worked example/i.test(`${value.caption} ${value.dataNote}`);
    if (illustrative) return;
    for (const s of value.series) for (const p of s.values) {
      if (!numbers.has(p.y) || (value.chart !== 'bar' && !numbers.has(p.x)))
        throw new Error('Chart measurements are not in the supplied passages. Use sourced data, or explicitly label the numbers illustrative in the caption and data note.');
    }
  } else for (const p of value.places) {
    if (!numbers.has(p.lat) || !numbers.has(p.lon) || !text.includes(p.label.toLowerCase()))
      throw new Error('Map labels and coordinates must appear in the supplied passages. Choose another medium if coordinates are unavailable.');
  }
}
module.exports = { visualEvidence };
