"""One `courses.*` request answered from saved model replies, for bench/relay/course_relay.js.

The prompts are the engine's own (integra_runtime.courses); only the model is replaced. A reply that
has not been given yet is written out as `pending/<key>.json` — the exact messages — for a model
outside this process to answer into `replies/<key>.txt`, and the request fails as pending.

    echo '{"op": "courses.outline", "msg": {...}}' | python relay_engine.py <dir>
"""
import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'src'))
from integra_runtime import courses  # noqa: E402
from integra_runtime.providers import Response  # noqa: E402


class Pending(Exception):
    pass


class RelayProvider:
    max_tokens = 0

    def __init__(self, root):
        self.root = root

    def complete(self, messages, tools=None, on_text=None, on_thinking=None):
        key = hashlib.sha256(json.dumps(messages, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
        reply = os.path.join(self.root, 'replies', key + '.txt')
        if os.path.exists(reply):
            with open(reply, encoding='utf-8') as f: return Response(text=f.read())
        os.makedirs(os.path.join(self.root, 'pending'), exist_ok=True)
        with open(os.path.join(self.root, 'pending', key + '.json'), 'w', encoding='utf-8') as f:
            json.dump({'key': key, 'messages': messages}, f, ensure_ascii=False, indent=1)
        raise Pending(key)


def main():
    root = sys.argv[1]
    req = json.load(sys.stdin)
    try:
        print(json.dumps({'ok': True, 'result': courses.run(req['op'], req['msg'], RelayProvider(root), lambda _t: None)}))
    except Pending as p:
        print(json.dumps({'ok': False, 'pending': str(p)}))
    except Exception as exc:  # the engine's own errors, as the GUI would see them
        print(json.dumps({'ok': False, 'error': str(exc)}))


main()
