/**
 * Places a fixed popup above the bar, `gap` px over the bar's top, and
 * keeps it `edge` px inside each side of the screen. With align 'start' its
 * left edge goes at x; with 'center' its middle does. Everything is
 * measured before anything moves. A popup wider than the screen, or taller
 * than the space above the bar, is pinned to the screen's left or top edge
 * rather than pushed off it.
 */
export function placeAboveBar(popup, bar, x, { gap, edge, align = 'start' }) {
  const screenWidth = document.documentElement.clientWidth;
  const { width, height } = popup.getBoundingClientRect();
  const barTop = bar.getBoundingClientRect().top;
  const wantedLeft = align === 'center' ? x - width / 2 : x;
  const left = Math.min(Math.max(wantedLeft, edge), screenWidth - edge - width);
  popup.style.left = `${Math.max(left, 0)}px`;
  popup.style.top = `${Math.max(barTop - gap - height, 0)}px`;
}
