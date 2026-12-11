"""Bounded public media downloads; bytes go to the host cache, never the model context."""
import http.client
import time
import urllib.parse

from .execution import Cancelled, _public_address, _connect_public

MAX_BYTES = 16 * 1024 * 1024
TYPES = {
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif', 'image/bmp',
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/webm',
    'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg',
}
ALIASES = {'image/jpg':'image/jpeg', 'audio/mp3':'audio/mpeg', 'audio/x-wav':'audio/wav',
           'audio/x-flac':'audio/flac', 'audio/x-m4a':'audio/mp4', 'audio/m4a':'audio/mp4'}
EXTENSIONS = {'.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif',
              '.webp':'image/webp', '.svg':'image/svg+xml', '.avif':'image/avif', '.bmp':'image/bmp',
              '.mp3':'audio/mpeg', '.m4a':'audio/mp4', '.aac':'audio/aac', '.wav':'audio/wav',
              '.ogg':'audio/ogg', '.flac':'audio/flac', '.weba':'audio/webm', '.webm':'video/webm',
              '.mp4':'video/mp4', '.mov':'video/quicktime', '.ogv':'video/ogg'}


def download(url, *, cancel=None, timeout=45, limit=MAX_BYTES):
    deadline=time.monotonic()+timeout
    def remaining():
        if cancel is not None and cancel.is_set(): raise Cancelled('Cancelled')
        left=deadline-time.monotonic()
        if left<=0: raise TimeoutError('Media download timed out')
        return left
    for _ in range(6):
        remaining()
        parsed,address=_public_address(url)
        connection=http.client.HTTPConnection(parsed.hostname,parsed.port,timeout=remaining())
        try:
            connection.sock=_connect_public(parsed,address,remaining())
            target=urllib.parse.urlunsplit(('', '', parsed.path or '/', parsed.query, ''))
            connection.request('GET',target,headers={'User-Agent':'Integra/0.2','Accept-Encoding':'identity',
                                                   'Accept':'image/*,audio/*,video/*'})
            response=connection.getresponse()
            if response.status in (301,302,303,307,308):
                location=response.getheader('Location')
                if not location: raise ValueError('Media redirect has no destination')
                url=urllib.parse.urljoin(url,location)
                continue
            if response.status!=200: raise RuntimeError(f'Media server returned HTTP {response.status}')
            mime=(response.getheader('Content-Type') or '').split(';')[0].strip().lower()
            mime=ALIASES.get(mime,mime)
            if mime in ('', 'application/octet-stream'):
                from pathlib import PurePosixPath
                mime=EXTENSIONS.get(PurePosixPath(parsed.path).suffix.lower(),mime)
            if mime not in TYPES: raise ValueError('This URL is not a supported image, audio or video file')
            size=response.getheader('Content-Length')
            if size and int(size)>limit: raise ValueError('Media exceeds the 16 MB preview limit')
            data=bytearray()
            while len(data)<=limit:
                if connection.sock: connection.sock.settimeout(remaining())
                part=response.read1(min(65536,limit+1-len(data)))
                if not part: break
                data.extend(part)
            remaining()
            if len(data)>limit: raise ValueError('Media exceeds the 16 MB preview limit')
            if not data: raise ValueError('The media file is empty')
            return bytes(data),mime,url
        finally:
            connection.close()
    raise ValueError('Too many media redirects')
