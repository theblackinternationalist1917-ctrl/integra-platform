'use strict';
/*
 * Worker-thread entry for the sealed-vault grep (sealedGrep.js). A JS regular expression can
 * backtrack for ever on a pattern a model wrote, so it runs here, where the main process can
 * terminate it. Receives `{ pattern, flags, perNote, files: [{ path, content }] }` batches and
 * answers each with the ripgrep.search result shape: `[{ path, count, hits: [{ line, text, at }] }]`.
 */
const { parentPort } = require('node:worker_threads');

const LINE_CAP = 4000;     // characters kept of a matching line, as ripgrep.js keeps
const SCAN_CAP = 20000;    // characters of a line examined at all: a minified line cannot stall a scan

parentPort.on('message', ({ id, pattern, flags, perNote, files }) => {
  let regex;
  try { regex = new RegExp(pattern, flags); } catch (error) { parentPort.postMessage({ id, error: error.message }); return; }
  const found = [];
  for (const { path, content } of files) {
    let count = 0;
    const hits = [];
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].replace(/\r$/, '');
      const m = regex.exec(line.length > SCAN_CAP ? line.slice(0, SCAN_CAP) : line);
      if (!m) continue;
      count += 1;
      if (hits.length < perNote) hits.push({ line: i + 1, text: line.slice(0, LINE_CAP), at: m.index });
    }
    if (count) found.push({ path, count, hits });
  }
  parentPort.postMessage({ id, found });
});
