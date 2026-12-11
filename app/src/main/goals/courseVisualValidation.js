'use strict';
// Parse specialist notations before acceptance, independently of the renderer or an AI verdict.
async function specialistCheck(value) {
  if (value.kind === 'formula') require('katex').renderToString(value.tex, { throwOnError: true, trust: false, strict: 'error', maxExpand: 200 });
  if (value.kind === 'molecule') {
    const rings = new Map();
    for (const token of value.smiles.replace(/\[[^\]]*\]/g, '').match(/%\d{2}|\d/g) || []) rings.set(token, (rings.get(token) || 0) + 1);
    if ([...rings.values()].some(count => count % 2)) throw new Error('Molecular ring labels must close in pairs');
    const { default: lib } = await import('../../renderer/vendor/course-libraries/smiles-drawer/smiles-drawer.min.mjs');
    await new Promise((resolve, reject) => lib.parse(value.smiles, resolve, reject));
  }
  if (value.kind === 'music') {
    const lib = require('../../renderer/vendor/course-libraries/abcjs/abcjs-basic-min.js');
    const { musicAbc } = await import('../../renderer/js/courseSpecialistSpec.js');
    const tunes = lib.parseOnly(musicAbc(value));
    if (!tunes.length || tunes.some(t => t.warnings?.length)) throw new Error('Music notation must parse without warnings');
  }
  if (value.kind === 'function') {
    const { compile } = await import('../../renderer/js/courseFormula.js');
    const fn = compile(value.expression, ['x']), [lo, hi] = value.domain;
    if (!Array.from({ length: 101 }, (_, i) => fn.at({ x: lo + (hi-lo)*i/100 })).some(Number.isFinite))
      throw new Error('Function has no finite values in its domain');
  }
}
module.exports = { specialistCheck };
