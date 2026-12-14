import { cutUp, smartWrap } from './cutup.js';
import { DEFAULT_LINE_WIDTH, WIDTH_SLIDER_MIN, WIDTH_SLIDER_MAX, WIDTH_SLIDER_STEP, WIDTH_BUTTON_STEP, DEFAULT_INPUT_TEXT, COPY_STATUS_CLEAR_MS, WIKIPEDIA_STATUS_CLEAR_MS } from './constants.js';
import { getSelectedMethod, setSelectedMethod, getSelectedWidth, setSelectedWidth } from './state.js';
import { fetchRandomWikipediaText, appendSourceText } from './wikipedia.js';
import { buildExportPayload } from './export.js';
import { createHistory, record, undo, redo } from './history.js';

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
  const controlsPanel = document.querySelector('.controls-panel');
  const wrapButton = document.getElementById('wrapButton');
  const undoButton = document.getElementById('undoButton');
  const redoButton = document.getElementById('redoButton');
  const copyButton = document.getElementById('copyButton');
  const clearButton = document.getElementById('clearButton');
  const copyStatus = document.getElementById('copyStatus');
  const downloadButton = document.getElementById('downloadButton');
  const wikipediaButton = document.getElementById('wikipediaButton');
  const wikipediaStatus = document.getElementById('wikipediaStatus');
  const helpToggle = document.getElementById('helpToggle');
  const helpDialog = document.getElementById('helpDialog');

  // Initialize state
  const initialWidth = getSelectedWidth();

  // Set slider to initial width
  widthSlider.value = initialWidth;
  widthValue.textContent = initialWidth;
  updateWidthButtons(initialWidth);

  // Preload sample text so first-time users have something to cut up.
  if (!inputEl.value) {
    inputEl.value = DEFAULT_INPUT_TEXT;
  }

  // Typing is not recorded step by step; typed edits are simply part of the
  // text the next control records.
  let history = createHistory();

  function updateHistoryButtons() {
    undoButton.disabled = history.undo.length === 0;
    redoButton.disabled = history.redo.length === 0;
  }

  // Every control that rewrites the textarea goes through here, so the text
  // from just before the change can be undone. No change, no record.
  function setInputText(newText) {
    if (newText === inputEl.value) {
      return;
    }
    history = record(history, inputEl.value);
    inputEl.value = newText;
    updateHistoryButtons();
  }

  // Shared by Undo and Redo. The restored text was not produced by the
  // last-pressed technique, so the selected-technique style is cleared.
  function restoreFrom(step) {
    if (!step) {
      return;
    }
    history = step.history;
    inputEl.value = step.text;
    updateHistoryButtons();
    methodButtons.forEach(btn => btn.setAttribute('aria-pressed', 'false'));
  }

  // Applies the currently selected method to the input textarea in place.
  // Errors are logged rather than thrown so a bad transform doesn't leave
  // the UI's event handlers in a broken state.
  function performCutUp() {
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    try {
      setInputText(cutUp(text, getSelectedMethod(), { lineWidth: getSelectedWidth() }));
    } catch (error) {
      console.error('Cut-up error:', error.message);
    }
  }

  // Reflows the input textarea to the selected width and tidies its
  // whitespace (e.g. after a quadrant cut), in place.
  function performWrap() {
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    setInputText(smartWrap(text, getSelectedWidth()));
  }

  // Copies the textarea's text without touching it or the undo history.
  // The status message clears itself; a newer copy restarts its timer.
  let copyStatusTimer;
  async function performCopy() {
    const text = inputEl.value;
    if (!text) {
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      copyStatus.textContent = 'Copied';
    } catch (error) {
      console.error('Copy error:', error.message);
      copyStatus.textContent = 'Could not copy';
    }
    clearTimeout(copyStatusTimer);
    copyStatusTimer = setTimeout(() => { copyStatus.textContent = ''; }, COPY_STATUS_CLEAR_MS);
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

  // Fetches a random Wikipedia article, takes whole sections from a random
  // starting point until there are at least WIKIPEDIA_MIN_WORDS words, and
  // appends them to the input textarea so several sources can be
  // built up and cut together. Entirely client-side via Wikipedia's public API.
  // The error clears itself; a new click cancels that so it can't wipe the new message.
  let wikipediaStatusTimer;
  async function performInsertWikipedia() {
    clearTimeout(wikipediaStatusTimer);
    wikipediaButton.disabled = true;
    wikipediaStatus.textContent = 'Loading random article…';

    try {
      const { text } = await fetchRandomWikipediaText();
      setInputText(appendSourceText(inputEl.value, text));
      inputEl.scrollTop = inputEl.scrollHeight;
      wikipediaStatus.textContent = '';
    } catch (error) {
      console.error('Wikipedia fetch error:', error.message);
      wikipediaStatus.textContent = 'Could not load a Wikipedia article. Try again.';
      wikipediaStatusTimer = setTimeout(() => { wikipediaStatus.textContent = ''; }, WIKIPEDIA_STATUS_CLEAR_MS);
    } finally {
      wikipediaButton.disabled = false;
    }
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

  // The phone layout's -/+ buttons, which stand in for the hidden slider.
  function updateWidthButtons(width) {
    widthNarrower.disabled = width <= WIDTH_SLIDER_MIN;
    widthWider.disabled = width >= WIDTH_SLIDER_MAX;
  }

  widthSlider.addEventListener('input', () => {
    const width = parseInt(widthSlider.value);
    setSelectedWidth(width);
    widthValue.textContent = width;
    updateWidthButtons(width);
  });

  // The slider stays the one source of the width: -/+ step it and run its
  // input handler, so they do exactly what moving it does. The range input
  // clamps the value to its min and max.
  function stepWidth(direction) {
    widthSlider.value = parseInt(widthSlider.value) + direction * WIDTH_BUTTON_STEP;
    widthSlider.dispatchEvent(new Event('input'));
  }

  widthNarrower.addEventListener('click', () => stepWidth(-1));
  widthWider.addEventListener('click', () => stepWidth(1));

  wrapButton.addEventListener('click', performWrap);
  undoButton.addEventListener('click', () => restoreFrom(undo(history, inputEl.value)));
  redoButton.addEventListener('click', () => restoreFrom(redo(history, inputEl.value)));
  copyButton.addEventListener('click', performCopy);
  // setInputText records the old text so Undo restores it, and skips
  // already-empty text so no history is recorded.
  clearButton.addEventListener('click', () => setInputText(''));
  downloadButton.addEventListener('click', performDownload);
  wikipediaButton.addEventListener('click', performInsertWikipedia);

  // On phones the controls are a strip that scrolls sideways; style.css
  // fades each edge that has more controls past it. Elsewhere the panel
  // doesn't scroll, so neither class is set.
  function updateStripFades() {
    const hidden = controlsPanel.scrollWidth - controlsPanel.clientWidth;
    controlsPanel.classList.toggle('fade-start', controlsPanel.scrollLeft > 1);
    controlsPanel.classList.toggle('fade-end', hidden - controlsPanel.scrollLeft > 1);
  }

  controlsPanel.addEventListener('scroll', updateStripFades, { passive: true });
  window.addEventListener('resize', updateStripFades);
  updateStripFades();

  // Browsers leave a control that Tab reaches half cut off at the strip's
  // edge, so keyboard focus scrolls it fully into view. A tap doesn't, so the
  // strip doesn't jump under the finger.
  controlsPanel.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) {
      event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });

  helpToggle.addEventListener('click', () => helpDialog.showModal());
  // 'close' fires for both the Close button and Esc. Focus is returned
  // explicitly because not every browser restores it to the opener.
  helpDialog.addEventListener('close', () => helpToggle.focus());
}
