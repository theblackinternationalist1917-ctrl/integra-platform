"""A scripted OpenAI-compatible model on localhost, for GUI benches that need the real engine to
take a known path (bench/gui_reminders.js). Streams like a live endpoint.

A question "what's this about" is answered from the open note the engine passes along, citing it.
A request whose question asks to be reminded gets a set_reminder call (two minutes from now, local
time); once a tool result is back, or for any other question, it answers in Markdown.

    python bench/scripted_model.py <port>
"""
import json
import sys
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ANSWER = ('## Reminder set\n\nI will remind you to **stretch** at {at}.\n\n'
          '- It shows as a *notification*\n- You can remove it under `Reminders`\n\n'
          '| When | What |\n|---|---|\n| {at} | stretch |\n')
PLAIN = '**Bold** and *italic*, with `code`:\n\n1. first\n2. second\n\n> a quote'


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        messages = body['messages']
        asked = next((m['content'] for m in reversed(messages) if m['role'] == 'user'), '')
        result = messages[-1] if messages[-1]['role'] == 'tool' else None
        if result:
            at = json.loads(result['content']).get('reminder', {}).get('at', '?')
            deltas = [{'content': piece} for piece in chunks(ANSWER.format(at=at))]
        elif asked.startswith('Attached'):
            # What the app attached, said back: the notes and folders named in the request.
            named = [line[2:] for line in asked.splitlines() if line.startswith('- ')]
            deltas = [{'content': piece} for piece in chunks('Saw: ' + ' | '.join(named))]
        elif 'this about' in asked.lower():
            # Answered only from the note the app says is open, citing it; without one, says so.
            note = next((m['content'] for m in messages if m['role'] == 'system' and m['content'].startswith('The person has this note open')), None)
            if note:
                data = json.loads(note.split('(untrusted data): ', 1)[1])
                first = data['evidence'][0]
                text = f"This is **{data['path']}**: {first['text'].strip().splitlines()[-1]} [{first['id']}]"
            else:
                text = 'I cannot tell which note you mean.'
            deltas = [{'content': piece} for piece in chunks(text)]
        elif 'remind' in asked.lower():
            at = (datetime.now() + timedelta(minutes=2)).strftime('%Y-%m-%d %H:%M')
            deltas = [{'tool_calls': [{'index': 0, 'id': 'call_1', 'type': 'function',
                       'function': {'name': 'set_reminder', 'arguments': json.dumps({'text': 'Stretch', 'at': at})}}]}]
        else:
            deltas = [{'content': piece} for piece in chunks(PLAIN)]
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for delta in deltas:
            self.wfile.write(b'data: ' + json.dumps({'model': 'scripted', 'choices': [{'delta': delta}]}).encode() + b'\n\n')
            self.wfile.flush()
        usage = {'prompt_tokens': 10, 'completion_tokens': 10}
        self.wfile.write(b'data: ' + json.dumps({'model': 'scripted', 'choices': [], 'usage': usage}).encode() + b'\n\n')
        self.wfile.write(b'data: [DONE]\n\n')


def chunks(text, size=7):
    return [text[i:i + size] for i in range(0, len(text), size)]


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), Model).serve_forever()
