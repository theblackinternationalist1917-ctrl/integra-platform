'use strict';
/** Office extraction runs away from Electron's UI thread, with finite memory and time. */
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const SUPPORTED = /\.(docx|rtf|odt|html?)$/i;

function convert(name, bytes, { timeout = 30000 } = {}) {
  if (typeof name !== 'string' || !SUPPORTED.test(name)) return Promise.reject(new Error(`${name} is not supported on ${process.platform === 'win32' ? 'Windows' : 'Linux'}. Use DOCX, RTF, ODT, HTML, text or PDF.`));
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 25 * 1024 * 1024)
    return Promise.reject(new Error(`${name} must be a nonempty file no larger than 25 MB`));
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'officeExtract.js'), {
      workerData: { name, bytes }, resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    });
    let settled = false;
    const finish = (error, text) => {
      if (settled) return;
      settled = true; clearTimeout(timer); worker.terminate();
      error ? reject(error) : resolve(text.slice(0, 400000));
    };
    const timer = setTimeout(() => finish(new Error(`${name} took too long to read`)), timeout);
    worker.once('message', value => finish(value.error ? new Error(`${name} could not be read: ${value.error}`) : null, value.text));
    worker.once('error', error => finish(new Error(`${name} could not be read: ${error.message}`)));
    worker.once('exit', () => finish(new Error(`${name} could not be read`)));
  });
}
module.exports = { convert, SUPPORTED };
