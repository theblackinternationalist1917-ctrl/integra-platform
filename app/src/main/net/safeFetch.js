'use strict';
/*
 * The one way Integra's own features read the web (plan 01 §5.4, plan 02 §5.3): atlas recipes now, feeds and mail
 * autoconfig later. Main process only; the page never fetches.
 *
 *   - refuses loopback, private, link-local and multicast addresses, checked after DNS so rebinding cannot dodge it;
 *   - https, or http that is upgraded where the site allows; at most 5 redirects; 20 s; a byte cap, streamed;
 *   - the OS trust store plus the engine's CA blocklist (tlsBlocklist.js); no cookies; a plain User-Agent.
 */
const https = require('node:https');
const http = require('node:http');
const dns = require('node:dns');
const net = require('node:net');
const tls = require('node:tls');
const { refusal } = require('./tlsBlocklist');

const UA = 'Integra (+atlas, feeds)';
let systemCa = null;
const caList = () => { if (!systemCa) { try { systemCa = [...new Set([...tls.getCACertificates('system'), ...tls.rootCertificates])]; } catch { systemCa = tls.rootCertificates; } } return systemCa; };

function privateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff') || (v.startsWith('::ffff:') && privateAddress(v.slice(7)));
}

function lookupGuard(allowLocal) {
  return (host, options, callback) => dns.lookup(host, { ...options, all: false }, (err, address, family) => {
    if (err) return callback(err);
    if (!allowLocal && privateAddress(address)) return callback(Object.assign(new Error('Not allowed: local network address'), { code: 'ELOCAL' }));
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  });
}

/**
 * GET `url` → { url (final), status, headers, contentType, body: Buffer }. Throws with a person-readable message.
 * `allowLocal` exists for benches against a local server; nothing in the app sets it.
 */
function safeFetch(url, { maxBytes = 5 * 1024 * 1024, timeout = 20000, accept = '*/*', headers = {}, allowLocal = false, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch { return reject(new Error('That is not a web address')); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return reject(new Error('Only plain http(s) addresses can be read'));
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!allowLocal && net.isIP(host) && privateAddress(host)) return reject(Object.assign(new Error('Not allowed: local network address'), { code: 'ELOCAL' }));
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(parsed, {
      method: 'GET', lookup: lookupGuard(allowLocal), timeout, ca: parsed.protocol === 'https:' ? caList() : undefined,
      headers: { 'User-Agent': UA, Accept: accept, 'Accept-Encoding': 'identity', ...headers },
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('Too many redirects'));
        const next = new URL(res.headers.location, parsed);
        if (parsed.protocol === 'https:' && next.protocol !== 'https:') return reject(new Error('Refused a redirect from https to http'));
        return resolve(safeFetch(next.href, { maxBytes, timeout, accept, headers, allowLocal, redirects: redirects - 1 }));
      }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > maxBytes) { req.destroy(new Error(`The page is larger than ${Math.round(maxBytes / 1048576)} MB`)); return; } chunks.push(c); });
      res.on('end', () => resolve({ url: parsed.href, status: res.statusCode, headers: res.headers, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    if (parsed.protocol === 'https:') req.on('socket', (socket) => {
      if (!req.reusedSocket) socket.once('secureConnect', () => {
        const why = refusal(socket.getPeerCertificate(true));
        if (why) req.destroy(new Error(`Refused: the site uses ${why}`));
      });
    });
    req.on('timeout', () => req.destroy(new Error('The site took too long to answer')));
    req.on('error', (e) => reject(e.code === 'ELOCAL' ? e : new Error(e.message.startsWith('Refused') || e.message.startsWith('The ') || e.message.startsWith('Not allowed') ? e.message : `Could not read ${parsed.hostname}: ${e.code || e.message}`)));
    req.end();
  });
}

/** Does robots.txt let Integra read `url`? Missing or unreadable robots.txt allows it. */
async function robotsAllow(url, cache = new Map(), fetcher = safeFetch) {
  const u = new URL(url);
  if (!cache.has(u.origin)) {
    let rules = [];
    try {
      const r = await fetcher(`${u.origin}/robots.txt`, { maxBytes: 512 * 1024, timeout: 10000 });
      if (r.status === 200) {
        let applies = false;
        for (const raw of r.body.toString('utf8').split('\n')) {
          const line = raw.replace(/#.*/, '').trim(); const [k, ...rest] = line.split(':'); const v = rest.join(':').trim();
          if (/^user-agent$/i.test(k)) applies = v === '*' || /integra/i.test(v);
          else if (applies && /^disallow$/i.test(k) && v) rules.push(v);
        }
      }
    } catch { rules = []; }
    cache.set(u.origin, rules);
  }
  return !cache.get(u.origin).some((rule) => u.pathname.startsWith(rule));
}

module.exports = { safeFetch, robotsAllow, privateAddress };
