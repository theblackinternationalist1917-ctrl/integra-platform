"""Web pages read by Expand's System One models, when its key is saved.

Iris looks at the rendered page and writes its content as Markdown — a pricing table stays a table,
a ✓ stays a ✓ — and X-Ray returns the data the page loads but never shows (State JSON). Every fetch
is kept by Expand as a snapshot that each line links back to, so a cited page can be checked after
the site has changed. https://expand.ai/docs/fetch

Without the key, or when Expand itself fails, `fetch_url` falls back to the built-in reader
(execution.fetch_url): a dead page is reported as dead, never read twice.
"""
from __future__ import annotations

import http.client
import json
import os
import re
import time
import urllib.parse

from decision_plane.http_security import tls_context

from .execution import Cancelled, check_url

KEY = 'EXPAND_API_KEY'
URL = 'https://api.expand.ai'
#: Expand's own budget for a page is 150 s; a turn should not wait that long on one page.
TIMEOUT = 90
#: Characters of State JSON added after the Markdown: enough for prices and figures, not a dump.
STATE_CHARS = 6000
MAX_BODY = 8 * 2 ** 20


class OriginError(RuntimeError):
    """The page itself could not be read (dead link, refused, timed out at the site): not Expand's fault."""


def ready(config) -> bool:
    return getattr(config, 'web_reader', 'auto') == 'auto' and bool(os.environ.get(KEY))


def _links(markdown, base):
    found = (urllib.parse.urljoin(base, m) for m in re.findall(r'\]\((\S+?)(?:\s+"[^"]*")?\)', markdown))
    return list(dict.fromkeys(u for u in found if urllib.parse.urlsplit(u).scheme in ('http', 'https')))[:30]


def _state(entries):
    """The State JSON entries with a body, compact, until STATE_CHARS."""
    out, size = [], 0
    for entry in entries or []:
        if not isinstance(entry, dict) or 'body' not in entry:
            continue
        block = json.dumps(entry['body'], ensure_ascii=False, separators=(',', ':'))
        if size + len(block) > STATE_CHARS:
            block = block[:max(0, STATE_CHARS - size)] + '…'
        out.append(block); size += len(block)
        if size >= STATE_CHARS:
            break
    return out


def _post(path, body, key, timeout, cancel):
    from .credentials import check_endpoint
    check_endpoint(KEY, URL)
    if cancel is not None and cancel.is_set():
        raise Cancelled('Cancelled')
    # No proxy from the environment and no redirects: the key goes to api.expand.ai only.
    connection = http.client.HTTPSConnection(urllib.parse.urlsplit(URL).hostname, timeout=timeout,
                                                context=tls_context())
    try:
        connection.request('POST', path, body=json.dumps(body),
                           headers={'x-expand-api-key': key, 'Content-Type': 'application/json',
                                    'Accept': 'application/json', 'User-Agent': 'Integra/0.2'})
        response = connection.getresponse()
        raw = response.read(MAX_BODY + 1)
        if len(raw) > MAX_BODY:
            raise RuntimeError('Expand sent more than 8 MB')
        try: data = json.loads(raw or b'{}')
        except ValueError: data = {}
        return response.status, data
    finally:
        connection.close()


def _snippets(found, looking_for):
    """Highlights as text. State JSON snippets only when they clearly match: low ones were seen to be
    Expand's own request data (the visitor's region), not the page's."""
    parts = [s.get('text') or json.dumps(s.get('json'), ensure_ascii=False) for s in found or []
             if s.get('source') != 'statejson' or (s.get('score') or 0) >= .9]
    parts = [p for p in parts if p]
    if not parts:
        return f'Nothing on the page answers "{looking_for}". Fetch it without looking_for to read it whole.'
    return f'Passages answering "{looking_for}":\n\n' + '\n\n'.join(parts)


def _origin(data):
    origin = data.get('originError') or (data if data.get('_tag') == 'FetchOriginError' else None)
    if not origin:
        return None
    code = origin.get('originStatusCode')
    return origin, f"The page could not be read ({origin.get('kind') or 'error'}{f', HTTP {code}' if code else ''})"


def fetch(url, limit=24000, *, looking_for=None, snapshot_id=None, cancel=None, timeout=TIMEOUT):
    """The page as `execution.fetch_url` returns it, read by Iris and X-Ray, plus `snapshot` (the page
    as Expand captured it, to cite) and `snapshot_id`. With `looking_for`, only the passages that
    answer it (Highlights) — from `snapshot_id` when the page was read already, so it is not fetched
    again."""
    check_url(url)                           # local and private addresses are never sent out either
    key = os.environ.get(KEY)
    if not key:
        raise RuntimeError('No Expand key')
    started = time.monotonic()
    question = str(looking_for)[:500] if looking_for else None
    if question and snapshot_id:
        status, data = _post(f'/v1/snapshots/{urllib.parse.quote(snapshot_id, safe="")}/highlights',
                             {'highlights': {'query': question, 'maxResults': 8}}, key, timeout, cancel)
        if status == 200 and isinstance(data.get('highlights'), dict):
            return {'path': url, 'text': _snippets(data['highlights'].get('snippets'), question)[:limit],
                    'status': 200, 'links': [], 'truncated': False, 'reader': 'Expand', 'snapshot_id': snapshot_id,
                    'whole': False, 'seconds': round(time.monotonic() - started, 1)}
    body = {'url': url, **({'highlights': {'query': question, 'maxResults': 8}} if question else {})}
    for attempt in (1, 2):                   # once more when Expand says trying again could help
        status, data = _post('/v1/fetch/json', body, key, timeout, cancel)
        if cancel is not None and cancel.is_set():
            raise Cancelled('Cancelled')
        origin = _origin(data)
        if not (data.get('retryable') or (origin and origin[0].get('retryable'))) or attempt == 2:
            break
        time.sleep(1)
    if status in (404, 410) and data.get('_tag') == 'FetchOriginHttpError':
        raise OriginError(f'The page is gone (HTTP {status})')
    if status != 200:
        detail = data.get('message') or data.get('_tag') or ''
        raise RuntimeError(f'Expand answered HTTP {status}' + (f': {detail}' if detail else ''))
    found = (data.get('data') or {}).get('highlights')
    if origin and not data.get('markdown') and not found:
        # Still failing after a retry Expand advised is Expand's trouble reaching it: the built-in
        # reader may get through. A refusal it would not retry is the page's own answer.
        raise (RuntimeError if origin[0].get('retryable') else OriginError)(origin[1])
    meta = data.get('meta') or {}
    base = meta.get('finalUrl') or meta.get('url') or url
    if question and found is not None:
        text = _snippets(found.get('snippets'), question)
    else:
        text = data.get('markdown') or ''
        state = _state(data.get('json'))
        if state:
            text += '\n\n## Data behind the page\n\n' + '\n\n'.join(f'```json\n{s}\n```' for s in state)
    title = meta.get('title')
    if title and not re.match(r'#\s', text.lstrip()):     # a page with no title of its own
        text = f'# {title}\n\n{text}'
    return {'path': url, 'text': text[:limit], 'status': (origin or ({},))[0].get('originStatusCode') or 200,
            'links': _links(data.get('markdown') or '', base), 'truncated': len(text) > limit,
            'reader': 'Expand', 'snapshot': meta.get('playground'), 'snapshot_id': meta.get('snapshotId'),
            'whole': not question, 'seconds': round(time.monotonic() - started, 1)}
