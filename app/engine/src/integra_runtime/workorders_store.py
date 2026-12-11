"""Reference private host: atomic workflow records, optimistic revisions, no vault output files."""
import copy
import json
import os
from pathlib import Path
import tempfile
import threading

from .workorders_state import identifier


class Store:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.lock = threading.Lock()

    def handle(self, name, args):
        key = identifier(args.get('workflow_id'))
        with self.lock:
            file = self.directory / (key + '.json')
            state = json.loads(file.read_text()) if file.exists() else None
            if name == 'workflow.read': return {'state': state}
            if name != 'workflow.write': raise ValueError('Unknown workflow host call')
            revision = state['revision'] if state else 0
            if type(args.get('expected_revision')) is not int or args['expected_revision'] != revision:
                raise ValueError('Workflow changed; reload it')
            changed = copy.deepcopy(args.get('state'))
            if not isinstance(changed, dict) or changed.get('schema') != 1 or changed.get('id') != key:
                raise ValueError('Invalid workflow record')
            changed['revision'] = revision + 1
            raw = json.dumps(changed)
            if len(raw.encode()) > 2_000_000: raise ValueError('Workflow record is too large')
            self.directory.mkdir(parents=True, exist_ok=True)
            fd, temp = tempfile.mkstemp(dir=self.directory)
            try:
                with os.fdopen(fd, 'w') as stream:
                    stream.write(raw); stream.flush(); os.fsync(stream.fileno())
                os.replace(temp, file)
            finally:
                if os.path.exists(temp): os.unlink(temp)
            return {'revision': changed['revision']}
