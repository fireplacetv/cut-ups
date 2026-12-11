import { cutUp, smartWrap, cleanWhitespace } from './cutup.js';
import { DEFAULT_LINE_WIDTH, WIDTH_SLIDER_MIN, WIDTH_SLIDER_MAX, WIDTH_SLIDER_STEP, DEFAULT_INPUT_TEXT, HELP_CONTENT_URL } from './constants.js';
import { getSelectedMethod, setSelectedMethod, getSelectedWidth, setSelectedWidth } from './state.js';
import { fetchRandomWikipediaText } from './wikipedia.js';
import { buildExportPayload } from './export.js';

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
  const wrapButton = document.getElementById('wrapButton');
  const cleanWhitespaceButton = document.getElementById('cleanWhitespaceButton');
  const downloadButton = document.getElementById('downloadButton');
  const wikipediaButton = document.getElementById('wikipediaButton');
  const wikipediaStatus = document.getElementById('wikipediaStatus');
  const helpToggle = document.getElementById('helpToggle');
  const helpDialog = document.getElementById('helpDialog');
  const helpContent = helpDialog.querySelector('.help-content');

  // Initialize state
  const initialWidth = getSelectedWidth();

  // Set slider to initial width
  widthSlider.value = initialWidth;
  widthValue.textContent = initialWidth;

  // Preload sample text so first-time users have something to cut up.
  if (!inputEl.value) {
    inputEl.value = DEFAULT_INPUT_TEXT;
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
      const result = cutUp(text, getSelectedMethod(), { lineWidth: getSelectedWidth() });
      inputEl.value = result;
    } catch (error) {
      console.error('Cut-up error:', error.message);
    }
  }

  // Word-wraps the input textarea to the currently selected width, in place.
  function performWrap() {
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    inputEl.value = smartWrap(text, getSelectedWidth());
  }

  // Cleans up sparse/ragged whitespace (e.g. after quadrant or shuffle
  // methods) in the input textarea, in place.
  function performCleanWhitespace() {
    const text = inputEl.value;
    if (!text.trim()) {
      return;
    }

    inputEl.value = cleanWhitespace(text, getSelectedWidth());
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

  // Fetches a random Wikipedia article, picks a random section (lead or a
  // heading), and replaces the input textarea with it as fresh cut-up
  // source material. Entirely client-side via Wikipedia's public API.
  async function performInsertWikipedia() {
    wikipediaButton.disabled = true;
    wikipediaStatus.textContent = 'Loading random article…';

    try {
      const { text } = await fetchRandomWikipediaText();
      inputEl.value = text;
      wikipediaStatus.textContent = '';
    } catch (error) {
      console.error('Wikipedia fetch error:', error.message);
      wikipediaStatus.textContent = 'Could not load a Wikipedia article. Try again.';
    } finally {
      wikipediaButton.disabled = false;
    }
  }

  // Help content is fetched on first open and then stays in the dialog. A
  // failed fetch is not cached, so the next open retries. The dialog opens
  // only after the content (or the error message) is in place.
  let helpLoaded = false;
  let helpRequest = null;

  async function performOpenHelp() {
    if (!helpLoaded) {
      helpRequest ??= fetch(HELP_CONTENT_URL).then(response => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return response.text();
      });

      try {
        helpContent.innerHTML = await helpRequest;
        helpLoaded = true;
      } catch (error) {
        helpRequest = null;
        console.error('Help content fetch error:', error.message);
        helpContent.textContent = "Help couldn't be loaded.";
      }
    }

    // Checked after the await: a double click queues two opens, and
    // showModal() throws on a dialog that is already open.
    if (!helpDialog.open) {
      helpDialog.showModal();
    }
  }

  methodButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const method = btn.dataset.method;
      setSelectedMethod(method);
      performCutUp();
    });
  });

  widthSlider.addEventListener('input', () => {
    const width = parseInt(widthSlider.value);
    setSelectedWidth(width);
    widthValue.textContent = width;
  });

  wrapButton.addEventListener('click', performWrap);
  cleanWhitespaceButton.addEventListener('click', performCleanWhitespace);
  downloadButton.addEventListener('click', performDownload);
  wikipediaButton.addEventListener('click', performInsertWikipedia);

  helpToggle.addEventListener('click', performOpenHelp);
  // 'close' fires for both the Close button and Esc. Focus is returned
  // explicitly because not every browser restores it to the opener.
  helpDialog.addEventListener('close', () => helpToggle.focus());
}
