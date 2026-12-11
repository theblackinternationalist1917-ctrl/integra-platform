'use strict';
/*
 * Kernel 2: WorkspaceGraph — Unified node:sqlite FTS5 + Link Graph + Ephemeral Context Slicing.
 *
 * Harmonizes 100% of Integra's content (.md, .docx, .pdf, .xlsx, .csv, code, Plans, Atlas,
 * News, Curricula, Browser Clips, Network/Subnet Drops, Chats) under ONE canonical URI & SQL
 * FTS5 layer. Sealed areas live strictly in an in-memory SQLite DB wiped on lock/switch, and
 * EVERY query enforces the caller's CapGate CapabilityLease inside SQL before returning hits.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashBytes } = require('../mesh/crypto');
const { extractContent } = require('./extractors');

const DEFAULT_MAX_READ_CHARS = 6000;
const CHUNK_LINES = 40;

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      uri TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      area_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      mime TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      rev TEXT NOT NULL,
      title TEXT NOT NULL,
      line_count INTEGER NOT NULL,
      outline_json TEXT NOT NULL,
      body TEXT NOT NULL,
      mtime INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
      uri UNINDEXED,
      area_id UNINDEXED,
      kind UNINDEXED,
      heading,
      body,
      start_line UNINDEXED,
      end_line UNINDEXED,
      tokenize='porter unicode61'
    );
    CREATE TABLE IF NOT EXISTS edges (
      src_uri TEXT NOT NULL,
      dst_uri TEXT NOT NULL,
      rel TEXT NOT NULL,
      PRIMARY KEY (src_uri, dst_uri, rel)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
      chat_id UNINDEXED,
      turn_idx UNINDEXED,
      speaker UNINDEXED,
      content,
      tokenize='porter unicode61'
    );
  `);
}

function sanitizeFtsQuery(raw) {
  const tokens = String(raw || '').match(/[\p{L}\p{N}_-]+/gu) || [];
  if (!tokens.length) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

function extractWikilinks(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)) {
    out.push(m[1].trim());
  }
  return [...new Set(out)];
}

class WorkspaceGraph {
  /**
   * @param {object} opts
   * @param {import('../cap/lease').CapGate} opts.capGate
   * @param {string} [opts.dbPath] - On-disk SQLite path for non-sealed index, or ':memory:'
   * @param {Function} [opts.pdfWorker] - Optional headless PDF extraction worker
   */
  constructor({ capGate, dbPath = ':memory:', pdfWorker = null }) {
    this.capGate = capGate;
    this.pdfWorker = pdfWorker;
    if (dbPath && dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true, mode: 0o700 });
    }
    this.plainDb = new DatabaseSync(dbPath);
    // Sealed areas are NEVER written to plaintext disk SQLite; they live strictly in RAM.
    this.sealedDb = new DatabaseSync(':memory:');
    initSchema(this.plainDb);
    initSchema(this.sealedDb);
    this.vaultDb = null;
    this.vaultOwner = null;
    // Ephemeral Context Slicing buffer store (`buf://<id>`) preventing 4B context overflow.
    this.buffers = new Map();
  }

  #dbForArea(areaId) {
    return String(areaId || 'general').startsWith('sealed') ? this.sealedDb : this.plainDb;
  }

  /** Wipe all sealed-area index entries and ephemeral buffers immediately (e.g. app lock / switch). */
  wipeSealed() {
    this.sealedDb.exec('DELETE FROM documents; DELETE FROM chunks_fts; DELETE FROM edges;');
    this.buffers.clear();
  }

  clearVault() {
    if (!this.vaultDb) return;
    this.vaultDb.close();
    this.vaultDb = null;
    this.vaultOwner = null;
    for (const [uri, buffer] of this.buffers) {
      if (buffer.vaultOwner) this.buffers.delete(uri);
    }
  }

  close() {
    this.clearVault();
    this.wipeSealed();
    this.plainDb.close();
    this.sealedDb.close();
  }

  /** Ingest or update any document, binary file, or Integra domain package into the unified graph. */
  async indexItem({ uri, scope = 'solo', areaId = 'general', kind = 'note', title = null, bytes, rev = null, links = [], vaultOwner = null }) {
    const rawBuf = Buffer.isBuffer(bytes)
      ? bytes
      : typeof bytes === 'string'
        ? Buffer.from(bytes, 'utf8')
        : Buffer.from(JSON.stringify(bytes), 'utf8');
    const sha256 = hashBytes(rawBuf, 'integra:doc:v2');
    const extracted = await extractContent(uri, kind === 'note' || kind === 'file' ? rawBuf : bytes, {
      kind,
      pdfWorker: this.pdfWorker,
    });
    if (vaultOwner && !vaultOwner.isCurrent()) return null;
    if (vaultOwner && !this.vaultDb) {
      this.vaultDb = new DatabaseSync(':memory:');
      initSchema(this.vaultDb);
      this.vaultOwner = vaultOwner;
    }
    const db = vaultOwner ? this.vaultDb : this.#dbForArea(areaId);
    const docTitle = title || extracted.outline[0]?.heading || uri.split('/').pop() || uri;
    const revision = rev || sha256.slice(0, 16);

    if (db.prepare('SELECT 1 FROM documents WHERE uri = ?').get(uri)) {
      db.prepare('DELETE FROM chunks_fts WHERE uri = ?').run(uri);
      db.prepare('DELETE FROM edges WHERE src_uri = ?').run(uri);
    }
    db.prepare(`
      INSERT OR REPLACE INTO documents
      (uri, scope, area_id, kind, mime, sha256, rev, title, line_count, outline_json, body, mtime)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uri, scope, areaId, kind, extracted.mime, sha256, revision,
      docTitle, extracted.lines.length, JSON.stringify(extracted.outline), extracted.text, Date.now(),
    );

    const insertChunk = db.prepare(
      'INSERT INTO chunks_fts (uri, area_id, kind, heading, body, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    let currentHeading = docTitle;
    const outlineByLine = new Map(extracted.outline.map((o) => [o.line, o.heading]));
    for (let i = 0; i < extracted.lines.length; i += CHUNK_LINES) {
      const slice = extracted.lines.slice(i, i + CHUNK_LINES);
      for (let j = 0; j < slice.length; j += 1) {
        if (outlineByLine.has(i + j + 1)) currentHeading = outlineByLine.get(i + j + 1);
      }
      insertChunk.run(uri, areaId, kind, currentHeading, slice.join('\n'), i + 1, i + slice.length);
    }

    const allLinks = [...links, ...extractWikilinks(extracted.text).map((t) => ({ dst: t, rel: 'wikilink' }))];
    const insertEdge = db.prepare('INSERT OR IGNORE INTO edges (src_uri, dst_uri, rel) VALUES (?, ?, ?)');
    for (const edge of allLinks) {
      if (edge?.dst) insertEdge.run(uri, String(edge.dst), String(edge.rel || 'ref'));
    }
    return { uri, sha256, rev: revision, lines: extracted.lines.length, mime: extracted.mime };
  }

  removeItem(uri, areaId = 'general', vaultOwner = null) {
    const db = vaultOwner ? this.vaultDb : this.#dbForArea(areaId);
    if (!db || (vaultOwner && this.vaultOwner !== vaultOwner)) return;
    db.prepare('DELETE FROM documents WHERE uri = ?').run(uri);
    db.prepare('DELETE FROM chunks_fts WHERE uri = ?').run(uri);
    db.prepare('DELETE FROM edges WHERE src_uri = ? OR dst_uri = ?').run(uri, uri);
  }

  /** Record a folded/raw chat turn into MemAgent's long-term episodic FTS5 store. */
  recordEpisode(chatId, turnIdx, speaker, content) {
    this.plainDb.prepare(
      'INSERT INTO episodes_fts (chat_id, turn_idx, speaker, content) VALUES (?, ?, ?, ?)',
    ).run(String(chatId), Number(turnIdx), String(speaker), String(content || ''));
  }

  searchEpisodes(chatId, query, limit = 6) {
    const q = sanitizeFtsQuery(query);
    if (!q) return [];
    return this.plainDb.prepare(
      'SELECT turn_idx, speaker, snippet(episodes_fts, 3, "[", "]", "...", 18) AS snippet FROM episodes_fts WHERE chat_id = ? AND episodes_fts MATCH ? ORDER BY bm25(episodes_fts) LIMIT ?',
    ).all(String(chatId), q, Math.min(20, Number(limit) || 6));
  }

  /** Store a large payload in the ephemeral buffer (`buf://<id>`) and return a compact pointer. */
  createBuffer(text, { sourceUri = '', title = 'buffer', vaultOwner = null, areaId = 'general' } = {}) {
    const id = crypto.randomBytes(8).toString('hex');
    const bufUri = `buf://${id}`;
    const lines = String(text || '').split('\n');
    this.buffers.set(bufUri, { bufUri, sourceUri, title, lines, createdAt: Date.now(), vaultOwner, areaId });
    if (this.buffers.size > 64) {
      const oldest = this.buffers.keys().next().value;
      this.buffers.delete(oldest);
    }
    return {
      bufUri,
      totalLines: lines.length,
      preview: lines.slice(0, 12).join('\n').slice(0, 800),
    };
  }

  #dbsForLease(lease) {
    const hasSealed = [...lease.readableAreas].some((a) => String(a).startsWith('sealed'));
    const dbs = hasSealed ? [this.plainDb, this.sealedDb] : [this.plainDb];
    if (lease.actor === 'local-agent' && this.vaultOwner?.isCurrent()) dbs.unshift(this.vaultDb);
    return dbs;
  }

  /** Core Tool 1: `ws_browse` — list leased resources under a URI prefix. */
  browse(leaseOrId, { prefix = '', kind = null, limit = 100 } = {}) {
    const lease = this.capGate.assertLive(leaseOrId);
    const areas = [...lease.readableAreas];
    if (!areas.length) return [];
    const placeholders = areas.map(() => '?').join(',');
    const rows = [];
    for (const db of this.#dbsForLease(lease)) {
      const sql = `SELECT uri, scope, area_id, kind, mime, rev, title, line_count FROM documents WHERE area_id IN (${placeholders})${kind ? ' AND kind = ?' : ''}`;
      const args = kind ? [...areas, kind] : [...areas];
      for (const r of db.prepare(sql).all(...args)) {
        if (prefix && !r.uri.startsWith(prefix)) continue;
        if (!this.capGate.canRead(lease, r.uri, r.area_id)) continue;
        rows.push(r);
      }
    }
    return rows.sort((a, b) => a.uri.localeCompare(b.uri)).slice(0, Math.min(200, Number(limit) || 100));
  }

  /** Core Tool 2: `ws_search` — BM25 FTS5 search strictly filtered by CapGate lease inside SQL. */
  search(leaseOrId, { query, scope = '', kind = null, limit = 12 } = {}) {
    const lease = this.capGate.assertLive(leaseOrId);
    const fts = sanitizeFtsQuery(query);
    if (!fts) return [];
    const areas = [...lease.readableAreas];
    if (!areas.length) return [];
    const placeholders = areas.map(() => '?').join(',');
    const hits = [];
    for (const db of this.#dbsForLease(lease)) {
      const sql = `
        SELECT c.uri, c.area_id, c.kind, c.heading, c.start_line, c.end_line,
               d.rev, d.title, bm25(chunks_fts) AS rank,
               snippet(chunks_fts, 4, '[', ']', '...', 24) AS snippet
        FROM chunks_fts c
        JOIN documents d ON d.uri = c.uri
        WHERE c.area_id IN (${placeholders}) AND chunks_fts MATCH ?
        ${kind ? 'AND c.kind = ?' : ''}
        ORDER BY rank LIMIT ?
      `;
      const args = kind ? [...areas, fts, kind, Math.min(50, (Number(limit) || 12) * 2)]
        : [...areas, fts, Math.min(50, (Number(limit) || 12) * 2)];
      for (const row of db.prepare(sql).all(...args)) {
        if (scope && !row.uri.startsWith(scope)) continue;
        if (!this.capGate.canRead(lease, row.uri, row.area_id)) continue;
        hits.push(row);
      }
    }
    return hits.sort((a, b) => a.rank - b.rank).slice(0, Math.min(30, Number(limit) || 12));
  }

  /**
   * Core Tool 3: `ws_read` — paged line-numbered reading, outline inspection, or `buf://` slicing.
   * Automatically spills oversized outputs into `buf://` to prevent 4B local context overflow.
   */
  read(leaseOrId, { uri, mode = 'range', startLine = 1, endLine = null, maxChars = DEFAULT_MAX_READ_CHARS } = {}) {
    const lease = this.capGate.assertLive(leaseOrId);
    if (String(uri).startsWith('buf://')) {
      const buf = this.buffers.get(uri);
      if (!buf || (buf.vaultOwner && (lease.actor !== 'local-agent' || !buf.vaultOwner.isCurrent()))) {
        throw new Error(`Ephemeral buffer expired or not found: ${uri}`);
      }
      if (buf.vaultOwner) this.capGate.assertCanRead(lease, buf.sourceUri, buf.areaId);
      const s = Math.max(1, Number(startLine) || 1);
      const e = Math.min(buf.lines.length, Number(endLine) || s + 119);
      return {
        uri,
        mode: 'buffer',
        startLine: s,
        endLine: e,
        totalLines: buf.lines.length,
        content: buf.lines.slice(s - 1, e).map((l, idx) => `${s + idx}: ${l}`).join('\n'),
      };
    }

    let doc = null, vaultOwner = null;
    for (const db of this.#dbsForLease(lease)) {
      doc = db.prepare('SELECT * FROM documents WHERE uri = ?').get(uri);
      if (doc) {
        if (db === this.vaultDb) vaultOwner = this.vaultOwner;
        break;
      }
    }
    if (!doc) throw new Error(`Document not found or inaccessible: ${uri}`);
    this.capGate.assertCanRead(lease, doc.uri, doc.area_id);

    const outline = JSON.parse(doc.outline_json || '[]');
    if (mode === 'outline') {
      return { uri: doc.uri, rev: doc.rev, sha256: doc.sha256, title: doc.title, totalLines: doc.line_count, outline };
    }

    const lines = doc.body.split('\n');
    const s = Math.max(1, Number(startLine) || 1);
    const e = Math.min(lines.length, Number(endLine) || lines.length);
    const numbered = lines.slice(s - 1, e).map((l, idx) => `${s + idx}: ${l}`).join('\n');

    if (numbered.length > maxChars) {
      const ptr = this.createBuffer(doc.body, { sourceUri: doc.uri, title: doc.title, vaultOwner, areaId: doc.area_id });
      return {
        uri: doc.uri,
        rev: doc.rev,
        sha256: doc.sha256,
        title: doc.title,
        truncated: true,
        bufUri: ptr.bufUri,
        totalLines: lines.length,
        outline: outline.slice(0, 30),
        content: numbered.slice(0, maxChars),
        hint: `Output exceeded ${maxChars} chars; read slices cleanly via ws_read(uri="${ptr.bufUri}", startLine=..., endLine=...).`,
      };
    }
    return {
      uri: doc.uri,
      rev: doc.rev,
      sha256: doc.sha256,
      title: doc.title,
      truncated: false,
      startLine: s,
      endLine: e,
      totalLines: lines.length,
      content: numbered,
    };
  }

  /** Return incoming/outgoing graph links for a leased URI. */
  links(leaseOrId, uri) {
    const lease = this.capGate.assertLive(leaseOrId);
    const out = [];
    for (const db of this.#dbsForLease(lease)) {
      for (const { area_id, ...edge } of db.prepare(`
        SELECT e.src_uri, e.dst_uri, e.rel, d.area_id FROM edges e
        JOIN documents d ON d.uri = e.src_uri WHERE e.src_uri = ? OR e.dst_uri = ?
      `).all(uri, uri)) {
        if (this.capGate.canRead(lease, edge.src_uri, area_id)) out.push(edge);
      }
    }
    return out;
  }
}

module.exports = { WorkspaceGraph, DEFAULT_MAX_READ_CHARS };
