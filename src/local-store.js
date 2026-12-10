import { DatabaseSync } from 'node:sqlite';

export function openLocalStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec('CREATE TABLE IF NOT EXISTS records (path TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const insert = db.prepare('INSERT INTO records (path, body) VALUES (?, ?)');
  const select = db.prepare('SELECT body FROM records WHERE path = ?');
  return {
    create(path, body) { insert.run(path, body); },
    read(path) { return select.get(path)?.body ?? null; },
    close() { db.close(); }
  };
}
