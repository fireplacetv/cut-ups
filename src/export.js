import { EXPORT_FILENAME_PREFIX, EXPORT_MIME_TYPE } from './constants.js';

// Pure helpers for the "Download .txt" button. Kept free of DOM and clock
// access so they can be tested in Node; src/ui.js does the Blob/anchor work.

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Builds a download filename stamped with the given local date/time, e.g.
 * `cut-up-2026-01-02-030405.txt`. Uses local components rather than
 * toISOString() because ISO strings are UTC and contain colons, which are
 * not allowed in filenames on some platforms.
 * @param {Date} date - Timestamp to embed in the name.
 * @returns {string} Filename ending in `.txt`.
 */
function buildExportFilename(date) {
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  const time = `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `${EXPORT_FILENAME_PREFIX}-${day}-${time}.txt`;
}

/**
 * Describes the file to save for the given text. The content is the text
 * exactly as given: no trimming or newline normalization, because a cut's
 * line breaks, blank rows and indentation are part of its output.
 * @param {string} text - Current textarea content.
 * @param {Date} date - Timestamp for the filename.
 * @returns {{filename: string, mimeType: string, content: string}}
 */
function buildExportPayload(text, date) {
  return {
    filename: buildExportFilename(date),
    mimeType: EXPORT_MIME_TYPE,
    content: text,
  };
}

export { buildExportFilename, buildExportPayload };
