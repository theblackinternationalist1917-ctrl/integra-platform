"""Public internet tools for research, with durable fetched-source receipts."""
import json
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import urlencode
from types import SimpleNamespace
from .execution import fetch_url
from . import workorders_state as state
from .metering import meter

TOOLS = [{'type': 'function', 'function': {'name': name, 'description': description,
    'parameters': {'type': 'object', 'properties': {arg: {'type': 'string'}}, 'required': [arg],
                   'additionalProperties': False}}} for name, arg, description in [
    ('search_web', 'query', 'Search the public internet. Results are leads; fetch pages before citing them.'),
    ('fetch_url', 'url', 'Read a public web page and obtain its exact source revision and quotable content.')]]


def tool(runner, name, args):
    runner.check()
    def reserve(record):
        used = record['usage'].get('web_requests', 0)
        if used >= 48: raise ValueError('Workflow internet request limit reached (48)')
        record['usage']['web_requests'] = used + 1
        return record
    if name not in ('search_web', 'fetch_url'): raise ValueError('Unknown research tool')
    runner.journal.change(reserve)
    if name == 'search_web':
        query = args.get('query')
        if not isinstance(query, str) or not 1 <= len(query.strip()) <= 500: raise ValueError('Give a search query of 1–500 characters')
        page = fetch_url('https://www.bing.com/search?' + urlencode({'format': 'rss', 'q': query}),
                         limit=65536, cancel=runner.cancel)
        root = ET.fromstring(page['text'])
        return {'results': [{'title': item.findtext('title'), 'url': item.findtext('link'),
                             'snippet': item.findtext('description')} for item in root.findall('./channel/item')[:8]]}
    url = args.get('url')
    if not isinstance(url, str) or len(url) > 4096: raise ValueError('Give a public page URL')
    page = fetch_url(url, limit=state.MAX_SOURCE, cancel=runner.cancel)
    runner.check()
    source = {'kind': 'web', 'revision': state.digest(page['text']), 'content': page['text'],
              'retrieved_at': datetime.now(timezone.utc).isoformat(), 'truncated': page['truncated']}
    def save(record):
        previous = record.setdefault('web_sources', {}).get(page['path'])
        versions = record.setdefault('web_source_versions', {}).setdefault(page['path'], {})
        if previous: versions.setdefault(previous['revision'], previous)
        versions.setdefault(source['revision'], source)
        record['web_sources'][page['path']] = source
        return record
    runner.journal.change(save)
    return {'path': page['path'], **source, 'links': page['links']}


def complete(runner, backend, messages, token, raw=None):
    """Each tool round is separately reserved and metered, including late receipts."""
    raw = backend.complete if raw is None else raw
    while getattr(raw, 'metered', False): raw = raw.__wrapped__
    for turn in range(9):
        runner.check()
        if turn:
            token = uuid.uuid4().hex
            def reserve(record):
                runner.budget(record)
                record['usage']['requests'] += 1
                record['usage']['in_flight'].append(token)
                return record
            runner.journal.change(reserve)
        runner.reserve_parent(token)
        current_token = token
        provider = meter(SimpleNamespace(complete=raw, model=getattr(backend, 'model', None)),
                         runner.session.config, lambda kind, _token=current_token, **row: runner.record_usage(_token, kind, **row))
        from .workorders import LIVE, LIVE_LOCK
        with LIVE_LOCK: LIVE.add(current_token)
        try: response = provider.complete(messages, tools=TOOLS)
        finally:
            if turn:
                with LIVE_LOCK: LIVE.discard(current_token)
        if not response.tool_calls: return response
        if turn == 8: raise ValueError('Research internet tool round limit reached')
        messages.append(response.assistant_message())
        for call in response.tool_calls:
            runner.check()
            try: result = tool(runner, call.name, call.arguments)
            except Exception as exc:
                runner.check()
                result = {'error': str(exc)[:1000]}
            messages.append({'role': 'tool', 'tool_call_id': call.id, 'content': json.dumps(result)})
    raise ValueError('Research did not return a draft')
