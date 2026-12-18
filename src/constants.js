// Default wrap width (in characters) used by smartWrap and the quadrant method.
export const DEFAULT_LINE_WIDTH = 80;
// Smallest lineWidth cutUp() accepts: the narrowest width at which quadrant's
// half-line wrap width (floor(lineWidth / 2) - 1) is still at least 1.
export const MIN_LINE_WIDTH = 4;
// Smallest width smartWrap() accepts.
export const MIN_WRAP_WIDTH = 1;

// Words whose final period does not end a sentence in tokenize(text,
// 'sentence'). Matched case-insensitively against the whole word.
export const SENTENCE_ABBREVIATIONS = ['Dr.', 'Mr.', 'Mrs.', 'Ms.', 'St.', 'e.g.', 'i.e.', 'vs.'];

// Default number of segments for methods that split text into chunks.
export const DEFAULT_SEGMENT_COUNT = 4;

// Bounds and step for the width slider control in the UI.
export const WIDTH_SLIDER_MIN = 40;
export const WIDTH_SLIDER_MAX = 120;
export const WIDTH_SLIDER_STEP = 1;
// How far each press of the bar's -/+ line-width buttons (narrow screens) moves the width.
export const WIDTH_BUTTON_STEP = 5;

// Maps each cut-up method to the text unit (word/line/sentence/quadrant)
// that cutUp() should tokenize on before applying the method.
export const METHOD_TO_UNIT = {
  'fold-in': 'line',
  'line-shuffle': 'line',
  'sentence-shuffle': 'sentence',
  'word-scramble': 'word',
  'quadrant': 'quadrant'
};

// All cut-up methods available in the UI, in display order.
export const METHODS = ['quadrant', 'fold-in', 'line-shuffle', 'sentence-shuffle', 'word-scramble'];

// Placeholder text preloaded into the input textarea so first-time users
// have something to cut up immediately. Pulled from the README's
// introduction (rather than lorem ipsum) so the effect of each technique
// is legible in English from the start.
export const DEFAULT_INPUT_TEXT = `The cut-up technique is a literary and visual art method where text is physically or digitally cut into pieces and rearranged to create new, often surreal, combinations. Rather than being a random scramble, it's a deliberate method of discovering unexpected connections and meanings within language.

Brion Gysin, an American painter and writer, pioneered the technique in the 1950s. William S. Burroughs adopted and popularized it, using it as a core element of his literary practice. He believed cut-ups could reveal hidden meanings and bypass the logical mind.`;

// Filename prefix and MIME type for the "Download .txt" export button.
export const EXPORT_FILENAME_PREFIX = 'cut-up';
export const EXPORT_MIME_TYPE = 'text/plain;charset=utf-8';

// How long the Copy button's "Copied" / "Could not copy" message stays up.
export const COPY_STATUS_CLEAR_MS = 2000;

// How long the Random Wikipedia error stays up: long enough to read its
// sentence, after which the strip above the bar collapses and the text gets
// its room back (#74).
export const WIKIPEDIA_STATUS_CLEAR_MS = 4000;

// The bar's tooltips (#74). Hovering waits a moment, so sweeping the mouse
// across the bar doesn't flash a tooltip per control. A touch held this long
// shows the tooltip instead of pressing the control.
export const TOOLTIP_HOVER_DELAY_MS = 300;
export const TOOLTIP_LONG_PRESS_MS = 500;
// Space between a tooltip and the top of the bar, and the least space it
// keeps from the sides of the screen.
export const TOOLTIP_GAP_PX = 6;
export const TOOLTIP_EDGE_PX = 8;

// "Random Wikipedia Article" insert: each click inserts at least this many
// words (not counting the title line) from a single article, trying up to
// WIKIPEDIA_MAX_ARTICLES articles. Sections shorter than
// WIKIPEDIA_MIN_SECTION_CHARS are treated as scraps and skipped.
export const WIKIPEDIA_MIN_WORDS = 150;
export const WIKIPEDIA_MAX_ARTICLES = 3;
export const WIKIPEDIA_MIN_SECTION_CHARS = 40;

// Undo/redo: most entries each of the undo and redo stacks keeps. The
// oldest entry is dropped first. Nothing else assumes this value.
export const HISTORY_LIMIT = 1;

// Each cut plays as it happens (#82). 'move' shows the text cut into its
// pieces and moves each piece to where it lands; 'typewriter' types the
// result out piece by piece. A technique not listed here moves.
export const CUT_ANIMATION_STYLE = { 'word-scramble': 'typewriter' };
export const DEFAULT_CUT_ANIMATION_STYLE = 'move';
export const CUT_ANIMATION_MS = 1000;
// However long the text, every piece on screen is typed within this.
export const TYPEWRITER_MS = 1000;
// More pieces than this on screen (a group counts as one) can't be followed
// as they move, so the cut is typed instead.
export const MAX_MOVING_PIECES = 80;
// Where each step of 'move' starts, as a share of CUT_ANIMATION_MS: the text
// shows as it was until `split`, the pieces part until `move`, travel until
// `join`, and rest where they landed until the end.
export const CUT_ANIMATION_STEPS = { split: 0.15, move: 0.35, join: 0.9 };
// How far apart the pieces draw when the text splits. Each piece, or group,
// shrinks about its own center by this much on each side, but by no more
// than CUT_SPLIT_MIN_SCALE so the text stays readable.
export const CUT_SPLIT_GAP_PX = 6;
export const CUT_SPLIT_MIN_SCALE = 0.9;
