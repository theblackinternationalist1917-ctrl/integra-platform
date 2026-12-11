"""Execution with explicit OS sandboxing, bounded I/O, and process-group cancellation."""
from __future__ import annotations
import os
import re
from pathlib import Path
import selectors
import signal
import socket
import subprocess
import time
import http.client
import urllib.parse
import ipaddress
import sys
import threading
from html.parser import HTMLParser

from decision_plane.http_security import tls_context

from .sandbox import sandbox_launch
from contextlib import nullcontext


class Cancelled(RuntimeError):
    pass


def shell(command, *, scratch, full_access, cancel, timeout=30, limit=24000, vault=None):
    if cancel.is_set():
        raise Cancelled('Cancelled')
    if timeout <= 0 or limit <= 0:
        raise ValueError('Timeout and output limit must be positive')
    if sys.platform == 'win32':
        return _shell_windows(command, scratch=scratch, full_access=full_access, cancel=cancel,
                              timeout=timeout, limit=limit, vault=vault)
    # An allowlist removes arbitrary provider credentials, not just known key names.
    env = {k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','LC_ALL','TERM','TMPDIR','USER')}
    if vault:
        env['INTEGRA_VAULT'] = str(Path(vault).resolve())   # commands start in scratch; this is where the notes are
    if not full_access:
        # The sandbox can write only to scratch, so temporary files must live there too.
        temp = Path(scratch).resolve() / '.tmp'
        temp.mkdir(exist_ok=True)
        env['TMPDIR'] = str(temp) + '/'
    if cancel.is_set():
        raise Cancelled('Cancelled')
    launcher = nullcontext((['/bin/sh', '-c', command], ())) if full_access else sandbox_launch(scratch, command, vault=vault)
    with launcher as (argv, descriptors):
        proc = subprocess.Popen(argv,cwd=scratch,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                                start_new_session=True, pass_fds=descriptors)
    started = time.monotonic()
    data = bytearray()
    selector = selectors.DefaultSelector()
    selector.register(proc.stdout,selectors.EVENT_READ)
    timed_out = False
    truncated = False
    try:
        while True:
            if cancel.is_set():
                raise Cancelled('Cancelled')
            if time.monotonic()-started > timeout:
                timed_out = True
                break
            for key,_ in selector.select(.05):
                part = os.read(key.fd,8192)
                if not part:
                    selector.unregister(key.fileobj)
                else:
                    truncated |= len(data) + len(part) > limit
                    data.extend(part[:max(0,limit-len(data))])
            if proc.poll() is not None and not selector.get_map():
                break
    finally:
        # Also terminate surviving descendants when the shell exits before them.
        try: os.killpg(proc.pid,signal.SIGKILL)
        except ProcessLookupError: pass
        proc.wait()
        selector.close()
        proc.stdout.close()
    return {'text':data.decode(errors='replace'), 'exit_code':proc.returncode,
            'error':'Command timed out' if timed_out else ('Command failed' if proc.returncode else ''), 'truncated':truncated}


#: What a Windows command may inherit: enough for PowerShell and ordinary programs to start.
WINDOWS_ENV = ('PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'USERNAME', 'USERPROFILE',
               'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'LANG', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
               'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'PROGRAMDATA',
               'PSMODULEPATH', 'OS')


def _shell_windows(command, *, scratch, full_access, cancel, timeout, limit, vault):
    """shell() on Windows: PowerShell, in a Job Object (and, in sandbox mode, an AppContainer)."""
    from . import sandbox_windows, winproc
    env = {k: v for k, v in os.environ.items() if k.upper() in WINDOWS_ENV}
    if vault:
        env['INTEGRA_VAULT'] = str(Path(vault).resolve())
    argv = sandbox_windows.argv(command, scratch)
    if full_access:
        proc, job = winproc.popen_in_job(argv, console=True, cwd=scratch, env=env, stdin=subprocess.DEVNULL,
                                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    else:
        # The container can write only to scratch, so temporary and per-user files live there too.
        temp = Path(scratch).resolve() / '.tmp'
        temp.mkdir(exist_ok=True)
        for name in ('TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA'): env[name] = str(temp)
        sandbox_windows.prepare(scratch, vault)
        if cancel.is_set():
            raise Cancelled('Cancelled')
        proc, job = winproc.spawn_contained(argv, cwd=scratch, env=env)
    chunks, done = [], threading.Event()
    def pump():
        try:
            read = getattr(proc.stdout, 'read1', proc.stdout.read)
            while part := read(8192): chunks.append(part)
        except (OSError, ValueError): pass
        finally: done.set()
    threading.Thread(target=pump, daemon=True).start()
    started = time.monotonic()
    timed_out = False
    try:
        while True:
            if cancel.is_set():
                raise Cancelled('Cancelled')
            if time.monotonic() - started > timeout:
                timed_out = True
                break
            if done.wait(.05) and proc.poll() is not None:
                break
    finally:
        job.kill()                    # descendants too, as killpg does
        try: proc.wait(timeout=10)
        except subprocess.TimeoutExpired: pass
        done.wait(2)
        job.close()
        try: proc.stdout.close()
        except OSError: pass
        Path(argv[-1]).unlink(missing_ok=True)       # the command's script file
    data = b''.join(chunks)
    truncated = len(data) > limit
    code = proc.returncode
    return {'text': data[:limit].decode(errors='replace').replace('\r\n', '\n'), 'exit_code': code,
            'error': 'Command timed out' if timed_out else ('Command failed' if code else ''), 'truncated': truncated}


class PageText(HTMLParser):
    """A page as Markdown: headings, paragraphs, lists, quotations, emphasis and tables survive, so
    a text transcribed from it keeps its structure. Scripts, styles, navigation, footers, forms and
    other page furniture are dropped; links are collected separately."""
    SKIP = {'script', 'style', 'noscript', 'nav', 'footer', 'aside', 'form', 'button', 'svg', 'iframe', 'select', 'template'}
    BLOCK = {'p', 'div', 'section', 'article', 'main', 'header', 'figure', 'figcaption', 'table', 'dl', 'dd', 'dt', 'address'}
    NOTE_ID = re.compile(r'^(?:fn|n|note|ftn|footnote|endnote)[-_:]?(\d+)$', re.I)
    INLINE = {'em': '*', 'i': '*', 'cite': '*', 'strong': '**', 'b': '**', 'code': '`'}

    def __init__(self):
        super().__init__(); self.out=[]; self.links=[]; self.media=[]; self.hidden=0; self.lists=[]; self.quote=0; self.pre=0
        self.sup=None; self.header_row=False
        self.parts=self.out                                        # older callers read .parts
    def _break(self, lines=2):
        text=''.join(self.out); tail=len(text)-len(text.rstrip('\n'))
        if text.strip() and tail<lines: self.out.append('\n'*(lines-tail))
    def _prefix(self):
        if self.quote: self.out.append('> '*self.quote)
    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP: self.hidden+=1; return
        if self.hidden: return
        values=dict(attrs)
        if tag in ('img','audio','video','source') and values.get('src'):
            self.media.append({'url':values['src'],'kind':{'img':'image'}.get(tag,tag),
                               'caption':str(values.get('alt') or values.get('title') or '')[:200]})
        if tag=='meta' and values.get('property') in ('og:image','og:video','og:audio') and values.get('content'):
            self.media.append({'url':values['content'],'kind':values['property'][3:],'caption':''})
        if tag=='a':
            self.links.extend(v for k,v in attrs if k=='href' and v)
            if self.sup is not None and any(k=='href' and (v or '').startswith('#') for k,v in attrs): self.sup['note']=True
        if tag=='sup': self.sup={'start':len(self.out),'note':False}; return
        if tag in self.BLOCK: self._break()
        elif tag in ('h1','h2','h3','h4','h5','h6'): self._break(); self.out.append('#'*int(tag[1])+' ')
        elif tag=='blockquote': self._break(); self.quote+=1
        elif tag in ('ul','ol'): self._break(1 if self.lists else 2); self.lists.append([tag,0])
        elif tag=='li':
            self._break(1)
            depth=max(len(self.lists)-1,0)
            note=next((self.NOTE_ID.match(v or '') for k,v in attrs if k=='id'),None)
            if note: mark=f'[^{note.group(1)}]: '; depth=0           # a footnote's text, as the template writes it
            elif self.lists and self.lists[-1][0]=='ol': self.lists[-1][1]+=1; mark=f'{self.lists[-1][1]}. '
            else: mark='- '
            self.out.append('  '*depth+mark)
        elif tag=='br': self.out.append('\n'); self._prefix()
        elif tag=='hr': self._break(); self.out.append('---'); self._break()
        elif tag=='pre': self._break(); self.out.append('```\n'); self.pre+=1
        elif tag=='tr': self._break(1); self.out.append('| ')
        elif tag=='th': self.header_row=True
        elif tag in self.INLINE: self.out.append(self.INLINE[tag])
        if tag=='p' and self.quote: self._prefix()
    def handle_endtag(self, tag):
        if tag in self.SKIP: self.hidden=max(0,self.hidden-1); return
        if self.hidden: return
        if tag=='sup' and self.sup is not None:
            # a numbered link to a note on the same page is a footnote reference: [^n]
            inner=''.join(self.out[self.sup['start']:]).strip()
            if self.sup['note'] and re.fullmatch(r'\[?\d+\]?',inner):
                del self.out[self.sup['start']:]; self.out.append(f'[^{inner.strip("[]")}]')
            self.sup=None; return
        if tag=='tr' and self.header_row:
            cells=''.join(self.out).rsplit('\n',1)[-1].count(' | ')
            self.out.append('\n|'+' --- |'*max(cells,1)); self.header_row=False
        if tag in self.BLOCK or tag in ('h1','h2','h3','h4','h5','h6','li'): self._break(1 if tag=='li' else 2)
        elif tag=='blockquote': self.quote=max(0,self.quote-1); self._break()
        elif tag in ('ul','ol'):
            if self.lists: self.lists.pop()
            self._break()
        elif tag=='pre': self.out.append('\n```'); self.pre=max(0,self.pre-1); self._break()
        elif tag in ('td','th'): self.out.append(' | ')
        elif tag in self.INLINE: self.out.append(self.INLINE[tag])
    def handle_data(self, data):
        if self.hidden: return
        if not self.pre: data=re.sub(r'\s+',' ',data)
        if not data.strip() and (not self.out or self.out[-1].endswith(('\n',' '))): return
        text=''.join(self.out[-1:])
        if text.endswith('\n'): data=data.lstrip(); self._prefix() if self.quote else None
        self.out.append(data)
    def markdown(self):
        text=''.join(self.out)
        text=re.sub(r'\*\*(\s*)\*\*',r'\1',text)               # emphasis around nothing
        text=re.sub(r'(?<![*\w])\*(\s*)\*(?![*\w])',r'\1',text)
        text=re.sub(r'[ \t]+\n','\n',text)
        return re.sub(r'\n{3,}','\n\n',text).strip()


def _public_address(url):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('Only public HTTP(S) URLs without credentials are supported')
    if any(ord(c) < 32 for c in url):
        raise ValueError('Control characters are not allowed in URLs')
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    addresses = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)
    if not addresses:
        raise ValueError('URL hostname has no addresses')
    for row in addresses:
        address = ipaddress.ip_address(row[4][0])
        if not address.is_global or (address.version == 6 and address.ipv4_mapped and not address.ipv4_mapped.is_global):
            raise ValueError('Private and local network URLs are not allowed')
    return parsed, addresses[0]


def check_url(url):
    _public_address(url)
    return url


def _connect_public(parsed, address, timeout):
    # Connect to the validated numeric address directly: no second DNS lookup and
    # no environment proxy. TLS still verifies the original hostname with SNI.
    family, socktype, proto, _, sockaddr = address
    sock = socket.socket(family, socktype, proto)
    try:
        sock.settimeout(timeout)
        sock.connect(sockaddr)
        if parsed.scheme == 'https':
            sock = tls_context().wrap_socket(sock, server_hostname=parsed.hostname)
        return sock
    except BaseException:
        sock.close()
        raise


def fetch_url(url, limit=24000, *, cancel=None, timeout=15):
    if limit <= 0 or timeout <= 0:
        raise ValueError('Timeout and output limit must be positive')
    deadline = time.monotonic() + timeout
    def remaining():
        if cancel is not None and cancel.is_set():
            raise Cancelled('Cancelled')
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError('Page fetch timed out')
        return seconds
    for redirect in range(6):
        remaining()
        parsed, address = _public_address(url)
        connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=remaining())
        try:
            connection.sock = _connect_public(parsed, address, remaining())
            target = urllib.parse.urlunsplit(('', '', parsed.path or '/', parsed.query, ''))
            connection.request('GET', target, headers={'User-Agent': 'Integra/0.2', 'Accept-Encoding': 'identity'})
            response = connection.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader('Location')
                if not location:
                    raise ValueError('Redirect has no destination')
                url = urllib.parse.urljoin(url, location)
                continue
            if response.status >= 400:
                raise RuntimeError(f'HTTP {response.status}')
            raw = bytearray()
            cap = limit * 4
            while len(raw) <= cap:
                connection.sock.settimeout(remaining()) if connection.sock else None
                chunk = response.read1(min(8192, cap + 1 - len(raw)))
                if not chunk:
                    break
                raw.extend(chunk)
            remaining()
            text = raw.decode('utf-8', errors='replace')
            parser = PageText(); parser.feed(text)
            body = parser.markdown() if 'html' in (response.getheader('Content-Type') or '').lower() else text
            links = [urllib.parse.urljoin(url, value) for value in parser.links if value]
            links = [value for value in links if urllib.parse.urlsplit(value).scheme in ('http', 'https')]
            return {'path': url, 'text': body[:limit], 'status': response.status,
                    'links': list(dict.fromkeys(links))[:30],
                    'media':[{**item,'url':urllib.parse.urljoin(url,item['url'])} for item in parser.media[:12]
                             if urllib.parse.urlsplit(urllib.parse.urljoin(url,item['url'])).scheme in ('http','https')],
                    'truncated': len(body) > limit or len(raw) > cap}
        finally:
            connection.close()
    raise ValueError('Too many redirects')
