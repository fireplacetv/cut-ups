import { SOURCE_MENU_GAP_PX, SOURCE_MENU_EDGE_PX } from './constants.js';
import { SOURCES } from './sources.js';
import { placeAboveBar } from './popup.js';

// The check mark beside the selected source in the menu.
const CHECK_ICON = '<svg viewBox="0 0 16 16" class="source-check" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="m3 8.5 3 3 7-7"/></svg>';

/**
 * The Random button's source menu (#118), a menu button pattern: the
 * chevron opens a menu of every source in SOURCES, one menuitemradio each,
 * with focus on the selected one. Arrow keys, Home and End move between
 * them. Choosing one closes the menu, moves focus to `anchor`, the button
 * that inserts from the chosen source, and calls onChoose(id). Escape and
 * Tab close it and return focus to the chevron (Tab then moves on from
 * there), and a press outside it or a second click on the chevron just
 * closes it.
 *
 * The menu sits outside the bar, fixed above it over `anchor`, because the
 * bar scrolls sideways and would clip anything inside it.
 * @returns {{showSelected: (id: string) => void}}
 */
export function initializeSourceMenu({ menu, chevron, anchor, bar, onOpen, onChoose }) {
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
      close();
      anchor.focus();
      onChoose(source.id);
    });
    menu.append(item);
    return item;
  });

  const isOpen = () => !menu.hidden;

  // Above the bar, its left edge at the anchor's, kept inside the screen.
  function place() {
    placeAboveBar(menu, bar, anchor.getBoundingClientRect().left, {
      gap: SOURCE_MENU_GAP_PX,
      edge: SOURCE_MENU_EDGE_PX,
    });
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
