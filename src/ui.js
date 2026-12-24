import { planCutUp, reversePlan, smartWrap, wrapLongLines } from './cutup.js';
import { DEFAULT_LINE_WIDTH, WIDTH_SLIDER_MIN, WIDTH_SLIDER_MAX, WIDTH_SLIDER_STEP, WIDTH_BUTTON_STEP, DEFAULT_INPUT_TEXT, COPY_STATUS_CLEAR_MS, SOURCE_STATUS_CLEAR_MS, TOOLTIP_HOVER_DELAY_MS, TOOLTIP_LONG_PRESS_MS, TOOLTIP_GAP_PX, TOOLTIP_EDGE_PX, SOURCE_MENU_GAP_PX, SOURCE_MENU_EDGE_PX } from './constants.js';
import { getSelectedMethod, setSelectedMethod, getSelectedWidth, setSelectedWidth, getSelectedSource, setSelectedSource } from './state.js';
import { appendSourceText } from './wikipedia.js';
import { SOURCES, findSource } from './sources.js';
import { buildExportPayload } from './export.js';
import { createHistory, record, undo, redo } from './history.js';
import { playCutAnimation } from './cutAnimation.js';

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

  // Choosing a source selects it and inserts from it at once (epic #117).
  const sourceMenu = initializeSourceMenu({
    menu: document.getElementById('sourceMenu'),
    chevron: sourceMenuButton,
    anchor: sourceButton,
    bar: controlBar,
    onOpen: bar.hideTooltip,
    onChoose: async id => {
      setSelectedSource(id);
      showSelectedSource();
      await performInsertFromSource();
      // The menu returns focus to the chevron, which loses it while disabled
      // for the fetch, so give it back unless something else has taken it.
      if (document.activeElement === document.body) {
        sourceMenuButton.focus();
      }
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

// The check mark beside the selected source in the menu.
const CHECK_ICON = '<svg viewBox="0 0 16 16" class="source-check" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="m3 8.5 3 3 7-7"/></svg>';

/**
 * The Random button's source menu (#118), a menu button pattern: the
 * chevron opens a menu of every source in SOURCES, one menuitemradio each,
 * with focus on the selected one. Arrow keys, Home and End move between
 * them. Choosing one closes the menu and calls onChoose(id). Escape and Tab
 * close it and return focus to the chevron (Tab then moves on from there),
 * and a press outside it or a second click on the chevron just closes it.
 *
 * The menu sits outside the bar, fixed above it over `anchor`, because the
 * bar scrolls sideways and would clip anything inside it.
 * @returns {{showSelected: (id: string) => void}}
 */
function initializeSourceMenu({ menu, chevron, anchor, bar, onOpen, onChoose }) {
  const scroller = bar.querySelector('.controls-panel');
  const items = SOURCES.map(source => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'source-menu-item';
    item.setAttribute('role', 'menuitemradio');
    item.tabIndex = -1;
    item.dataset.source = source.id;
    item.innerHTML = CHECK_ICON;
    item.append(source.name);
    item.addEventListener('click', () => {
      close({ focusChevron: true });
      onChoose(source.id);
    });
    menu.append(item);
    return item;
  });

  const isOpen = () => !menu.hidden;

  // Above the bar, its left edge at the anchor's, kept inside the screen.
  function place() {
    const screenWidth = document.documentElement.clientWidth;
    const { width, height } = menu.getBoundingClientRect();
    const left = Math.min(Math.max(anchor.getBoundingClientRect().left, SOURCE_MENU_EDGE_PX), screenWidth - SOURCE_MENU_EDGE_PX - width);
    menu.style.left = `${Math.max(left, 0)}px`;
    menu.style.top = `${Math.max(bar.getBoundingClientRect().top - SOURCE_MENU_GAP_PX - height, 0)}px`;
  }

  function open() {
    onOpen();
    menu.hidden = false;
    chevron.setAttribute('aria-expanded', 'true');
    place();
    (items.find(item => item.getAttribute('aria-checked') === 'true') ?? items[0]).focus();
  }

  function close({ focusChevron = false } = {}) {
    if (!isOpen()) {
      return;
    }
    menu.hidden = true;
    chevron.setAttribute('aria-expanded', 'false');
    if (focusChevron) {
      chevron.focus();
    }
  }

  chevron.addEventListener('click', () => (isOpen() ? close() : open()));
  chevron.addEventListener('keydown', event => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !isOpen()) {
      event.preventDefault();
      open();
    }
  });

  menu.addEventListener('keydown', event => {
    const index = items.indexOf(document.activeElement);
    const moveTo = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (moveTo !== undefined) {
      event.preventDefault();
      items[moveTo].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close({ focusChevron: true });
    } else if (event.key === 'Tab') {
      // Not prevented: Tab goes on from the chevron, as if the menu weren't there.
      close({ focusChevron: true });
    }
  });

  // A press anywhere but the menu and the chevron (whose own click toggles it).
  document.addEventListener('pointerdown', event => {
    if (isOpen() && !menu.contains(event.target) && !chevron.contains(event.target)) {
      close();
    }
  }, true);
  menu.addEventListener('focusout', event => {
    if (isOpen() && !menu.contains(event.relatedTarget) && event.relatedTarget !== chevron) {
      close();
    }
  });
  scroller.addEventListener('scroll', () => isOpen() && place(), { passive: true });
  window.addEventListener('resize', () => close());

  return {
    showSelected(id) {
      items.forEach(item => item.setAttribute('aria-checked', String(item.dataset.source === id)));
    },
  };
}

/**
 * The bar's own behavior, apart from what its controls do: edge fades where
 * it scrolls sideways, keyboard focus scrolled into view, and one tooltip
 * with each control's full name, which for the techniques and Clear goes on
 * to a line that says more (#85).
 *
 * The tooltip shows on mouse hover, on keyboard focus, and on a touch held
 * for TOOLTIP_LONG_PRESS_MS, which then doesn't press the control. Phones
 * have no hover and iOS ignores `title`, hence a tooltip of our own. Hidden
 * on mouse leave, blur, Esc and the end of the touch.
 */
function initializeBar(bar, tooltip) {
  const scroller = bar.querySelector('.controls-panel');
  let owner = null;
  let hoverTimer;
  let pressTimer;
  let pressing = false;
  // Set once a long press has shown the tooltip, so the click that can
  // follow the press doesn't press the control.
  let swallowClick = false;

  tooltip.style.setProperty('--tooltip-edge', `${TOOLTIP_EDGE_PX}px`);

  // Where the bar doesn't fit it scrolls sideways; style.css fades each edge
  // that has more controls past it. Where it fits, neither class is set.
  function updateFades() {
    const hidden = scroller.scrollWidth - scroller.clientWidth;
    bar.classList.toggle('fade-start', scroller.scrollLeft > 1);
    bar.classList.toggle('fade-end', hidden - scroller.scrollLeft > 1);
  }

  // The bar control an event is about, if any.
  function controlOf(target) {
    return target instanceof Element ? target.closest('button, input') : null;
  }

  // data-tooltip where there is one: a technique's name and what it does, or
  // Clear's undo hint, after a line break. Otherwise the aria-label, or for
  // the slider its <label>.
  function nameOf(control) {
    return control.dataset.tooltip ?? control.getAttribute('aria-label') ?? control.labels[0]?.textContent.trim() ?? '';
  }

  // Above the bar, centered over the part of the control that is on screen,
  // and kept inside the screen. Everything is measured before anything moves.
  function place() {
    const screenWidth = document.documentElement.clientWidth;
    const target = owner.getBoundingClientRect();
    const { width, height } = tooltip.getBoundingClientRect();
    const barTop = bar.getBoundingClientRect().top;
    const center = (Math.max(target.left, 0) + Math.min(target.right, screenWidth)) / 2;
    const left = Math.min(Math.max(center - width / 2, TOOLTIP_EDGE_PX), screenWidth - TOOLTIP_EDGE_PX - width);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${barTop - TOOLTIP_GAP_PX - height}px`;
  }

  function show(control) {
    clearTimeout(hoverTimer);
    owner = control;
    tooltip.textContent = nameOf(control);
    tooltip.hidden = false;
    place();
  }

  function hide() {
    clearTimeout(hoverTimer);
    owner = null;
    tooltip.hidden = true;
  }

  function hideFor(control) {
    if (owner === control) {
      hide();
    }
  }

  function endPress() {
    clearTimeout(pressTimer);
    pressing = false;
  }

  // Only a mouse hovers; touch and pen fire these too. Moving between a
  // control's icon and its name stays inside the control, so it is ignored.
  bar.addEventListener('pointerover', event => {
    const control = controlOf(event.target);
    if (event.pointerType === 'mouse' && control && !control.contains(event.relatedTarget)) {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => show(control), TOOLTIP_HOVER_DELAY_MS);
    }
  });
  bar.addEventListener('pointerout', event => {
    const control = controlOf(event.target);
    if (event.pointerType === 'mouse' && control && !control.contains(event.relatedTarget)) {
      clearTimeout(hoverTimer);
      hideFor(control);
    }
  });

  // Browsers leave a control that Tab reaches half cut off at the bar's
  // edge, so keyboard focus scrolls it fully into view and names it. A tap
  // focuses the control too, and does neither, so the bar doesn't jump
  // under the finger.
  bar.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) {
      event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      show(event.target);
    }
  });
  bar.addEventListener('focusout', event => hideFor(event.target));

  bar.addEventListener('pointerdown', event => {
    const control = controlOf(event.target);
    if (!control) {
      return;
    }
    swallowClick = false;
    if (event.pointerType !== 'touch') {
      return;
    }
    endPress();
    pressing = true;
    pressTimer = setTimeout(() => {
      swallowClick = true;
      show(control);
    }, TOOLTIP_LONG_PRESS_MS);
  });
  // A finger that starts scrolling the bar cancels the press.
  for (const type of ['pointerup', 'pointercancel']) {
    bar.addEventListener(type, event => {
      const control = controlOf(event.target);
      if (control && event.pointerType === 'touch') {
        endPress();
        hideFor(control);
      }
    });
  }

  // Capture phase, so this runs before the control's own click handler.
  bar.addEventListener('click', event => {
    if (swallowClick) {
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  // A held touch can also open the browser's context menu.
  bar.addEventListener('contextmenu', event => {
    if (pressing || swallowClick) {
      event.preventDefault();
    }
  });

  // Esc only hides the tooltip. It doesn't stop the event, so Esc still
  // closes the Help dialog. A key press also ends any long press, so Enter
  // or Space after one presses the control as usual.
  document.addEventListener('keydown', event => {
    swallowClick = false;
    if (event.key === 'Escape') {
      hide();
    }
  });

  // Tab scrolls the bar to bring a control into view, so the tooltip follows.
  function onScrollOrResize() {
    updateFades();
    if (owner) {
      place();
    }
  }
  scroller.addEventListener('scroll', onScrollOrResize, { passive: true });
  window.addEventListener('resize', onScrollOrResize);
  updateFades();

  return { hideTooltip: hide };
}
