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

    if (element.localName === 'input') {
      details.textField ||= textInputTypes.has(String(element.type).toLowerCase());
      details.slider ||= element.type === 'range';
    }
    details.textarea ||= element.localName === 'textarea';
    details.textField ||= element.isContentEditable;
    details.slider ||= element.matches?.('[role="slider"], [role="separator"][aria-valuenow], [aria-valuenow][aria-valuemin][aria-valuemax]') ?? false;
    details.maskPainter ||= element.hasAttribute?.('data-mask-painter') ?? false;
    details.openMenuOrPopover ||= element.matches?.('[role="menu"], [role="listbox"], [role="tree"], [aria-haspopup][aria-expanded="true"]')
      || isOpenPopover(element);

    if (!details.horizontallyScrollable && element.scrollWidth > element.clientWidth) {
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

  let activePointer;
  let suppressedClick;
  let clickExpiry;

  const clearClickSuppression = () => {
    suppressedClick = null;
    if (clickExpiry !== undefined) {
      clearTimeout(clickExpiry);
      clickExpiry = undefined;
    }
  };

  const onPointerDown = event => {
    activePointer = null;
    if (event.pointerType !== 'touch' || event.isPrimary === false || !isEnabled()) {
      return;
    }
    activePointer = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: event.timeStamp,
      startTarget: startTargetDetails(event, element, document),
    };
  };

  const onPointerUp = event => {
    if (!activePointer || event.pointerId !== activePointer.pointerId) return;
    const pointer = activePointer;
    activePointer = null;
    const deltaX = event.clientX - pointer.startX;
    const deltaY = event.clientY - pointer.startY;
    const viewWidth = element.clientWidth;
    const duration = event.timeStamp - pointer.startTime;
    const startTarget = {
      ...pointer.startTarget,
      textSelected: pointer.startTarget.textSelected || hasSelectedText(document),
    };
    if (!isEnabled() || !shouldSwipeBack({
      pointerType: event.pointerType,
      direction: deltaX > 0 ? 'right' : 'left',
      distance: Math.abs(deltaX),
      horizontalRatio: Math.abs(deltaY) === 0 ? Infinity : Math.abs(deltaX) / Math.abs(deltaY),
      duration,
      viewWidth,
      startTarget,
    })) return;

    clearClickSuppression();
    suppressedClick = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX,
      y: event.clientY,
    };
    clickExpiry = setTimeout(clearClickSuppression, 500);
    onSwipeBack(event);
  };

  const onPointerCancel = event => {
    if (!activePointer || event.pointerId === activePointer.pointerId) activePointer = null;
  };

  const resetOnPointerDown = () => {
    activePointer = null;
    clearClickSuppression();
  };

  const onClick = event => {
    if (!suppressedClick || event.detail === 0) return;
    if (typeof event.pointerId === 'number' && event.pointerType) {
      if (event.pointerId !== suppressedClick.pointerId || event.pointerType !== suppressedClick.pointerType) return;
    } else if (event.sourceCapabilities?.firesTouchEvents === false) {
      return;
    }
    const atReleasePoint = Math.abs(event.clientX - suppressedClick.x) <= 2
      && Math.abs(event.clientY - suppressedClick.y) <= 2;
    if (!atReleasePoint) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearClickSuppression();
  };

  element.addEventListener('pointerdown', onPointerDown, {passive: true});
  document.addEventListener('pointerdown', resetOnPointerDown, {capture: true, passive: true});
  document.addEventListener('pointerup', onPointerUp, {passive: true});
  document.addEventListener('pointercancel', onPointerCancel, {passive: true});
  document.addEventListener('click', onClick, true);

  return () => {
    activePointer = null;
    clearClickSuppression();
    element.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('pointerdown', resetOnPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp);
    document.removeEventListener('pointercancel', onPointerCancel);
    document.removeEventListener('click', onClick, true);
  };
}
