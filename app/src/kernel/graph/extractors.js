'use strict';
/*
 * Universal Headless Content Extractors for WorkspaceGraph.
 *
 * Eliminates format blind spots and GUI-renderer PDF dependencies:
 * Extracts line-numbered text + structural outlines from .md, .docx (mammoth),
 * .xlsx (fflate XML), .csv/.tsv, .pdf (headless worker + persistent cache),
 * code/JSON, and all canonical Integra domain objects (Plans, Atlas, News,
 * Curricula, Browser Clips, Chats, and Studio Widgets).
 */
const path = require('node:path');
const { unzipSync } = require('fflate');

let mammoth = null;
try { mammoth = require('mammoth'); } catch { mammoth = null; }

function splitLines(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function extractMarkdownOutline(lines) {
  const outline = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (m) outline.push({ level: m[1].length, heading: m[2], line: i + 1 });
  }
  return outline;
}

async function extractDocx(bytes) {
  if (!mammoth) throw new Error('mammoth extractor unavailable');
  const res = await mammoth.extractRawText({ buffer: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes) });
  const text = String(res.value || '').trim();
  const lines = splitLines(text);
  const outline = lines
    .map((l, idx) => ({ text: l.trim(), line: idx + 1 }))
    .filter((x) => x.text.length > 0 && x.text.length <= 90 && !/[.?!]$/.test(x.text))
    .slice(0, 60)
    .map((x) => ({ level: 1, heading: x.text, line: x.line }));
  return { text, lines, outline, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
}

function extractXlsx(bytes) {
  const files = unzipSync(new Uint8Array(bytes));
  const shared = [];
  if (files['xl/sharedStrings.xml']) {
    const xml = Buffer.from(files['xl/sharedStrings.xml']).toString('utf8');
    for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const joined = [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXmlEntities(t[1])).join('');
      shared.push(joined);
    }
  }
  const sheetNames = Object.keys(files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const outLines = [];
  const outline = [];
  for (let s = 0; s < sheetNames.length; s += 1) {
    const title = `Sheet ${s + 1}`;
    outline.push({ level: 1, heading: title, line: outLines.length + 1 });
    outLines.push(`## ${title}`);
    const xml = Buffer.from(files[sheetNames[s]]).toString('utf8');
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cMatch[1];
        const body = cMatch[2];
        const isShared = /\bt="s"/.test(attrs);
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const inline = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(body)?.[1];
        if (isShared && v !== undefined) cells.push(shared[Number(v)] ?? '');
        else if (inline !== undefined) cells.push(decodeXmlEntities(inline));
        else if (v !== undefined) cells.push(decodeXmlEntities(v));
        else cells.push('');
      }
      if (cells.some((c) => c.trim())) outLines.push(cells.join('\t'));
    }
  }
  return {
    text: outLines.join('\n'),
    lines: outLines,
    outline,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

function extractCsv(bytes, sep = ',') {
  const text = Buffer.from(bytes).toString('utf8');
  const lines = splitLines(text);
  const header = lines[0] ? lines[0].split(sep).map((c) => c.trim()).join(' | ') : 'CSV';
  return {
    text,
    lines,
    outline: [{ level: 1, heading: `Columns: ${header.slice(0, 120)}`, line: 1 }],
    mime: sep === '\t' ? 'text/tab-separated-values' : 'text/csv',
  };
}

/**
 * Headless PDF extraction: prefers an injected headless worker (e.g. pdfjs-dist worker),
 * falling back to lightweight uncompressed text-stream extraction without ever requiring a GUI window.
 */
async function extractPdf(bytes, { pdfWorker = null } = {}) {
  if (typeof pdfWorker === 'function') {
    const res = await pdfWorker(bytes);
    const text = String(res?.text || '');
    const lines = splitLines(text);
    const outline = lines
      .map((l, idx) => (/^\[p\.(\d+)\]/.test(l) ? { level: 1, heading: l.slice(0, 80), line: idx + 1 } : null))
      .filter(Boolean);
    return { text, lines, outline, needsOcr: Boolean(res?.needsOcr), mime: 'application/pdf' };
  }
  const raw = Buffer.from(bytes).toString('latin1');
  const chunks = [];
  for (const m of raw.matchAll(/\(([^()\\]{3,200})\)\s*Tj/g)) chunks.push(m[1]);
  const text = chunks.join('\n');
  const lines = splitLines(text);
  return {
    text,
    lines,
    outline: [{ level: 1, heading: text ? 'PDF Text Stream' : 'PDF (needs OCR / pdfjs worker)', line: 1 }],
    needsOcr: !text.trim(),
    mime: 'application/pdf',
  };
}

/** Canonical structured text projection for Integra's preserved domain objects. */
function projectDomainObject(kind, obj) {
  if (!obj || typeof obj !== 'object') {
    const text = String(obj || '');
    return { text, lines: splitLines(text), outline: [], mime: 'application/json' };
  }
  const lines = [];
  const outline = [];
  const heading = (lvl, label) => {
    outline.push({ level: lvl, heading: label, line: lines.length + 1 });
    lines.push(`${'#'.repeat(lvl)} ${label}`);
  };

  heading(1, `${kind.toUpperCase()}: ${obj.title || obj.name || obj.id || 'Untitled'}`);
  if (obj.summary || obj.description) lines.push(String(obj.summary || obj.description));

  if (kind === 'plan' && Array.isArray(obj.branches)) {
    for (const b of obj.branches) {
      heading(2, b.title || b.name || 'Branch');
      for (const g of b.goals || []) {
        lines.push(`- [${g.done ? 'x' : ' '}] ${g.title || g.text || ''}${g.detail ? ` — ${g.detail}` : ''}`);
      }
    }
  } else if (kind === 'atlas' && Array.isArray(obj.layers)) {
    for (const l of obj.layers) {
      heading(2, `Layer: ${l.name || l.id}`);
      for (const f of l.features || l.rows || []) lines.push(`- ${JSON.stringify(f)}`);
    }
  } else if (kind === 'curriculum' && Array.isArray(obj.lessons || obj.modules)) {
    for (const item of obj.lessons || obj.modules) {
      heading(2, item.title || 'Lesson');
      if (item.body || item.summary) lines.push(String(item.body || item.summary));
    }
  } else if (kind === 'news_set' && Array.isArray(obj.items)) {
    for (const item of obj.items) {
      heading(2, `${item.title || 'Item'} (${item.source || item.url || ''})`);
      if (item.summary || item.content) lines.push(String(item.summary || item.content));
    }
  } else if (kind === 'chat' && Array.isArray(obj.messages)) {
    for (const m of obj.messages) {
      lines.push(`[${m.ts || ''}] ${m.author || m.sender || 'member'}: ${m.text || m.content || ''}`);
    }
  } else {
    lines.push(JSON.stringify(obj, null, 2));
  }
  return { text: lines.join('\n'), lines, outline, mime: `application/vnd.integra.${kind}+json` };
}

/** Dispatch any file/buffer to the right headless extractor by extension or domain kind. */
async function extractContent(filenameOrUri, bytes, { kind = null, pdfWorker = null } = {}) {
  const ext = path.extname(String(filenameOrUri || '')).toLowerCase();
  if (kind && ['plan', 'atlas', 'news_set', 'curriculum', 'browser_clip', 'chat'].includes(kind) && (ext === '' || ext === '.json')) {
    const parsed = Buffer.isBuffer(bytes) || typeof bytes === 'string'
      ? JSON.parse(Buffer.isBuffer(bytes) ? bytes.toString('utf8') : bytes)
      : bytes;
    return projectDomainObject(kind, parsed);
  }
  if (ext === '.docx') return extractDocx(bytes);
  if (ext === '.xlsx') return extractXlsx(bytes);
  if (ext === '.csv') return extractCsv(bytes, ',');
  if (ext === '.tsv') return extractCsv(bytes, '\t');
  if (ext === '.pdf') return extractPdf(bytes, { pdfWorker });

  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes || '');
  const lines = splitLines(text);
  return {
    text,
    lines,
    outline: ext === '.md' || ext === '.markdown' ? extractMarkdownOutline(lines) : [],
    mime: ext === '.json' ? 'application/json' : ext === '.md' || ext === '.markdown' ? 'text/markdown' : 'text/plain',
  };
}

module.exports = {
  extractContent,
  extractDocx,
  extractXlsx,
  extractCsv,
  extractPdf,
  projectDomainObject,
  splitLines,
};
