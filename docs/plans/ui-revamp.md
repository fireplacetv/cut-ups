# UI revamp

## Goal
Give the Cut-Up Text Generator a look that fits the technique, keep help inside the app,
and make phones a first-class target. Editing stays in place: one textarea is both input
and output.

## Design decisions
- **Look only. Workflow and cut-up output stay the same.** Every sub-item leaves
  `src/cutup.js` untouched, and the golden masters show no diff. Reason: we want a new look
  now, and workflow changes (split panes, undo) are separate items.
- **Edit in place.** No separate source and result panes. Reason: the user's choice. It
  keeps Download, Wrap and Clean Whitespace working as they do today.
- **Help is a native `<dialog>` in `index.html`, and `help.html` is deleted.** It closes with
  Esc or its close button, not by clicking the backdrop, and focus returns to the Help
  button. Reason: going to another page takes the user away from their text. Keeping the
  backdrop inert avoids closing help by accident.
- **Visual direction: typewriter on paper.**
  - Off-white paper background and near-black ink.
  - One accent color, a scissors red, used only for the selected technique and for focus
    rings.
  - Monospace for the textarea and control labels. A system serif for the app title.
  - Flat surfaces with thin rules (1px borders). No drop shadows, no hover lift, small radii.
  - System font stacks only. No web fonts and no third-party requests.
  Reason: it fits Burroughs and Gysin, works offline, and keeps the page light.
- **All colors, font families and radii are custom properties in `:root`.** Reason: one
  place to change the look, and dark mode later becomes a small follow-up.
- **The textarea stays monospace.** Reason: the quadrant method's columns only line up in a
  fixed-width font.
- **Mobile is in every sub-item, not a final pass.** Each one is checked at 375px and
  1280px: no sideways scrolling, controls at least 44px tall on mobile, and screenshots of
  both widths in the PR. Reason: a separate mobile pass would redo each item's work.
- **Element ids that `src/ui.js` looks up are kept.** Reason: the revamp shouldn't turn into
  a rewrite of the event wiring.
- **No method button is pressed on load.** After a click, the button for the last-applied
  technique has `aria-pressed="true"`. Reason: clicking a method applies it immediately, so
  showing one as pressed before any cut would imply it had already run.
- **The sub-items run in order and each depends on the one before it.** Reason: all three
  edit `index.html` and `src/style.css`, and running them in order avoids merge conflicts.
- **B-005 (undo) and B-007 (method options) depend on B-014.** Reason: both add controls to
  `index.html` and `src/ui.js`. Without the dependency, `/next-task` could pick them up while
  B-013 and B-014 wait on their own dependencies, and they would conflict with the revamp.

## Out of scope
- Dark mode (`prefers-color-scheme`). It's a follow-up once the tokens exist.
- Split source and result panes.
- Undo and redo (B-005) and method options UI (B-007). Both wait for B-014.
- Any change to cut-up behavior or output.

## Sub-items
- B-012 · Open help in an in-page panel instead of a separate page
- B-013 · Restyle the app with a new visual design
- B-014 · Group the toolbar and show the selected technique
