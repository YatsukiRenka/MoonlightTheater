const curtain = document.getElementById('bootCurtain');
const root = document.documentElement;
const blockedEvents = ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup', 'submit'];

if (curtain) {
  const startedAt = Number(root.dataset.bootStartedAt) || performance.now();
  const image = curtain.querySelector('img');
  const hideFailedImage = () => curtain.classList.add('boot-image-failed');
  image?.addEventListener('error', hideFailedImage, {once: true});
  if (image?.complete && !image.naturalWidth) hideFailedImage();

  let controllerStarted = false;
  let delayedShow;
  let watchdog;
  let liftTimer;
  const block = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  let blocking = false;

  function show() {
    if (!blocking) {
      for (const type of blockedEvents) document.addEventListener(type, block, true);
      blocking = true;
    }
    root.dataset.bootState = 'visible';
    if (!root.dataset.bootVisibleAt) {
      root.dataset.bootVisibleAt = String(performance.now());
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (root.dataset.bootState === 'visible') root.dataset.bootVisibleAt = String(performance.now());
      }));
    }
    try { curtain.showPopover?.(); } catch {}
  }

  function hide() {
    clearTimeout(liftTimer);
    if (blocking) {
      for (const type of blockedEvents) document.removeEventListener(type, block, true);
      blocking = false;
    }
    try { curtain.hidePopover?.(); } catch {}
    root.dataset.bootState = 'done';
  }

  function fallbackLift() {
    if (controllerStarted || root.dataset.bootState === 'done') return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      hide();
      return;
    }
    root.dataset.bootState = 'lifting';
    const style = getComputedStyle(curtain);
    const duration = parseFloat(style.getPropertyValue('--boot-fade-duration')) || 0;
    const delay = parseFloat(style.getPropertyValue('--boot-flight-delay')) || 0;
    liftTimer = setTimeout(hide, duration + delay);
  }

  function startWatchdog() {
    clearTimeout(watchdog);
    const visibleAt = Number(root.dataset.bootVisibleAt) || performance.now();
    watchdog = setTimeout(fallbackLift, Math.max(0, visibleAt + 6000 - performance.now()));
  }

  window.moonlightBootCurtain = {
    activate() {
      controllerStarted = true;
      clearTimeout(delayedShow);
      clearTimeout(watchdog);
      clearTimeout(liftTimer);
    },
    raise() {
      // Initial deep links can open a dialog above the curtain in the top layer.
      try {
        if (curtain.matches(':popover-open') && document.querySelector('dialog:modal')) {
          curtain.hidePopover();
          curtain.showPopover();
        }
      } catch {}
    },
    show,
    hide,
  };

  if (root.dataset.bootMode === 'first') {
    show();
    requestAnimationFrame(() => requestAnimationFrame(startWatchdog));
  } else if (root.dataset.bootMode === 'repeat') {
    delayedShow = setTimeout(() => {
      if (controllerStarted || root.dataset.bootState !== 'pending') return;
      show();
      startWatchdog();
    }, Math.max(0, startedAt + 300 - performance.now()));
  }
}
