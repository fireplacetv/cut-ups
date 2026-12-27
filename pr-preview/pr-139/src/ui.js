import { planCutUp, reversePlan, smartWrap, wrapLongLines } from './cutup.js';
import { DEFAULT_LINE_WIDTH, WIDTH_SLIDER_MIN, WIDTH_SLIDER_MAX, WIDTH_SLIDER_STEP, WIDTH_BUTTON_STEP, DEFAULT_INPUT_TEXT, COPY_STATUS_CLEAR_MS, SOURCE_STATUS_CLEAR_MS } from './constants.js';
import { getSelectedMethod, setSelectedMethod, getSelectedWidth, setSelectedWidth, getSelectedSource, setSelectedSource } from './state.js';
import { appendSourceText } from './sourceText.js';
import { findSource } from './sources.js';
import { buildExportPayload } from './export.js';
import { createHistory, record, undo, redo } from './history.js';
import { playCutAnimation } from './cutAnimation.js';
import { initializeBar } from './bar.js';
import { initializeSourceMenu } from './sourceMenu.js';

/**
 * Wires up all DOM event listeners for the cut-up UI: method buttons,
 * the width slider, and the wrap button. Reads/writes selection state via
 * state.js and delegates the actual text transforms to cutup.js. Call once
 * on page load.
 */
export function initializeUI() {
  const inputEl = document.getElementById('input');
  const methodButtons = document.querySelectorAll('.btn-method');
  const widthSlider = document.getElementById('widthSlider');
  const widthValue = document.getElementById('widthValue');
  const widthNarrower = document.getElementById('widthNarrower');
  const widthWider = document.getElementById('widthWider');
  const controlBar = document.querySelector('.control-bar');
  const wrapButton = document.getElementById('wrapButton');
  const undoButton = document.getElementById('undoButton');
  const redoButton = document.getElementById('redoButton');
  const copyButton = document.getElementById('copyButton');
  const clearButton = document.getElementById('clearButton');
  const copyStatus = createStatus(document.getElementById('copyStatus'), COPY_STATUS_CLEAR_MS);
  const downloadButton = document.getElementById('downloadButton');
  const sourceButton = document.getElementById('sourceButton');
  const sourceMenuButton = document.getElementById('sourceMenuButton');
  const sourceStatus = createStatus(document.getElementById('sourceStatus'), SOURCE_STATUS_CLEAR_MS);
  const helpToggle = document.getElementById('helpToggle');
  const barHelpButton = document.getElementById('barHelpButton');
  const helpDialog = document.getElementById('helpDialog');
  const barTooltip = document.getElementById('barTooltip');

  // The slider is the one source of the line width; -/+ step it.
  widthSlider.min = WIDTH_SLIDER_MIN;
  widthSlider.max = WIDTH_SLIDER_MAX;
  widthSlider.step = WIDTH_SLIDER_STEP;
  widthSlider.value = getSelectedWidth();
  showWidth();

  // Preload sample text so first-time users have something to cut up,
  // wrapped so Fold-In and Line Shuffle have lines to cut. Not an Undo step.
  if (!inputEl.value) {
    inputEl.value = wrapLongLines(DEFAULT_INPUT_TEXT, getSelectedWidth());
  }

  // Typing is not recorded step by step; typed edits are simply part of the
  // text the next control records.
  let history = createHistory();

  // The cut now playing over the text, if any (#82). It only draws, so it
  // can be ended at any moment without touching the text.
  let cutAnimation = null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function skipCutAnimation() {
    cutAnimation?.skip();
    cutAnimation = null;
  }

  function updateHistoryButtons() {
    undoButton.disabled = history.undo.length === 0;
    redoButton.disabled = history.redo.length === 0;
  }

  // Every control that rewrites the textarea goes through here, so the text
  // from just before the change can be undone. No change, no record. A cut
  // passes `{ plan }` as the animation, so Undo and Redo can play it (#96);
  // every other change records none.
  function setInputText(newText, animation = null) {
    skipCutAnimation();
    if (newText === inputEl.value) {
      return;
    }
    history = record(history, inputEl.value, animation);
    inputEl.value = newText;
    updateHistoryButtons();
  }

  // Plays a plan over the textarea, which must already hold plan.after. A
  // plan that leaves the text as it was (Fold-In on 2 or 3 lines) has
  // nothing to show, and reduced motion means no animation at all.
  function playCut(plan) {
    if (plan.pieces.length > 0 && plan.after !== plan.before && !reducedMotion.matches) {
      cutAnimation = playCutAnimation(inputEl, plan);
    }
  }

  // What Undo or Redo plays (#96): the cut backwards for Undo, forwards for
  // Redo, but only while the text shown is where that cut left it and the
  // text restored is where the cut started (Undo) or ended (Redo). After
  // typing, or for a step that was not a cut, the text just changes.
  function replayFor(step, shownText, direction) {
    const plan = step.animation?.plan;
    if (!plan) {
      return null;
    }
    if (direction === 'undo') {
      return shownText === plan.after && step.text === plan.input ? reversePlan(plan) : null;
    }
    return shownText === plan.input && step.text === plan.after ? plan : null;
  }

  // Shared by Undo and Redo. The restored text was not produced by the
  // last-pressed technique, so the selected-technique style is cleared. As
  // for a cut, the text changes first and the animation only draws over it.
  function restoreFrom(step, direction) {
    skipCutAnimation();
    if (!step) {
      return;
    }
    const replay = replayFor(step, inputEl.value, direction);
    history = step.history;
    inputEl.value = step.text;
    updateHistoryButtons();
    methodButtons.forEach(btn => btn.setAttribute('aria-pressed', 'false'));
    // Logged, not thrown, as in performCutUp(): the text is already right.
    try {
      if (replay) {
        playCut(replay);
      }
    } catch (error) {
      console.error('Cut animation error:', error.message);
    }
  }

  // Applies the currently selected method to the input textarea in place,
  // then plays the cut over it (#82): the text and Undo change first, so
  // the animation can be skipped or interrupted at any point. Errors are
  // logged rather than thrown so a bad transform doesn't leave the UI's
  // event handlers in a broken state.
  function performCutUp() {
    skipCutAnimation();
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    try {
      const plan = planCutUp(text, getSelectedMethod(), { lineWidth: getSelectedWidth() });
      setInputText(plan.after, { plan });
      playCut(plan);
    } catch (error) {
      console.error('Cut-up error:', error.message);
    }
  }

  // Reflows the input textarea to the selected width and tidies its
  // whitespace (e.g. the white space a quadrant cut leaves), in place.
  function performWrap() {
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    setInputText(smartWrap(text, getSelectedWidth()));
  }

  // Copies the textarea's text without touching it or the undo history.
  // The status message clears itself; a newer copy restarts its timer.
  async function performCopy() {
    const text = inputEl.value;
    if (!text) {
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      copyStatus.show('Copied', { autoClear: true });
    } catch (error) {
      console.error('Copy error:', error.message);
      copyStatus.show('Could not copy', { autoClear: true });
    }
  }

  // Saves the input textarea's current content as a .txt file. The anchor
  // is attached to the document before clicking because Firefox ignores
  // clicks on detached anchors, and the object URL is revoked on the next
  // tick because revoking it synchronously can cancel the download in Safari.
  function performDownload() {
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    const { filename, mimeType, content } = buildExportPayload(text, new Date());
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  // Fetches text from the selected source (src/sources.js) and appends it to
  // the input textarea so several sources can be built up and cut together.
  // Entirely client-side via each source's public API. Both source controls
  // are disabled meanwhile. Only the error clears itself: "Loading" stays up
  // however slow the request.
  async function performInsertFromSource() {
    const source = findSource(getSelectedSource());
    skipCutAnimation();
    setSourceControlsDisabled(true);
    sourceStatus.show(source.loadingText);

    try {
      const { text } = await source.fetchText();
      // Wrapped before the one setInputText(), so a single Undo removes the insert.
      setInputText(appendSourceText(inputEl.value, wrapLongLines(text, getSelectedWidth())));
      inputEl.scrollTop = inputEl.scrollHeight;
      sourceStatus.clear();
    } catch (error) {
      console.error(`${source.name} fetch error:`, error.message);
      sourceStatus.show(source.errorText, { autoClear: true });
    } finally {
      setSourceControlsDisabled(false);
    }
  }

  function setSourceControlsDisabled(disabled) {
    sourceButton.disabled = disabled;
    sourceMenuButton.disabled = disabled;
  }

  // The Random button reads "Random <name>" for the selected source, as its
  // label and its aria-label, which its tooltip shows.
  function showSelectedSource() {
    const source = findSource(getSelectedSource());
    const label = `Random ${source.name}`;
    sourceButton.querySelector('.btn-label').textContent = label;
    sourceButton.setAttribute('aria-label', label);
    sourceMenu.showSelected(source.id);
  }

  methodButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const method = btn.dataset.method;
      setSelectedMethod(method);
      performCutUp();
      // Shows the last-applied technique. Nothing is pressed on load, since
      // clicking a method applies it immediately.
      methodButtons.forEach(other => other.setAttribute('aria-pressed', String(other === btn)));
    });
  });

  // Takes the width from the slider. The narrow bar's -/+ buttons, which
  // stand in for the hidden slider, are disabled at its ends.
  function showWidth() {
    const width = Number(widthSlider.value);
    setSelectedWidth(width);
    widthValue.textContent = width;
    widthNarrower.disabled = width <= Number(widthSlider.min);
    widthWider.disabled = width >= Number(widthSlider.max);
  }

  widthSlider.addEventListener('input', showWidth);

  // -/+ step the slider and run its input handler, so they do exactly what
  // moving it does. stepUp/stepDown stop at the slider's min and max.
  function stepWidth(direction) {
    const steps = WIDTH_BUTTON_STEP / Number(widthSlider.step);
    if (direction < 0) {
      widthSlider.stepDown(steps);
    } else {
      widthSlider.stepUp(steps);
    }
    widthSlider.dispatchEvent(new Event('input'));
  }

  widthNarrower.addEventListener('click', () => stepWidth(-1));
  widthWider.addEventListener('click', () => stepWidth(1));

  // Pasted text is wrapped to the line width as it goes in. Like typing, a
  // paste is not an Undo step, and the text already there is not rewrapped.
  inputEl.addEventListener('paste', event => {
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) {
      return;
    }
    event.preventDefault();
    inputEl.setRangeText(wrapLongLines(pasted, getSelectedWidth()), inputEl.selectionStart, inputEl.selectionEnd, 'end');
  });

  // Reaching for the text or Esc ends a cut that is playing. The layer lets
  // pointers through, so a press on it reaches the textarea. A new width for
  // the text ends it too, from inside cutAnimation.js.
  inputEl.addEventListener('pointerdown', skipCutAnimation);
  inputEl.addEventListener('focus', skipCutAnimation);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      skipCutAnimation();
    }
  });

  wrapButton.addEventListener('click', performWrap);
  undoButton.addEventListener('click', () => restoreFrom(undo(history, inputEl.value), 'undo'));
  redoButton.addEventListener('click', () => restoreFrom(redo(history, inputEl.value), 'redo'));
  copyButton.addEventListener('click', performCopy);
  // setInputText records the old text so Undo restores it, and skips
  // already-empty text so no history is recorded.
  clearButton.addEventListener('click', () => setInputText(''));
  downloadButton.addEventListener('click', performDownload);
  sourceButton.addEventListener('click', performInsertFromSource);

  const bar = initializeBar(controlBar, barTooltip);

  // Choosing a source only selects it; #sourceButton then inserts from it.
  const sourceMenu = initializeSourceMenu({
    menu: document.getElementById('sourceMenu'),
    chevron: sourceMenuButton,
    anchor: sourceButton,
    bar: controlBar,
    onOpen: bar.hideTooltip,
    onChoose: id => {
      setSelectedSource(id);
      showSelectedSource();
    },
  });
  showSelectedSource();

  // Help is in the header, or on short screens in the bar (#91); only one
  // of them shows at a time.
  let helpOpener = helpToggle;
  for (const opener of [helpToggle, barHelpButton]) {
    opener.addEventListener('click', () => {
      helpOpener = opener;
      helpDialog.showModal();
    });
  }
  // 'close' fires for both the Close button and Esc. Focus is returned
  // explicitly because not every browser restores it to the opener.
  helpDialog.addEventListener('close', () => helpOpener.focus());
}

/**
 * A status line whose message can clear itself after clearMs. Any new
 * message cancels the pending clear, so an old timer can't wipe it.
 */
function createStatus(el, clearMs) {
  let timer;
  return {
    show(text, { autoClear = false } = {}) {
      clearTimeout(timer);
      el.textContent = text;
      if (autoClear) {
        timer = setTimeout(() => { el.textContent = ''; }, clearMs);
      }
    },
    clear() {
      clearTimeout(timer);
      el.textContent = '';
    },
  };
}
