'use strict';
/*
 * CA keys refused even where the operating system still trusts them — the same list as the engine's
 * decision_plane/tls_blocklist.py (test/tlsBlocklist.test.js keeps the two equal). A connection is refused when any
 * certificate in the peer's chain has a listed key (SHA-256 of its SubjectPublicKeyInfo) or names a listed CA as
 * its issuer, since the OS may fetch a missing intermediate itself.
 */
const crypto = require('node:crypto');

const COMPROMISED = {
  EBED6475C2C2D80FCB199F3FE8DD6E6B3CE60B77EB15D4E42C3DEC0C6F5B5105: 'CN=EM DV TLS CA - G3B,O=eMudhra BV,C=NL',
  '43BFFA19D6EF651451F6841E019931E96F6F2EAEFF28AB4B6F1CE4576DE2717B': 'CN=EM OV TLS CA - G3B,O=eMudhra BV,C=NL',
  E0254C7FCDC265E2F0F8A428DABB75AB4AE039B4872D62F5EE57F0877D5A8A41: 'CN=EM EV TLS CA - G3B,O=eMudhra BV,C=NL',
  '49DD353DC2B919A3770645117D0E60C16115E7D1BC259EEFE734B00EA434FE5F': 'CN=EM DV TLS CA - G3C,O=eMudhra Inc,C=US',
  '63ECEFEE431D49523BC1136C4E72D0206A477086CAF606CD5CF025686C109CF8': 'CN=EM OV TLS CA - G3C,O=eMudhra Inc,C=US',
  '5C0660A2B164910D8FF589C18E14552E9E0EC237DCEFE2CB736D41A4811F81A0': 'CN=EM EV TLS CA - G3C,O=eMudhra Inc,C=US',
  EC4FFA1AD0AC88081314B7AAFFEF6A91F97CD57291BB5BA686C5415F5EB4F6B6: 'CN=EM OV CS CA - G3B,O=eMudhra BV,C=NL',
  '92C063D67E8F14DB71D288E11266FFDAF69CBF115F7BAB14F3BC2F68D25E0E30': 'CN=EM OV CS CA - G3C,O=eMudhra Inc,C=US',
};
const norm = (s) => String(s || '').split(/\s+/).join(' ').toLowerCase();
const nameKey = (cn, o, c) => `${norm(cn)}|${norm(o)}|${norm(c)}`;
const NAMES = new Set(Object.values(COMPROMISED).map((t) => { const p = Object.fromEntries(t.split(',').map((x) => x.split('='))); return nameKey(p.CN, p.O, p.C); }));

/** Why a peer chain (tls getPeerCertificate(true)) is refused, or '' when it is not. */
function refusal(cert) {
  const seen = new Set();
  for (let c = cert; c && !seen.has(c); c = c.issuerCertificate) {
    seen.add(c);
    if (c.pubkey && COMPROMISED[crypto.createHash('sha256').update(c.pubkey).digest('hex').toUpperCase()]) return 'a compromised certificate authority';
    if (c.issuer && NAMES.has(nameKey(c.issuer.CN, c.issuer.O, c.issuer.C))) return 'a certificate issued by a compromised authority';
  }
  return '';
}

module.exports = { COMPROMISED, refusal };
