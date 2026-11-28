export const IMAGE_DRAWER_WIDTH_KEY = 'moonlight-image-drawer-width';
export const IMAGE_DRAWER_MIN_WIDTH = 30;
export const IMAGE_DRAWER_MAX_WIDTH = 60;
export const IMAGE_DRAWER_DEFAULT_WIDTH = 40;

export function clampImageDrawerWidth(value) {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value.trim())
      : Number.NaN;
  if (!Number.isFinite(numeric)) return IMAGE_DRAWER_DEFAULT_WIDTH;
  return Math.round(Math.min(IMAGE_DRAWER_MAX_WIDTH, Math.max(IMAGE_DRAWER_MIN_WIDTH, numeric)) * 10) / 10;
}

export function stepImageDrawerWidth(width, key, shiftKey = false) {
  const step = shiftKey ? 5 : 2;
  if (key === 'Home') return IMAGE_DRAWER_MIN_WIDTH;
  if (key === 'End') return IMAGE_DRAWER_MAX_WIDTH;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return clampImageDrawerWidth(width + step);
  if (key === 'ArrowRight' || key === 'ArrowDown') return clampImageDrawerWidth(width - step);
  return clampImageDrawerWidth(width);
}

export function resizeImageDrawerWidth(width, startX, currentX, layoutWidth) {
  const basis = Number.isFinite(layoutWidth) && layoutWidth > 0 ? layoutWidth : 1;
  const delta = (startX - currentX) / basis * 100;
  return clampImageDrawerWidth(clampImageDrawerWidth(width) + delta);
}

export function readImageDrawerWidth(storage) {
  try {
    return clampImageDrawerWidth(storage?.getItem(IMAGE_DRAWER_WIDTH_KEY));
  } catch {
    return IMAGE_DRAWER_DEFAULT_WIDTH;
  }
}

export function writeImageDrawerWidth(width, storage) {
  const clamped = clampImageDrawerWidth(width);
  try {
    storage?.setItem(IMAGE_DRAWER_WIDTH_KEY, String(clamped));
  } catch {
    // Keep the current session usable when browser storage is unavailable.
  }
  return clamped;
}

function browserStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function canReceiveFocus(element) {
  return Boolean(element?.isConnected
    && !element.disabled
    && !element.closest('[hidden], [inert], [aria-hidden="true"]'));
}

export function initializeImageDrawer({
  drawer,
  grip,
  handle,
  stage,
  openers = [],
  storage = browserStorage(),
  translate = key => key,
  onOpen = () => {},
  onClose = () => {},
}) {
  if (!drawer || !grip || !handle) throw new TypeError('Image drawer requires drawer, grip, and handle elements.');

  const doc = drawer.ownerDocument;
  const triggers = Array.from(openers);
  let width = readImageDrawerWidth(storage);
  let opener = handle;
  let drag = null;
  let open = !drawer.hidden;

  const setWidth = (value, { persist = true } = {}) => {
    width = clampImageDrawerWidth(value);
    (stage ?? drawer).style.setProperty('--image-drawer-share', String(width / 100));
    grip.setAttribute('aria-valuenow', String(width));
    grip.setAttribute('aria-valuetext', translate('{n}%', {n: width}));
    if (persist) writeImageDrawerWidth(width, storage);
    return width;
  };

  const setTriggerState = () => {
    const label = translate(open ? '收起生图面板' : '展开生图面板');
    handle.setAttribute('aria-label', label);
    handle.title = label;
    handle.setAttribute('aria-expanded', String(open));
    for (const trigger of triggers) trigger.setAttribute('aria-expanded', String(open));
    if (stage) stage.dataset.imageDrawer = open ? 'open' : 'closed';
  };

  const refreshLanguage = () => {
    setTriggerState();
    grip.setAttribute('aria-label', translate('调整生图面板宽度'));
    grip.setAttribute('aria-valuetext', translate('{n}%', {n: width}));
  };

  const focusDrawer = () => {
    drawer.focus({preventScroll: true});
  };

  const openDrawer = (source = handle) => {
    if (open) return false;
    opener = source || handle;
    drawer.hidden = false;
    open = true;
    setTriggerState();
    focusDrawer();
    onOpen();
    return true;
  };

  const closeDrawer = ({restoreFocus = true} = {}) => {
    if (!open) return false;
    drawer.hidden = true;
    open = false;
    setTriggerState();
    onClose();
    if (restoreFocus) (canReceiveFocus(opener) ? opener : handle)?.focus({preventScroll: true});
    return true;
  };

  const toggle = source => (open ? closeDrawer() : openDrawer(source));

  setWidth(width, {persist: false});
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-valuemin', String(IMAGE_DRAWER_MIN_WIDTH));
  grip.setAttribute('aria-valuemax', String(IMAGE_DRAWER_MAX_WIDTH));
  refreshLanguage();

  for (const trigger of triggers) trigger.addEventListener('click', () => toggle(trigger));
  handle.addEventListener('click', () => toggle(handle));

  grip.addEventListener('keydown', event => {
    const resizeKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
    const limitKeys = ['Home', 'End'];
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!resizeKeys.includes(event.key) && !limitKeys.includes(event.key)) return;
    if (event.shiftKey && !resizeKeys.includes(event.key)) return;
    event.preventDefault();
    const nextWidth = stepImageDrawerWidth(width, event.key, event.shiftKey);
    if (nextWidth !== width) setWidth(nextWidth);
  });

  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const viewportWidth = Math.max(1, stage?.clientWidth || globalThis.innerWidth || 1);
    drag = {pointerId: event.pointerId, startX: event.clientX, startWidth: width, viewportWidth};
    grip.setPointerCapture(event.pointerId);
    grip.focus({preventScroll: true});
    event.preventDefault();
  });

  grip.addEventListener('pointermove', event => {
    if (drag?.pointerId !== event.pointerId) return;
    const nextWidth = resizeImageDrawerWidth(drag.startWidth, drag.startX, event.clientX, drag.viewportWidth);
    if (nextWidth !== width) setWidth(nextWidth, {persist: false});
  });

  const finishPointerResize = event => {
    if (drag?.pointerId !== event.pointerId) return;
    const changed = width !== drag.startWidth;
    drag = null;
    if (changed) writeImageDrawerWidth(width, storage);
  };
  grip.addEventListener('pointerup', finishPointerResize);
  grip.addEventListener('pointercancel', finishPointerResize);
  grip.addEventListener('lostpointercapture', finishPointerResize);

  doc.addEventListener('keydown', event => {
    if (!open || event.key !== 'Escape' || event.defaultPrevented || event.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    closeDrawer();
  });

  return {
    open: openDrawer,
    close: closeDrawer,
    refreshLanguage,
    get isOpen() { return open; },
  };
}
