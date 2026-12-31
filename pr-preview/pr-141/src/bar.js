import { TOOLTIP_HOVER_DELAY_MS, TOOLTIP_LONG_PRESS_MS, TOOLTIP_GAP_PX, TOOLTIP_EDGE_PX } from './constants.js';
import { placeAboveBar } from './popup.js';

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
export function initializeBar(bar, tooltip) {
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
  // and kept inside the screen.
  function place() {
    const screenWidth = document.documentElement.clientWidth;
    const target = owner.getBoundingClientRect();
    const center = (Math.max(target.left, 0) + Math.min(target.right, screenWidth)) / 2;
    placeAboveBar(tooltip, bar, center, { gap: TOOLTIP_GAP_PX, edge: TOOLTIP_EDGE_PX, align: 'center' });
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
