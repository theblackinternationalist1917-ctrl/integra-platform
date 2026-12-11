"""CA keys the engine refuses even where the operating system still trusts them.

The OS trust store (http_security.tls_context) carries each platform's own blocks, but not every
platform blocks every compromise in time: in October 2026 macOS refused the eMudhra intermediates
while a stock Windows chain engine, which checks no revocation unless asked, still built a trusted
chain through them. A certificate is refused when its key is listed, or when it names a listed CA as
its issuer: Windows and macOS can fetch a missing intermediate themselves (AIA), so a peer that
sends only its leaf still chains through a compromised CA.

Keys are SHA-256 of the DER SubjectPublicKeyInfo, as NSS and Node list them; a CA's cross-signed
copies share its key."""
import hashlib
import ssl

import _ssl

#: The eight eMudhra intermediates whose private keys were recoverable from their certificates
#: (https://emudhra.we-have-a-problem.com, Mozilla bug of 2026-10-17). Hashes recomputed from the
#: published certificates and matching Node's blocklist (nodejs/node@d9a3f3d).
COMPROMISED = {
    'EBED6475C2C2D80FCB199F3FE8DD6E6B3CE60B77EB15D4E42C3DEC0C6F5B5105': 'CN=EM DV TLS CA - G3B,O=eMudhra BV,C=NL',
    '43BFFA19D6EF651451F6841E019931E96F6F2EAEFF28AB4B6F1CE4576DE2717B': 'CN=EM OV TLS CA - G3B,O=eMudhra BV,C=NL',
    'E0254C7FCDC265E2F0F8A428DABB75AB4AE039B4872D62F5EE57F0877D5A8A41': 'CN=EM EV TLS CA - G3B,O=eMudhra BV,C=NL',
    '49DD353DC2B919A3770645117D0E60C16115E7D1BC259EEFE734B00EA434FE5F': 'CN=EM DV TLS CA - G3C,O=eMudhra Inc,C=US',
    '63ECEFEE431D49523BC1136C4E72D0206A477086CAF606CD5CF025686C109CF8': 'CN=EM OV TLS CA - G3C,O=eMudhra Inc,C=US',
    '5C0660A2B164910D8FF589C18E14552E9E0EC237DCEFE2CB736D41A4811F81A0': 'CN=EM EV TLS CA - G3C,O=eMudhra Inc,C=US',
    'EC4FFA1AD0AC88081314B7AAFFEF6A91F97CD57291BB5BA686C5415F5EB4F6B6': 'CN=EM OV CS CA - G3B,O=eMudhra BV,C=NL',
    '92C063D67E8F14DB71D288E11266FFDAF69CBF115F7BAB14F3BC2F68D25E0E30': 'CN=EM OV CS CA - G3C,O=eMudhra Inc,C=US',
}

_ATTRIBUTES = {b'\x55\x04\x03': 'CN', b'\x55\x04\x0a': 'O', b'\x55\x04\x06': 'C'}


def _name(text):
    return frozenset((k, ' '.join(v.split()).casefold()) for k, v in (p.split('=', 1) for p in text.split(',')))


_NAMES = frozenset(_name(text) for text in COMPROMISED.values())


def _tlv(der, at):
    """(tag, start, end) of the DER element at `at`."""
    tag, length, at = der[at], der[at + 1], at + 2
    if length & 0x80:
        size = length & 0x7F
        length, at = int.from_bytes(der[at:at + size], 'big'), at + size
    if at + length > len(der): raise ValueError('truncated DER')
    return tag, at, at + length


def _children(der, start, end):
    while start < end:
        tag, inner, stop = _tlv(der, start)
        yield tag, start, inner, stop
        start = stop


def _issuer_and_key(der):
    """A certificate's issuer, as `_name` reads one, and its SubjectPublicKeyInfo bytes."""
    _, inner, stop = _tlv(der, 0)
    _, tbs, tbs_end = _tlv(der, inner)
    fields = [f for f in _children(der, tbs, tbs_end) if f[0] != 0xA0]   # [0] version is optional
    issuer, key = fields[2], fields[5]   # serial, signature, issuer, validity, subject, key
    attributes = []
    for _, _, rdn, rdn_end in _children(der, issuer[2], issuer[3]):
        for _, _, pair, pair_end in _children(der, rdn, rdn_end):
            (_, _, oid, oid_end), (kind, _, value, value_end) = _children(der, pair, pair_end)
            raw = der[value:value_end]
            text = raw.decode('utf-16-be' if kind == 0x1E else 'utf-8', 'replace')
            attributes.append((_ATTRIBUTES.get(der[oid:oid_end], der[oid:oid_end].hex()),
                               ' '.join(text.split()).casefold()))
    return frozenset(attributes), der[key[1]:key[3]]


def refuse_compromised(chain):
    """Raise unless no certificate in `chain` (DER bytes) has, or names as issuer, a listed CA."""
    for der in chain:
        try:
            issuer, key = _issuer_and_key(der)
        except (ValueError, IndexError) as exc:
            raise ssl.SSLCertVerificationError(1, 'Unreadable certificate in the peer chain') from exc
        if hashlib.sha256(key).hexdigest().upper() in COMPROMISED or issuer in _NAMES:
            raise ssl.SSLCertVerificationError(
                1, 'Certificate chain passes through a compromised CA (eMudhra, October 2026)')


def peer_chain(sock_or_object):
    """The DER certificates the peer sent, from an SSLSocket or SSLObject after its handshake."""
    inner = sock_or_object
    while not hasattr(inner, 'get_unverified_chain'):
        inner = inner._sslobj
    return [c if isinstance(c, bytes) else c.public_bytes(_ssl.ENCODING_DER)
            for c in inner.get_unverified_chain() or ()]
