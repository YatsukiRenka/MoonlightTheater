const curtain = document.getElementById('bootCurtain');
const root = document.documentElement;
const blockedEvents = ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup', 'submit'];

if (curtain && root.dataset.bootState !== 'done' && ['first', 'repeat'].includes(root.dataset.bootMode)) {
  const maximumVisible = 6000;
  const waxFallbackDelay = 1000;
  const startedAt = Number(root.dataset.bootStartedAt ?? performance.now());
  const image = curtain.querySelector('img');
  const waxMotion = matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
  curtain.dataset.bootWax = image && waxMotion.matches ? 'pending' : 'done';

  let controllerStarted = false;
  let bootReady = false;
  let imageReady = false;
  let delayedShow;
  let watchdog;
  let waxFallbackTimer;
  const block = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  let blocking = false;

  function finishWax() {
    clearTimeout(waxFallbackTimer);
    if (curtain.dataset.bootWax === 'done') return;
    curtain.dataset.bootWax = 'done';
    waxMotion.removeEventListener('change', finishWax);
    curtain.removeEventListener('animationend', finishWaxAnimation);
    curtain.dispatchEvent(new Event('bootwaxend'));
  }

  function finishWaxAnimation(event) {
    if (event.animationName === 'boot-portrait-settle') finishWax();
  }

  function startWax() {
    if (curtain.dataset.bootWax !== 'pending' || root.dataset.bootState !== 'visible' || !root.dataset.bootVisibleAt) return;
    const visibleAt = Number(root.dataset.bootVisibleAt);
    const untilFallback = visibleAt + waxFallbackDelay - performance.now();
    clearTimeout(waxFallbackTimer);
    if (!bootReady && untilFallback > 0) {
      waxFallbackTimer = setTimeout(startWax, Math.ceil(untilFallback));
      return;
    }
    if (!imageReady) return;

    const duration = parseFloat(getComputedStyle(curtain).getPropertyValue('--boot-wax-duration')) || 0;
    const remaining = visibleAt + maximumVisible - performance.now();
    // Leave time for the browser to start the animation on the next paint.
    if (duration > 0 && duration + 50 <= remaining) curtain.dataset.bootWax = 'active';
    else finishWax();
  }

  function portraitReady() {
    imageReady = true;
    startWax();
  }

  function hideFailedImage() {
    curtain.classList.add('boot-image-failed');
    finishWax();
  }

  if (curtain.dataset.bootWax === 'pending') {
    waxMotion.addEventListener('change', finishWax);
    curtain.addEventListener('animationend', finishWaxAnimation);
  }
  if (image?.decode) image.decode().then(portraitReady, hideFailedImage);
  else if (image?.complete) {
    if (image.naturalWidth) portraitReady();
    else hideFailedImage();
  } else {
    image?.addEventListener('load', portraitReady, {once: true});
    image?.addEventListener('error', hideFailedImage, {once: true});
  }

  function show() {
    if (!blocking) {
      for (const type of blockedEvents) document.addEventListener(type, block, true);
      blocking = true;
    }
    root.dataset.bootState = 'visible';
    if (!root.dataset.bootVisibleAt) {
      root.dataset.bootVisibleAt = String(performance.now());
      startWatchdog();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (root.dataset.bootState !== 'visible') return;
        root.dataset.bootVisibleAt = String(performance.now());
        startWatchdog();
        startWax();
      }));
    }
    try { curtain.showPopover?.(); } catch {}
    startWax();
  }

  function hide() {
    clearTimeout(watchdog);
    if (blocking) {
      for (const type of blockedEvents) document.removeEventListener(type, block, true);
      blocking = false;
    }
    try { curtain.hidePopover?.(); } catch {}
    root.dataset.bootState = 'done';
    finishWax();
  }

  function startWatchdog() {
    if (controllerStarted || root.dataset.bootState !== 'visible') return;
    clearTimeout(watchdog);
    const deadline = Number(root.dataset.bootVisibleAt) + maximumVisible;
    watchdog = setTimeout(hide, Math.max(0, deadline - performance.now()));
  }

  window.moonlightBootCurtain = {
    activate() {
      controllerStarted = true;
      clearTimeout(delayedShow);
      clearTimeout(watchdog);
    },
    ready() {
      bootReady = true;
      startWax();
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
  } else if (root.dataset.bootMode === 'repeat') {
    delayedShow = setTimeout(() => {
      if (controllerStarted || root.dataset.bootState !== 'pending') return;
      show();
    }, Math.max(0, startedAt + 300 - performance.now()));
  }
}
