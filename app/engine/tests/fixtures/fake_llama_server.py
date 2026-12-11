"""A stand-in for llama.cpp's llama-server: /health, /tokenize, and /v1/chat/completions (whole or
streamed) answering Integra's goals requests with the engine's own synthetic replies. A request held
to a JSON schema (the small-model pipelines, small_local.py) is answered by the Apple Intelligence
stand-in's scripted replies (fake_apple.py), so both pipelines are tested against the same mistakes.
Records each start and each request (FAKE_LLAMA_LOG) so tests can see what a local model was sent."""
import argparse
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'src'))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from integra_runtime import goals                                        # noqa: E402
import fake_apple                                                        # noqa: E402

parser = argparse.ArgumentParser()
parser.add_argument('-m'); parser.add_argument('--port', type=int); parser.add_argument('--host')
args, _ = parser.parse_known_args()
LOG = os.environ.get('FAKE_LLAMA_LOG')


def spec(schema):
    """JSON Schema back into the pipelines' own description, which fake_apple.respond reads."""
    t = schema['type']
    if t == 'object':
        return {'type': 'object', 'properties': [{'name': k, 'schema': spec(v), 'optional': k not in schema.get('required', [])}
                                                 for k, v in schema['properties'].items()]}
    if t == 'array':
        return {'type': 'array', 'items': spec(schema['items']), 'min': schema.get('minItems'), 'max': schema.get('maxItems')}
    return {'type': t, **({'enum': schema['enum']} if 'enum' in schema else {}),
            **({'min': schema['minimum']} if 'minimum' in schema else {}), **({'max': schema['maximum']} if 'maximum' in schema else {})}


def send(handler, status, reply):
    data = json.dumps(reply).encode()
    handler.send_response(status); handler.send_header('Content-Type', 'application/json'); handler.send_header('Content-Length', str(len(data)))
    handler.end_headers(); handler.wfile.write(data)


def record(entry):
    if LOG:
        with open(LOG, 'a') as f: f.write(json.dumps(entry) + '\n')


record({'start': args.m, 'argv': sys.argv[1:]})


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_GET(self):
        self.send_response(200 if self.path == '/health' else 404); self.end_headers(); self.wfile.write(b'{}')

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/tokenize': return send(self, 200, {'tokens': [0] * fake_apple.tokens(body['content'])})
        record({'model': args.m, 'roles': [m['role'] for m in body['messages']], 'messages': body['messages'],
                'schema': 'response_format' in body})
        if 'response_format' in body:
            try:
                value = fake_apple.respond({'instructions': body['messages'][0]['content'], 'prompt': body['messages'][-1]['content'],
                                            'schema': spec(body['response_format']['json_schema']['schema']), 'max_tokens': body.get('max_tokens')})
            except fake_apple.Failure as f:
                return send(self, 400, {'error': {'message': 'the request exceeds the context size' if f.kind == 'context' else f'failed: {f.kind}'}})
            return send(self, 200, {'choices': [{'message': {'role': 'assistant', 'content': json.dumps(value)}, 'finish_reason': 'stop'}]})
        system = body['messages'][0]['content'] if body['messages'][0]['role'] == 'system' else ''
        text = goals.demo_reply(body['messages']) if system.startswith(goals.MARK) else f'Local answer from {Path(args.m).stem}.'
        if body.get('stream'):
            self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
            for piece in (text[:len(text) // 2], text[len(text) // 2:]):
                self.wfile.write(f'data: {json.dumps({"choices": [{"delta": {"content": piece}}]})}\n\n'.encode())
            self.wfile.write(f'data: {json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 10, "completion_tokens": 5}})}\n\n'.encode())
            self.wfile.write(b'data: [DONE]\n\n')
            return
        send(self, 200, {'model': 'local', 'choices': [{'message': {'role': 'assistant', 'content': text}, 'finish_reason': 'stop'}],
                         'usage': {'prompt_tokens': 10, 'completion_tokens': 5}})


ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()
