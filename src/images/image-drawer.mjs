import {mountSwipeBack} from '../ui/swipe-back.mjs';

export const IMAGE_DRAWER_WIDTH_KEY = 'moonlight-image-drawer-width';
export const IMAGE_DRAWER_MIN_WIDTH = 24;
export const IMAGE_DRAWER_MAX_WIDTH = 60;
export const IMAGE_DRAWER_DEFAULT_WIDTH = 30;
const activeJobStatuses = new Set(['queued', 'running']);
const terminalJobStatuses = new Set(['completed', 'partial', 'failed', 'cancelled', 'interrupted']);

export function imageDrawerHandleModel(jobs, finishedSinceOpen = false) {
  const count = Array.from(jobs || []).filter(job => job?.status === 'running').length;
  return {
    state: count ? 'running' : finishedSinceOpen ? 'finished' : 'idle',
    count,
    finishedSinceOpen: Boolean(finishedSinceOpen),
  };
}

function isWithin(element, target, path) {
  return Boolean(element && (element === target || path?.includes(element) || element.contains?.(target)));
}

export function imageDrawerClickRegion(event, {drawer, handle, overlays = []} = {}) {
  const target = event?.target;
  const path = event?.composedPath?.() ?? [];
  if (isWithin(handle, target, path)) return 'handle';
  if (isWithin(drawer, target, path)) return 'inside';
  if (Array.from(overlays).some(overlay => isWithin(overlay, target, path))) return 'inside';
  // A modal can open after the drawer's overlay scan, for example after an IndexedDB read.
  const dialog = target?.closest?.('dialog[open]');
  if (dialog) {
    try {
      if (dialog.matches(':modal')) return 'inside';
    } catch {
      // Older native-dialog browsers may not support :modal.
      return 'inside';
    }
  }
  return 'outside';
}

export function swallowImageDrawerOutsideEvent(event) {
  event.preventDefault?.();
  event.stopPropagation?.();
  event.stopImmediatePropagation?.();
}

function isImageDrawerPinEffective(preference, compact) {
  return preference === true && !compact;
}

export function normalizeImageDrawerPrefs(prefs = {}, compact = false) {
  const pinned = isImageDrawerPinEffective(prefs?.imageDrawerPinned, compact);
  return {
    pinned,
    open: pinned && prefs?.imageDrawerOpen === true,
  };
}

export function imageDrawerDismissalAllowed(reason, pinned) {
  if (!pinned) return true;
  return reason === 'explicit' || reason === 'page';
}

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
  closeButton,
  pinButton,
  stage,
  openers = [],
  storage = browserStorage(),
  translate = key => key,
  initialJobs = [],
  initialPinned = false,
  compactQuery,
  subscribeJobEvents = null,
  onPinChange = () => {},
  onOpen = () => {},
  onClose = () => {},
}) {
  const layer = drawer?.parentElement;
  if (!layer || !grip || handle?.parentElement !== layer) {
    throw new TypeError('Image drawer requires a grip and a shared layer for the drawer and handle.');
  }

  const doc = drawer.ownerDocument;
  if (doc.body && layer.parentElement !== doc.body) {
    const footer = doc.querySelector('.site-footer');
    if (footer?.parentElement === doc.body) footer.before(layer);
    else doc.body.append(layer);
  }
  const triggers = Array.from(openers);
  const activeJobs = new Map(Array.from(initialJobs || [])
    .filter(job => job?.id != null && activeJobStatuses.has(job.status))
    .map(job => [String(job.id), job]));
  const ownedOverlays = new Set();
  let width = readImageDrawerWidth(storage);
  let opener = handle;
  let drag = null;
  let open = !drawer.hidden;
  let pinned = initialPinned === true;
  const isPinned = () => isImageDrawerPinEffective(pinned, compactQuery?.matches);
  let visible = open;
  let finishedSinceOpen = false;
  let transitionVersion = 0;
  let closeTimer = null;
  let openFrame = null;

  const reducedMotion = () => Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  const clearCloseTimer = () => {
    if (closeTimer === null) return;
    clearTimeout(closeTimer);
    closeTimer = null;
  };

  const clearOpenFrame = () => {
    if (openFrame === null) return;
    if (openFrame.cancelAnimationFrame) openFrame.cancelAnimationFrame(openFrame.id);
    else clearTimeout(openFrame.id);
    openFrame = null;
  };

  const setDrawerState = state => {
    layer.dataset.imageDrawerState = state;
  };

  const handleChildren = {
    count: handle.querySelector?.('.image-drawer-handle-count'),
    spinner: handle.querySelector?.('.image-drawer-handle-spinner'),
    dot: handle.querySelector?.('.image-drawer-handle-dot'),
  };

  const updateHandle = () => {
    const model = imageDrawerHandleModel(activeJobs.values(), finishedSinceOpen);
    const key = model.state === 'running'
      ? '生图 · {n} 个任务进行中'
      : model.state === 'finished'
        ? '生图 · 有任务已完成'
        : '生图';
    const label = translate(key, model.state === 'running' ? {n: model.count} : undefined);
    handle.dataset.state = model.state;
    handle.setAttribute('aria-label', label);
    handle.title = label;
    if (handleChildren.count) {
      handleChildren.count.textContent = model.state === 'running' ? String(model.count) : '';
      handleChildren.count.hidden = model.state !== 'running';
    }
    if (handleChildren.spinner) handleChildren.spinner.hidden = model.state !== 'running';
    if (handleChildren.dot) handleChildren.dot.hidden = model.state !== 'finished';
  };

  const setWidth = (value, { persist = true } = {}) => {
    width = clampImageDrawerWidth(value);
    layer.style.setProperty('--image-drawer-share', String(width / 100));
    grip.setAttribute('aria-valuenow', String(width));
    grip.setAttribute('aria-valuetext', translate('{n}%', {n: width}));
    if (persist) writeImageDrawerWidth(width, storage);
    return width;
  };

  const syncPinButton = () => pinButton?.setAttribute('aria-pressed', String(isPinned()));

  const setTriggerState = () => {
    updateHandle();
    handle.setAttribute('aria-expanded', String(open));
    for (const trigger of triggers) trigger.setAttribute('aria-expanded', String(open));
    if (stage) stage.dataset.imageDrawer = open ? 'open' : 'closed';
    syncPinButton();
  };

  const refreshLanguage = () => {
    setTriggerState();
    drawer.setAttribute('aria-label', translate('生图'));
    grip.setAttribute('aria-label', translate('调整生图面板宽度'));
    grip.setAttribute('aria-valuetext', translate('{n}%', {n: width}));
  };

  const focusDrawer = () => {
    drawer.focus({preventScroll: true});
  };

  const finishClose = version => {
    if (version !== transitionVersion || open) return;
    clearCloseTimer();
    visible = false;
    drawer.hidden = true;
    drawer.inert = true;
    drawer.setAttribute('aria-hidden', 'true');
    setDrawerState('closed');
  };

  const scheduleOpenTransition = version => {
    const view = doc.defaultView;
    if (typeof view?.requestAnimationFrame === 'function') {
      const cancelAnimationFrame = view.cancelAnimationFrame?.bind(view);
      const openAtNextFrame = () => {
        openFrame = null;
        if (version === transitionVersion && open) setDrawerState('open');
      };
      openFrame = {id: view.requestAnimationFrame(() => {
        if (version !== transitionVersion || !open) {
          openFrame = null;
          return;
        }
        openFrame = {id: view.requestAnimationFrame(openAtNextFrame), cancelAnimationFrame};
      }), cancelAnimationFrame};
      return;
    }
    openFrame = {id: setTimeout(() => {
      if (version !== transitionVersion || !open) {
        openFrame = null;
        return;
      }
      openFrame = {id: setTimeout(() => {
        openFrame = null;
        if (version === transitionVersion && open) setDrawerState('open');
      }, 0)};
    }, 0)};
  };

  const openDrawer = (source = handle, {focus = true} = {}) => {
    if (open) return false;
    const reversingClose = visible;
    opener = source || handle;
    transitionVersion += 1;
    clearCloseTimer();
    clearOpenFrame();
    drawer.hidden = false;
    drawer.inert = false;
    drawer.removeAttribute('aria-hidden');
    open = true;
    visible = true;
    finishedSinceOpen = false;
    if (!reversingClose) setDrawerState('closed');
    setTriggerState();
    if (focus) focusDrawer();
    const version = transitionVersion;
    if (reducedMotion()) setDrawerState('open');
    else if (!reversingClose) scheduleOpenTransition(version);
    else setDrawerState('open');
    onOpen();
    return true;
  };

  const closeDrawer = ({restoreFocus = true, reason = 'explicit'} = {}) => {
    const effectivePin = isPinned();
    if (!imageDrawerDismissalAllowed(reason, effectivePin)) return false;
    if (!open) return false;
    transitionVersion += 1;
    clearOpenFrame();
    clearCloseTimer();
    open = false;
    setTriggerState();
    drawer.inert = true;
    drawer.setAttribute('aria-hidden', 'true');
    setDrawerState('closing');
    onClose({reason, pinned: effectivePin});
    if (restoreFocus) (canReceiveFocus(opener) ? opener : handle)?.focus({preventScroll: true});
    const version = transitionVersion;
    if (reducedMotion()) finishClose(version);
    else closeTimer = setTimeout(() => finishClose(version), 400);
    return true;
  };

  const toggle = source => (open ? closeDrawer({reason: 'explicit'}) : openDrawer(source));

  const setPinned = value => {
    pinned = value === true;
    syncPinButton();
    return pinned;
  };

  const togglePin = () => {
    if (compactQuery?.matches) return;
    setPinned(!pinned);
    onPinChange(pinned);
  };

  const activeOverlays = () => {
    const candidates = doc.querySelectorAll?.('dialog, [popover]') ?? [];
    return [...candidates].filter(element => {
      if (element.open) return true;
      try { return Boolean(element.matches?.(':popover-open')); }
      catch { return false; }
    });
  };

  const refreshOwnedOverlays = () => {
    const active = new Set(activeOverlays());
    for (const overlay of ownedOverlays) {
      if (!active.has(overlay)) ownedOverlays.delete(overlay);
    }
  };

  const registerOverlaysOpenedFromDrawer = beforeClick => {
    setTimeout(() => {
      for (const overlay of activeOverlays()) {
        if (!beforeClick.has(overlay)) ownedOverlays.add(overlay);
      }
    }, 0);
  };

  const handleOutsideInteraction = event => {
    if (event.isTrusted === false) return;
    if (!visible) return;
    refreshOwnedOverlays();
    const region = imageDrawerClickRegion(event, {drawer, handle, overlays: ownedOverlays});
    if (region === 'inside') {
      if (event.type === 'click') registerOverlaysOpenedFromDrawer(new Set(activeOverlays()));
      return;
    }
    if (region === 'handle') return;
    if (!imageDrawerDismissalAllowed('outside', isPinned())) return;
    if (event.type === 'pointerdown' && event.button !== 0) return;
    if (event.type === 'pointerdown') {
      swallowImageDrawerOutsideEvent(event);
      return;
    }
    swallowImageDrawerOutsideEvent(event);
    if (open) closeDrawer({reason: 'outside'});
  };

  const trackDrawerKeyboardOverlays = event => {
    if (!visible) return;
    refreshOwnedOverlays();
    const region = imageDrawerClickRegion(event, {drawer, handle, overlays: ownedOverlays});
    if (region === 'inside') registerOverlaysOpenedFromDrawer(new Set(activeOverlays()));
  };

  const handleJobEvent = event => {
    if (event?.type === 'change' || event?.type === 'recovered') {
      const job = event.job;
      if (job?.id == null) return;
      const id = String(job.id);
      const wasActive = activeJobs.has(id);
      if (activeJobStatuses.has(job.status)) activeJobs.set(id, job);
      else {
        activeJobs.delete(id);
        if (event.type === 'change' && wasActive && terminalJobStatuses.has(job.status)) {
          finishedSinceOpen = true;
        }
      }
      setTriggerState();
      return;
    }
    if (event?.type === 'remove' && event.id != null) {
      activeJobs.delete(String(event.id));
      setTriggerState();
    }
  };

  let unsubscribeJobEvents = null;
  if (typeof subscribeJobEvents === 'function') {
    const subscription = subscribeJobEvents(handleJobEvent);
    if (typeof subscription === 'function') unsubscribeJobEvents = subscription;
    else if (typeof subscription?.unsubscribe === 'function') {
      unsubscribeJobEvents = () => subscription.unsubscribe();
    }
  }

  setWidth(width, {persist: false});
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-valuemin', String(IMAGE_DRAWER_MIN_WIDTH));
  grip.setAttribute('aria-valuemax', String(IMAGE_DRAWER_MAX_WIDTH));
  drawer.inert = !open;
  if (open) drawer.removeAttribute('aria-hidden');
  else drawer.setAttribute('aria-hidden', 'true');
  setDrawerState(open ? 'open' : 'closed');
  refreshLanguage();

  for (const trigger of triggers) trigger.addEventListener('click', () => toggle(trigger));
  handle.addEventListener('click', () => toggle(handle));
  closeButton?.addEventListener('click', () => closeDrawer());
  pinButton?.addEventListener('click', togglePin);
  compactQuery?.addEventListener('change', syncPinButton);
  const unmountSwipeBack = mountSwipeBack({
    element: drawer,
    isEnabled: () => open && imageDrawerDismissalAllowed('swipe', isPinned()),
    onSwipeBack: () => closeDrawer({reason: 'swipe'}),
  });
  doc.addEventListener('click', handleOutsideInteraction, true);
  doc.addEventListener('pointerdown', handleOutsideInteraction, true);
  doc.addEventListener('keydown', trackDrawerKeyboardOverlays, true);
  layer.addEventListener('transitionend', event => {
    if (event.target === layer && event.propertyName === 'translate' && !open) finishClose(transitionVersion);
  });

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
    const viewportWidth = Math.max(1, doc.defaultView?.innerWidth || globalThis.innerWidth || stage?.clientWidth || 1);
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
      || doc.querySelector('dialog[open]')
      || !imageDrawerDismissalAllowed('escape', isPinned())) return;
    refreshOwnedOverlays();
    if (ownedOverlays.size) return;
    event.preventDefault();
    closeDrawer({reason: 'escape'});
  });

  return {
    open: openDrawer,
    close: closeDrawer,
    setPinned,
    refreshLanguage,
    dispose() {
      clearCloseTimer();
      compactQuery?.removeEventListener('change', syncPinButton);
      clearOpenFrame();
      unsubscribeJobEvents?.();
      unmountSwipeBack();
      doc.removeEventListener('click', handleOutsideInteraction, true);
      doc.removeEventListener('pointerdown', handleOutsideInteraction, true);
      doc.removeEventListener('keydown', trackDrawerKeyboardOverlays, true);
    },
    get isOpen() { return open; },
    get isPinned() { return isPinned(); },
    get handleState() { return imageDrawerHandleModel(activeJobs.values(), finishedSinceOpen); },
  };
}
