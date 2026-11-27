const activeItem = ':scope > :is([aria-current="page"], [aria-pressed="true"], [aria-selected="true"], [aria-checked="true"])';
const desktop = '(min-width: 56.25em)';

export function placeIndicator(container, {instant = false} = {}) {
  const indicator = container?.querySelector(':scope > .indicator');
  if (!indicator) return;
  const axis = container.dataset?.indicatorAxis;
  const block = axis === 'block' || (axis === 'responsive' && container.ownerDocument.defaultView.matchMedia(desktop).matches);
  const axisChanged = indicator.classList.contains('indicator--block') !== block;
  if (axisChanged) {
    indicator.classList[block ? 'add' : 'remove']('indicator--block');
    indicator.style[block ? 'width' : 'height'] = '';
  }
  const active = container.querySelector(activeItem);
  const dimension = block ? 'height' : 'width';
  const length = block ? active?.offsetHeight : active?.offsetWidth;
  if (!length) {
    indicator.style[dimension] = '0px';
    return;
  }
  const travel = !instant && !axisChanged && indicator.classList.contains('is-placed');
  if (!travel) indicator.classList.remove('is-placed');
  indicator.style[dimension] = `${length}px`;
  indicator.style.translate = block ? `0 ${active.offsetTop}px` : `${active.offsetLeft}px 0`;
  if (travel) return;
  // Commit the new geometry before restoring the transition.
  void indicator.offsetWidth;
  indicator.classList.add('is-placed');
}

export function watchIndicator(container) {
  if (!container?.querySelector(':scope > .indicator')) return;
  const settle = () => placeIndicator(container, {instant: true});
  new MutationObserver(() => placeIndicator(container))
    .observe(container, {subtree: true, attributeFilter: ['aria-current', 'aria-pressed', 'aria-selected', 'aria-checked']});
  const resize = new ResizeObserver(settle);
  resize.observe(container);
  for (const item of container.children) if (!item.classList.contains('indicator')) resize.observe(item);
  container.ownerDocument.fonts?.ready.then(settle);
  settle();
}
