"""Stable, bounded evidence and content-addressed proposals."""
from dataclasses import dataclass, asdict
from hashlib import sha256
import json
import re
from decision_plane.edit_evidence import content_hash


@dataclass(frozen=True)
class Evidence:
    id: str
    path: str
    text: str
    revision: str
    start_line: int = 1
    end_line: int = 1
    author: str = 'unknown'

    @classmethod
    def from_record(cls, row):
        text = str(row.get('text', row.get('content', '')))
        path = str(row.get('path', row.get('url', '')))
        revision = str(row.get('revision') or content_hash(text))
        start = int(row.get('start_line', 1))
        end = int(row.get('end_line', start + text.count('\n')))
        ident = sha256(json.dumps([path, revision, start, end, text]).encode()).hexdigest()[:16]
        return cls('e'+ident, path, text, revision, start, end, row.get('author', 'unknown'))

    def wire(self):
        return asdict(self)


def citations(text, evidence):
    ids = re.findall(r'\[(e[a-f0-9]{16})\]', text)
    unknown = sorted(set(ids) - set(evidence))
    return ids, unknown


def proposal_id(proposal):
    return sha256(json.dumps(proposal, sort_keys=True).encode()).hexdigest()[:24]
