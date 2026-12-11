/*
 * Pure media and viewer file-kind predicates plus vault media URL construction.
 * Kept free of viewer/reader imports so item renderers and deck renderers do not form cycles.
 */

export const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;
export const AUDIO = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
export const VIDEO = /\.(mp4|m4v|webm|mov|ogv)$/i;
export const PDF = /\.pdf$/i;

/** Word documents open in Integra's own reader and editor (docxReader.js), spreadsheets in its own grid (sheetReader.js). */
export const DOCX = /\.docx$/i;
export const SHEET = /\.(xlsx|csv)$/i;
export const DECK = /\.slides$/i;

/** What kind of media a path is, or null for anything else. */
export function kindOf(path) {
  return IMAGE.test(path) ? 'image' : AUDIO.test(path) ? 'audio' : VIDEO.test(path) ? 'video' : PDF.test(path) ? 'pdf' : null;
}

export const mediaUrl = (path) => `integra-media://vault/${path.split('/').map(encodeURIComponent).join('/')}`;

/** Whether clicking a file opens it in the centre pane (media, a Word document, spreadsheet or presentation). */
export const opensInViewer = (path) => Boolean(kindOf(path)) || DOCX.test(path) || SHEET.test(path) || DECK.test(path);
