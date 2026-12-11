"""A sealed vault's plain working copy for shell commands (plan 06 §5.4).

A sealed vault is ciphertext on disk, so a shell command cannot read it. `workcopy` asks the host to
decrypt the named notes and files into `<scratch>/vault/`; commands then use them like any folder.
The copy is wiped at the end of the turn. With `write`, a note the commands changed (or added) comes
back as an ordinary proposal for review, never written straight into the vault."""
from __future__ import annotations
import hashlib
import shutil
from pathlib import Path

FOLDER = 'vault'
NOTE = ('.md', '.markdown')
MAX_PATHS = 200
SHELL_NOTE = ('The vault is encrypted, so it is not a folder the shell can read. Call workcopy with the notes or '
              'folders you need; they are decrypted into ./vault/ in the workspace, and the copy is wiped when the task ends.')
TOOL_DESCRIPTION = ('Decrypt notes or whole folders of the encrypted vault into ./vault/ in the shell workspace so shell commands can '
                    'read them (paths relative to the vault; "" is everything, capped). The copy is wiped when the task ends. With '
                    'write true, notes a command changes or adds come back as ordinary proposals for review; other changed files are not brought back.')


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Workcopy:
    def __init__(self, session):
        self.session = session
        self.root = Path(session.scratch.name) / FOLDER
        self.hashes = {}          # path -> sha256 of the bytes the host gave us
        self.writable = set()

    def fetch(self, paths, write):
        result = self.session.host_call('vault.workcopy', {'paths': [str(p) for p in paths][:MAX_PATHS], 'dest': str(self.root)})
        for row in result.get('copied') or []:
            rel = row['path']
            target = self.root / rel
            if target.is_file() and not target.is_symlink():
                self.hashes[rel] = digest(target)
                if write: self.writable.add(rel)
        return {**result, 'directory': './' + FOLDER, 'write': bool(write)}

    def changed(self):
        """(path, text) for each note under the copy that differs from what was given, or is new; and other changed files."""
        notes, others = [], []
        if not self.root.is_dir(): return notes, others
        for file in sorted(self.root.rglob('*')):
            if file.is_symlink() or not file.is_file(): continue
            rel = file.relative_to(self.root).as_posix()
            if rel in self.hashes:
                if rel not in self.writable or digest(file) == self.hashes[rel]: continue
            elif self.writable is not None and not self.writable: continue
            (notes if rel.lower().endswith(NOTE) else others).append(rel)
        return notes, others

    def settle(self, message):
        """Propose each changed note for review; returns a line for the shell result, or ''."""
        if not self.writable: return ''
        notes, others = self.changed()
        proposed, failed = [], []
        for rel in notes:
            file = self.root / rel
            try:
                text = file.read_text(encoding='utf-8')
                record = self.session.host_call('vault.read', {'path': rel, 'allow_missing': True})
                self.session.snapshots[rel] = record
                out = self.session.propose(rel, record, text, 'Changed by a shell command in the working copy', message)
            except Exception as exc:
                failed.append(f'{rel} ({exc})'); continue
            if out.get('error'): failed.append(f"{rel} ({out['error']})")
            else:
                proposed.append(rel); self.hashes[rel] = digest(file); self.writable.add(rel)
        parts = []
        if proposed: parts.append('Proposed for review: ' + ', '.join(proposed))
        if failed: parts.append('Not brought back: ' + ', '.join(failed))
        if others: parts.append('Changed files that are not notes stay in the working copy only: ' + ', '.join(others[:20]))
        return '. '.join(parts)

    def wipe(self):
        shutil.rmtree(self.root, ignore_errors=True)
        self.hashes.clear(); self.writable.clear()
