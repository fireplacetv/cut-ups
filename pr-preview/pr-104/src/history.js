import { HISTORY_LIMIT } from './constants.js';

// Pure undo/redo history for the textarea. A history is an object holding an
// `undo` and a `redo` stack of strings, newest last. Every function returns a
// new history and leaves the one passed in untouched, so src/ui.js only has to
// keep the latest value. No DOM access here.

/**
 * @returns {{undo: string[], redo: string[]}} A history with both stacks empty.
 */
export function createHistory() {
  return { undo: [], redo: [] };
}

// Appends text to a stack, dropping the oldest entries past the limit.
function pushCapped(stack, text, limit) {
  return [...stack, text].slice(-limit);
}

/**
 * Records the text as it was just before a control changed it. Clears the
 * redo stack, since a new change starts a new branch of history.
 * @param {{undo: string[], redo: string[]}} history
 * @param {string} text - The text before the change.
 * @param {number} [limit=HISTORY_LIMIT] - Most entries each stack keeps.
 * @returns {{undo: string[], redo: string[]}} The new history.
 */
export function record(history, text, limit = HISTORY_LIMIT) {
  return { undo: pushCapped(history.undo, text, limit), redo: [] };
}

// Moves the newest entry of one stack out as the text to show, and pushes the
// text now shown onto the other stack. Undo and Redo are this in mirror image.
function step(history, currentText, limit, from, to) {
  const stack = history[from];
  if (stack.length === 0) {
    return null;
  }
  return {
    text: stack[stack.length - 1],
    history: { [from]: stack.slice(0, -1), [to]: pushCapped(history[to], currentText, limit) },
  };
}

/**
 * Steps back one change.
 * @param {{undo: string[], redo: string[]}} history
 * @param {string} currentText - The text now shown, kept so Redo can restore it.
 * @param {number} [limit=HISTORY_LIMIT]
 * @returns {{history: {undo: string[], redo: string[]}, text: string} | null}
 *   The text to show and the new history, or null if there is nothing to undo.
 */
export function undo(history, currentText, limit = HISTORY_LIMIT) {
  return step(history, currentText, limit, 'undo', 'redo');
}

/**
 * Re-applies the change most recently undone.
 * @param {{undo: string[], redo: string[]}} history
 * @param {string} currentText - The text now shown, kept so Undo can restore it.
 * @param {number} [limit=HISTORY_LIMIT]
 * @returns {{history: {undo: string[], redo: string[]}, text: string} | null}
 *   The text to show and the new history, or null if there is nothing to redo.
 */
export function redo(history, currentText, limit = HISTORY_LIMIT) {
  return step(history, currentText, limit, 'redo', 'undo');
}
