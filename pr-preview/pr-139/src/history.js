import { HISTORY_LIMIT } from './constants.js';

// Pure undo/redo history for the textarea. A history is an object holding an
// `undo` and a `redo` stack of entries, newest last. Each entry is
// `{ text, animation }`: the text to restore, and whatever animation the
// caller recorded with the change (#96), or null. The animation is stored and
// handed back as it is, never looked inside. Every function returns a new
// history and leaves the one passed in untouched, so src/ui.js only has to
// keep the latest value. No DOM access here.

/**
 * @typedef {{text: string, animation: *}} HistoryEntry
 * @typedef {{undo: HistoryEntry[], redo: HistoryEntry[]}} History
 */

/**
 * @returns {History} A history with both stacks empty.
 */
export function createHistory() {
  return { undo: [], redo: [] };
}

// Appends an entry to a stack, dropping the oldest entries past the limit.
function pushCapped(stack, entry, limit) {
  return [...stack, entry].slice(-limit);
}

/**
 * Records the text as it was just before a control changed it. Clears the
 * redo stack, since a new change starts a new branch of history.
 * @param {History} history
 * @param {string} text - The text before the change.
 * @param {*} [animation=null] - What can replay the change, kept with it as it
 *   moves between the stacks.
 * @param {number} [limit=HISTORY_LIMIT] - Most entries each stack keeps.
 * @returns {History} The new history.
 */
export function record(history, text, animation = null, limit = HISTORY_LIMIT) {
  return { undo: pushCapped(history.undo, { text, animation }, limit), redo: [] };
}

// Moves the newest entry of one stack out as the text to show, and pushes the
// text now shown onto the other stack with the same animation, since it is
// the same change seen from its other end. Undo and Redo are this in mirror
// image.
function step(history, currentText, limit, from, to) {
  const stack = history[from];
  if (stack.length === 0) {
    return null;
  }
  const { text, animation } = stack[stack.length - 1];
  return {
    text,
    animation,
    history: { [from]: stack.slice(0, -1), [to]: pushCapped(history[to], { text: currentText, animation }, limit) },
  };
}

/**
 * Steps back one change.
 * @param {History} history
 * @param {string} currentText - The text now shown, kept so Redo can restore it.
 * @param {number} [limit=HISTORY_LIMIT]
 * @returns {{history: History, text: string, animation: *} | null}
 *   The text to show, the animation recorded with the change undone, and the
 *   new history, or null if there is nothing to undo.
 */
export function undo(history, currentText, limit = HISTORY_LIMIT) {
  return step(history, currentText, limit, 'undo', 'redo');
}

/**
 * Re-applies the change most recently undone.
 * @param {History} history
 * @param {string} currentText - The text now shown, kept so Undo can restore it.
 * @param {number} [limit=HISTORY_LIMIT]
 * @returns {{history: History, text: string, animation: *} | null}
 *   The text to show, the animation recorded with the change redone, and the
 *   new history, or null if there is nothing to redo.
 */
export function redo(history, currentText, limit = HISTORY_LIMIT) {
  return step(history, currentText, limit, 'redo', 'undo');
}
