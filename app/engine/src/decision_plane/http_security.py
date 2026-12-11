"""Model API requests never redirect prompts or credentials to another endpoint."""
import functools
import os
import ssl
import urllib.request
import urllib.error

RESPONSE_LIMIT = 8 * 1024 * 1024


def read_model_body(response):
    data = response.read(RESPONSE_LIMIT + 1)
    if len(data) > RESPONSE_LIMIT: raise ValueError('Model response exceeds the safety limit')
    return data


@functools.cache
def tls_context():
    """Every engine HTTPS connection verifies through the operating system's trust store.

    A bundled CA file (certifi, or the python.org framework's cert.pem) only learns of a
    distrusted CA when we ship a new one; the OS store already carries the platform's
    blocks, as it did for the eMudhra intermediates in October 2026. A chain the OS accepts is
    then refused if it passes through a CA in tls_blocklist, which not every platform blocks."""
    import truststore
    from .tls_blocklist import peer_chain, refuse_compromised

    class Context(truststore.SSLContext):
        def __init__(self, protocol):
            super().__init__(protocol)
            verified = self._ctx.sslobject_class        # wrap_bio's object verifies in do_handshake
            class Checked(verified):
                def do_handshake(obj):
                    done = super().do_handshake()
                    refuse_compromised(peer_chain(obj))
                    return done
            self._ctx.sslobject_class = Checked

        def wrap_socket(self, sock, *args, **kwargs):
            wrapped = super().wrap_socket(sock, *args, **kwargs)
            try:
                refuse_compromised(peer_chain(wrapped))
            except BaseException:
                wrapped.close(); raise
            return wrapped

    return Context(ssl.PROTOCOL_TLS_CLIENT)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, 'Model endpoint redirect refused', headers, fp)


def open_model_request(request, timeout):
    # Standalone operators can configure proxies. A supervised GUI child uses only its
    # explicitly selected endpoints, including when system proxy settings exist.
    handlers = [NoRedirect(), urllib.request.HTTPSHandler(context=tls_context())]
    if 'INTEGRA_CREDENTIAL_BINDINGS' in os.environ:
        handlers.append(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers).open(request, timeout=timeout)


def bounded_sdk_transport(transport=None):
    """Cap SDK response bytes before the client buffers or parses them."""
    import httpx2
    inner = transport or httpx2.HTTPTransport(verify=tls_context())
    class Stream(httpx2.SyncByteStream):
        def __init__(self, stream): self.stream = stream
        def __iter__(self):
            total = 0
            for chunk in self.stream:
                total += len(chunk)
                if total > RESPONSE_LIMIT: raise ValueError('Model response exceeds the safety limit')
                yield chunk
        def close(self): self.stream.close()
    class Transport(httpx2.BaseTransport):
        def handle_request(self, request):
            response = inner.handle_request(request)
            if response.headers.get('content-encoding', 'identity').lower() != 'identity':
                response.close()
                raise ValueError('Encoded model response refused; the client requests identity encoding')
            response.stream = Stream(response.stream)
            return response
        def close(self): inner.close()
    return Transport()
