// Default wrap width (in characters) used by smartWrap and the quadrant method.
export const DEFAULT_LINE_WIDTH = 80;
// Smallest lineWidth cutUp() accepts, for every method. Quadrant no longer
// uses it: it cuts at the middle of its text's median line length (PR #110).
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

// How long a Random source's error stays up: long enough to read its
// sentence, after which the strip above the bar collapses and the text gets
// its room back (#74).
export const SOURCE_STATUS_CLEAR_MS = 4000;

// The bar's tooltips (#74). Hovering waits a moment, so sweeping the mouse
// across the bar doesn't flash a tooltip per control. A touch held this long
// shows the tooltip instead of pressing the control.
export const TOOLTIP_HOVER_DELAY_MS = 300;
export const TOOLTIP_LONG_PRESS_MS = 500;
// Space between a tooltip and the top of the bar, and the least space it
// keeps from the sides of the screen.
export const TOOLTIP_GAP_PX = 6;
export const TOOLTIP_EDGE_PX = 8;
// The same for the Random button's source menu (#118), which opens above the bar.
export const SOURCE_MENU_GAP_PX = 4;
export const SOURCE_MENU_EDGE_PX = 8;

// "Random Wikipedia Article" insert: each click inserts at least this many
// words (not counting the title line) from a single article, trying up to
// WIKIPEDIA_MAX_ARTICLES articles. Sections shorter than
// WIKIPEDIA_MIN_SECTION_CHARS are treated as scraps and skipped.
export const WIKIPEDIA_MIN_WORDS = 150;
export const WIKIPEDIA_MAX_ARTICLES = 3;
export const WIKIPEDIA_MIN_SECTION_CHARS = 40;

// "Random Wikisource" (#119): each click inserts at least this many words
// (not counting the heading line) of consecutive paragraphs from one page,
// trying up to WIKISOURCE_MAX_PAGES pages.
export const WIKISOURCE_MIN_WORDS = 150;
export const WIKISOURCE_MAX_PAGES = 3;

// "Random Federal Register" (#120): documents published in the last
// FEDERAL_REGISTER_DAYS days, asked for FEDERAL_REGISTER_PAGE_SIZE at a time;
// each click inserts abstracts until it has at least FEDERAL_REGISTER_MIN_WORDS words.
export const FEDERAL_REGISTER_MIN_WORDS = 150;
export const FEDERAL_REGISTER_DAYS = 30;
export const FEDERAL_REGISTER_PAGE_SIZE = 20;

// Undo/redo: most entries each of the undo and redo stacks keeps. The
// oldest entry is dropped first. Nothing else assumes this value.
export const HISTORY_LIMIT = 1;

// Each cut plays as it happens (#82), the same way for every technique, in
// stages with a pause after each step, so the eye can take it in. A cut with
// lines along its cuts (Fold-In, Quadrant) draws them first, highlights the
// pieces where they are, clears the lines, moves the pieces to where they land
// and clears the highlight. A cut without lines starts at the highlight. Only
// whether there are lines decides which, never the technique.
export const CUT_LINE_DRAW_MS = 600;
export const CUT_LINE_PAUSE_MS = 600;
export const CUT_HIGHLIGHT_MS = 400;
export const CUT_HIGHLIGHT_PAUSE_MS = 1000;
export const CUT_LINE_CLEAR_MS = 400;
export const CUT_MOVE_MS = 1200;
export const CUT_MOVE_PAUSE_MS = 1000;
export const CUT_CLEAR_MS = 400;
// The stages in the order they play; the layer's data-stage names the one showing.
export const CUT_STAGES_WITH_LINES = [
  { name: 'draw-lines', ms: CUT_LINE_DRAW_MS },
  { name: 'lines-drawn', ms: CUT_LINE_PAUSE_MS },
  { name: 'highlight', ms: CUT_HIGHLIGHT_MS },
  { name: 'highlighted', ms: CUT_HIGHLIGHT_PAUSE_MS },
  { name: 'clear-lines', ms: CUT_LINE_CLEAR_MS },
  { name: 'lines-cleared', ms: CUT_LINE_PAUSE_MS },
  { name: 'move', ms: CUT_MOVE_MS },
  { name: 'moved', ms: CUT_MOVE_PAUSE_MS },
  { name: 'clear', ms: CUT_CLEAR_MS },
];
export const CUT_STAGES_WITHOUT_LINES = [
  { name: 'highlight', ms: CUT_HIGHLIGHT_MS },
  { name: 'highlighted', ms: CUT_HIGHLIGHT_PAUSE_MS },
  { name: 'move', ms: CUT_MOVE_MS },
  { name: 'moved', ms: CUT_MOVE_PAUSE_MS },
  { name: 'clear', ms: CUT_CLEAR_MS },
];
const totalMs = stages => stages.reduce((total, stage) => total + stage.ms, 0);
export const CUT_STAGES_WITH_LINES_MS = totalMs(CUT_STAGES_WITH_LINES);
export const CUT_STAGES_WITHOUT_LINES_MS = totalMs(CUT_STAGES_WITHOUT_LINES);
// The longest any cut plays, which is what the browser tests wait out.
export const CUT_ANIMATION_MS = Math.max(CUT_STAGES_WITH_LINES_MS, CUT_STAGES_WITHOUT_LINES_MS);
// How many highlight colors the pieces take turns in (--cut-tint-1 to -4 in style.css).
export const CUT_TINT_COUNT = 4;
// How thick a cut line is drawn.
export const CUT_LINE_PX = 2;
