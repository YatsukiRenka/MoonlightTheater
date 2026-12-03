const MAX_SWIPE_DURATION = 800;
const MIN_SWIPE_DISTANCE = 64;
const MIN_HORIZONTAL_RATIO = 1.5;

const textInputTypes = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

export function isExcludedSwipeStartTarget({
  textField = false,
  textarea = false,
  slider = false,
  maskPainter = false,
  horizontallyScrollable = false,
  openMenuOrPopover = false,
  textSelected = false,
} = {}) {
  return textField || textarea || slider || maskPainter || horizontallyScrollable
    || openMenuOrPopover || textSelected;
}

export function shouldSwipeBack({
  pointerType,
  direction,
  distance,
  horizontalRatio,
  duration,
  viewWidth,
  startTarget,
}) {
  const threshold = Math.min(MIN_SWIPE_DISTANCE, viewWidth * .18);
  if (pointerType !== 'touch' || direction !== 'right' || isExcludedSwipeStartTarget(startTarget)) return false;
  if (!Number.isFinite(viewWidth) || viewWidth <= 0 || !Number.isFinite(distance) || distance < threshold) return false;
  return horizontalRatio >= MIN_HORIZONTAL_RATIO
    && Number.isFinite(duration)
    && duration >= 0
    && duration <= MAX_SWIPE_DURATION;
}

function isOpenPopover(element) {
  if (!element.matches) return false;
  try {
    return element.matches(':popover-open');
  } catch {
    return false;
  }
}

function startTargetDetails(event, root, document) {
  const details = {
    textField: false,
    textarea: false,
    slider: false,
    maskPainter: false,
    horizontallyScrollable: false,
    openMenuOrPopover: false,
    textSelected: document.getSelection?.()?.isCollapsed === false,
  };
  const path = event.composedPath?.() ?? [];
  if (!path.length) {
    for (let element = event.target; element; element = element.parentElement) {
      path.push(element);
      if (element === root) break;
    }
  }
  const view = document.defaultView;

  for (const element of path) {
    if (element?.nodeType !== 1) continue;

    // A text field blocks the swipe only while it is being edited; the prompt view is one textarea.
    const editing = element === document.activeElement;
    if (element.localName === 'input') {
      details.textField ||= editing && textInputTypes.has(String(element.type).toLowerCase());
      details.slider ||= element.type === 'range';
    }
    details.textarea ||= editing && element.localName === 'textarea';
    details.textField ||= editing && element.isContentEditable;
    details.slider ||= element.matches?.('[role="slider"], [role="separator"][aria-valuenow], [aria-valuenow][aria-valuemin][aria-valuemax]') ?? false;
    details.maskPainter ||= element.hasAttribute?.('data-mask-painter') ?? false;
    details.openMenuOrPopover ||= element.matches?.('[role="menu"], [role="listbox"], [role="tree"], [aria-haspopup][aria-expanded="true"]')
      || isOpenPopover(element);

    if (!details.horizontallyScrollable && element.scrollWidth - element.clientWidth > 2) {
      const overflowX = view?.getComputedStyle?.(element)?.overflowX;
      details.horizontallyScrollable = overflowX === 'auto' || overflowX === 'scroll';
    }

    if (element === root) break;
  }
  return details;
}

function hasSelectedText(document) {
  return document.getSelection?.()?.isCollapsed === false;
}

export function mountSwipeBack({element, isEnabled = () => true, onSwipeBack}) {
  const document = element?.ownerDocument;
  if (!element || !document || typeof onSwipeBack !== 'function') {
    throw new TypeError('Swipe back requires an element and a callback.');
  }

  let activeTouch;

  const onTouchStart = event => {
    activeTouch = null;
    if (event.touches.length !== 1 || !isEnabled()) return;

    const touch = event.touches[0];
    activeTouch = {
      identifier: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: event.timeStamp,
      startTarget: startTargetDetails(event, element, document),
    };
  };

  const onTouchEnd = event => {
    if (!activeTouch) return;
    const touch = Array.from(event.changedTouches).find(touch => touch.identifier === activeTouch.identifier);
    if (!touch) return;

    const start = activeTouch;
    activeTouch = null;
    const deltaX = touch.clientX - start.startX;
    const deltaY = touch.clientY - start.startY;
    const viewWidth = element.clientWidth;
    const duration = event.timeStamp - start.startTime;
    const startTarget = {
      ...start.startTarget,
      textSelected: start.startTarget.textSelected || hasSelectedText(document),
    };
    if (!isEnabled() || !shouldSwipeBack({
      pointerType: 'touch',
      direction: deltaX > 0 ? 'right' : 'left',
      distance: Math.abs(deltaX),
      horizontalRatio: Math.abs(deltaY) === 0 ? Infinity : Math.abs(deltaX) / Math.abs(deltaY),
      duration,
      viewWidth,
      startTarget,
    })) return;

    onSwipeBack(event);
  };

  const onTouchCancel = () => {
    activeTouch = null;
  };

  element.addEventListener('touchstart', onTouchStart, {passive: true});
  document.addEventListener('touchend', onTouchEnd, {passive: true});
  document.addEventListener('touchcancel', onTouchCancel, {passive: true});

  return () => {
    activeTouch = null;
    element.removeEventListener('touchstart', onTouchStart);
    document.removeEventListener('touchend', onTouchEnd);
    document.removeEventListener('touchcancel', onTouchCancel);
  };
}
