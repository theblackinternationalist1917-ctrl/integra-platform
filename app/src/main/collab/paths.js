'use strict';
/*
 * Which files a shared vault carries, and the only paths it will accept from a member.
 *
 * A path arrives from another computer, so it is checked, not trusted: NFC, forward slashes,
 * bounded, no empty / `.` / `..` / hidden segments (which also keeps `.integra` and every
 * other app folder out), no control or direction characters, no colon (a Mac path
 * separator), and an extension from the allow-list — notes, and the documents, images,
 * audio and video Integra can show. Nothing executable. A path that fails is ignored by
 * every member alike, since every member runs the same check.
 */
const { portableComponent, bytes, PATH_BYTES, PATH_POLICY, portableName, foldName } = require('./portablePaths');
// Atlas layers (`.geojsonl`, `.jsonl`) are text merged by whole lines (textMerge.js line mode); snapshots and the
// atlas's own settings travel whole, newer wins, with a conflicted copy kept (plan 02 §5.1).
const TEXT = /\.(md|markdown|txt|geojsonl|jsonl)$/i;
const BLOB = /\.(pdf|png|jpe?g|gif|webp|avif|bmp|mp3|m4a|wav|ogg|flac|mp4|m4v|mov|geojson)$|(?:^|\/)atlas\.json$|\.recipe\.json$/i;
const SKIP = new Set(['node_modules', '__pycache__']);
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\:]/;
// Legacy paths remain decodable; policy 2 bounds encoded components and total paths.
const MAX_PATH = 1024;
const MAX_SEGMENT = 255;
const MAX_DEPTH = 16;
// A shared name must be creatable on Windows as well as macOS and Linux.
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const nonPortable = part => /[<>"|?*]/.test(part) || part.endsWith('.') || WINDOWS_DEVICE.test(part);

/** Text up to this size is merged character by character; a larger file syncs whole. */
const TEXT_MAX = 4 * 1024 * 1024;
/** The largest file a vault carries — room for scanned books. A transfer is held in memory whole at each end. */
const BLOB_MAX = 200 * 1024 * 1024;

function cleanSegments(value, legacy = false) {
  if (typeof value !== 'string' || !value || value.length > (legacy ? 4096 : MAX_PATH)) return null;
  const normal = value.normalize('NFC');
  if (UNSAFE.test(normal) || !normal.isWellFormed() || (!legacy && bytes(normal) > PATH_BYTES)) return null;
  const parts = normal.split('/');
  if (parts.length > MAX_DEPTH) return null;
  for (const part of parts) {
    if (!part || part.length > MAX_SEGMENT || part.startsWith('.') || (!legacy && !portableComponent(part)) || part !== part.trim() || SKIP.has(part)) return null;
  }
  return parts.join('/');
}

/**
 * Why a file with a carried extension cannot be in a shared vault, in words for the person whose
 * file it is ('' when it can be). Such a file is left where it is, on this computer only.
 */
function whyNotCarried(relPath) {
  if (cleanPath(relPath)) return '';
  const parts = String(relPath).normalize('NFC').split('/');
  if (relPath.length > MAX_PATH) return `Its path is longer than ${MAX_PATH} characters`;
  if (parts.length > MAX_DEPTH) return `It is more than ${MAX_DEPTH} folders deep`;
  if (bytes(String(relPath)) > PATH_BYTES) return `Its encoded path is longer than ${PATH_BYTES} bytes`;
  const byteLong = parts.find(part => bytes(part) > 255);
  if (byteLong) return 'Its filename exceeds the shared limit of 255 UTF-8 bytes';
  const long = parts.find((part) => part.length > MAX_SEGMENT);
  if (long) return `“${long.slice(0, 40)}…” is a name longer than ${MAX_SEGMENT} characters`;
  if (UNSAFE.test(relPath.normalize('NFC'))) return 'Its name has a character shared vaults do not carry (a colon, a backslash, or an invisible character)';
  if (parts.some(nonPortable)) return 'Its name cannot be created on Windows — rename it to share across platforms';
  const spaced = parts.find((part) => part !== part.trim());
  if (spaced) return `“${spaced.length > 60 ? `${spaced.slice(0, 57)}…` : spaced}” ${spaced !== spaced.trimStart() ? 'begins' : 'ends'} with a space — rename it to share this file`;
  if (parts.some((part) => part.startsWith('.') || SKIP.has(part))) return 'It is inside a hidden or app folder';
  return 'Shared vaults do not carry this path';
}

/** A file path both sides can agree on, or null. */
function cleanPath(value) {
  const clean = cleanSegments(value);
  return clean && kindOf(clean) ? clean : null;
}

const legacyPath = value => { const clean = cleanSegments(value, true); return clean && kindOf(clean) ? clean : null; };
const legacyFolder = value => cleanSegments(value, true);
const portablePath = value => { const old = legacyPath(value); return old ? portableName(old) : null; };
const portableFolder = value => { const old = legacyFolder(value); return old ? portableName(old, false) : null; };

/** A folder path (for empty folders), or null. */
function cleanFolder(value) { return cleanSegments(value); }

/** 'text' for notes, 'blob' for other carried files, null for anything not carried. */
function kindOf(relPath) {
  if (TEXT.test(relPath)) return 'text';
  if (BLOB.test(relPath)) return 'blob';
  return null;
}

/** The comparison key for a path: APFS is case-insensitive, and names arrive NFC or NFD. */
const pathKey = foldName;

/** `dir/name.ext` → `dir/name (n).ext`. */
function numbered(relPath, n) {
  const slash = relPath.lastIndexOf('/');
  const dot = relPath.lastIndexOf('.');
  const at = dot > slash ? dot : relPath.length;
  return `${relPath.slice(0, at)} (${n})${relPath.slice(at)}`;
}

module.exports = { PATH_POLICY, legacyPath, legacyFolder, portablePath, portableFolder, whyNotCarried, cleanPath, cleanFolder, kindOf, pathKey, numbered, TEXT_MAX, BLOB_MAX };
