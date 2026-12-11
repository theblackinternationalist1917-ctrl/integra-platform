"""Explicit web discovery through the user's configured Venice endpoint.

API contract: https://docs.venice.ai/api-reference/endpoint/augment/search
No background search, new credential, or unrelated endpoint is used.
"""
import json
import os
from urllib.parse import urlsplit

from .credentials import check_endpoint
from .providers import _default_http_post, ProviderError


def available(config):
    parts=urlsplit(config.base_url)
    return parts.scheme=='https' and parts.hostname=='api.venice.ai' and parts.path.rstrip('/')=='/api/v1'


def search(config, query, *, post=None):
    if not available(config):
        raise ValueError('Web search is not supported by the configured provider')
    if not isinstance(query,str) or not 1<=len(query.strip())<=400:
        raise ValueError('Search query must contain 1 to 400 characters')
    check_endpoint(config.key_env,config.base_url)
    key=os.environ.get(config.key_env)
    if not key: raise ValueError('The configured provider key is unavailable')
    status,raw=(post or _default_http_post)(config.base_url.rstrip('/')+'/augment/search',
        {'Authorization':'Bearer '+key,'Content-Type':'application/json'},
        {'query':query.strip(),'limit':8,'search_provider':'brave'},min(config.timeout,60))
    if status!=200: raise ProviderError(status,raw.decode(errors='replace')[:400])
    data=json.loads(raw)
    if not isinstance(data.get('results'),list): raise ValueError('Search returned an invalid result list')
    rows=[]
    for item in data['results'][:8]:
        if not isinstance(item,dict): continue
        url=item.get('url')
        if not isinstance(url,str) or urlsplit(url).scheme not in ('http','https'): continue
        rows.append({'path':url,'text':str(item.get('content') or '')[:4000],
                     'title':str(item.get('title') or '')[:300], 'date':str(item.get('date') or '')[:80]})
    return rows
