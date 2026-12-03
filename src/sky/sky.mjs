import {
  COMPACT_QUERY, COMPACT_SHORT_QUERY, STUDIO_SETTINGS_INSET, studioZonesAt,
} from '../studio/studio-layout.mjs';
import {
  SKY_TUNING, moonClearsText, moonControlsTop, pageMoonInset,
  pageTextRegions, poseFor, restingSky, sampleSky, skyMotion, skyParts,
} from './sky-poses.mjs';

const {radii, viewport, clearance} = SKY_TUNING;
const px = value => `${value}px`;

export function mountSky(sky, {
  studio = document.querySelector('#studio'),
  documentRef = document,
  windowRef = window,
  ResizeObserverRef = globalThis.ResizeObserver,
  reduced = windowRef.matchMedia('(prefers-reduced-motion: reduce)'),
} = {}) {
  const dial = sky.querySelector('#dial');
  const aperture = dial.querySelector('.aperture');
  const orbit = dial.querySelector('.moon-orbit');
  const plate = sky.querySelector('[data-gear="plate"]');
  const rete = plate.querySelector('.rete');
  const bezel = dial.querySelector('.moon-bezel-spin');
  const compactQuery = windowRef.matchMedia(COMPACT_QUERY);
  const compactShortQuery = windowRef.matchMedia(COMPACT_SHORT_QUERY);
  // The CSS idle turn animates transform; the travel angle goes on the rotate property, so pausing
  // the idle turn keeps its phase while a glide adds to it.
  bezel.style.setProperty('--gear-idle-duration', `${SKY_TUNING.idle.bezel}ms`);
  bezel.style.setProperty('--gear-idle-direction', 'normal');
  rete.style.setProperty('--gear-idle-duration', `${SKY_TUNING.idle.rete}ms`);
  rete.style.setProperty('--gear-idle-direction', 'reverse');
  let frame = 0;
  let previousTime = null;
  let elapsed = 0;
  let motion = null;
  let waitingForPage = null;
  let page = 'studio';
  let promptOpen = false;
  let state;
  let shift = {x: 0, y: 0};
  let shiftGoal = shift;
  let dialUnit;
  let layoutMix;
  let layoutWidth;
  let layoutRem;
  let studioIsCompact;
  let sheetProgressApplied = false;
  let sheetWaiting = false;

  function currentLayout() {
    if (compactShortQuery.matches) return 'compact-short';
    return compactQuery.matches ? 'compact' : undefined;
  }

  function syncStudioLayoutStyles(layout) {
    if (!studio) return;
    const compact = Boolean(layout);
    if (studioIsCompact === compact) return;
    studioIsCompact = compact;
    if (compact) {
      for (const property of [
        '--studio-settings-inset', '--moon-controls-top', '--studio-moon-track',
        '--studio-track-gutter', '--studio-prompt-track',
      ]) studio.style.removeProperty?.(property);
    } else {
      studio.style.setProperty('--studio-settings-inset', `${STUDIO_SETTINGS_INSET / 16}rem`);
    }
    layoutMix = layoutWidth = layoutRem = undefined;
  }

  // The root font size shrinks on windows smaller than the reference; the pose follows it.
  function rootScale() {
    return Number.parseFloat(windowRef.getComputedStyle?.(documentRef.documentElement).fontSize) / 16 || 1;
  }

  function getPose() {
    return poseFor(page, promptOpen, sky.clientWidth || windowRef.innerWidth,
      sky.clientHeight || windowRef.innerHeight, rootScale(), currentLayout());
  }

  function sheetTiming() {
    const tokens = windowRef.getComputedStyle?.(studio ?? documentRef.documentElement);
    const time = tokens?.getPropertyValue('--t-sheet').trim() ?? '';
    const value = Number.parseFloat(time);
    const duration = Number.isFinite(value) ? value * (time.endsWith('ms') ? 1 : 1000) : 360;
    const curve = tokens?.getPropertyValue('--ease-mech').match(/cubic-bezier\(([^)]+)\)/)?.[1];
    const points = curve?.split(',').map(Number);
    const ease = points?.length === 4 && points.every(Number.isFinite) ? points : SKY_TUNING.ease;
    return {duration, ease};
  }

  // Only the three moving boxes get the progress: a custom property on #studio would restyle the whole table every frame.
  const strip = ['.moon-zone', '.settings-zone', '#promptZone']
    .map(selector => [selector, studio?.querySelector(selector)])
    .filter(([, element]) => element);

  function setSheetProgress(progress) {
    for (const [selector, element] of strip) {
      element.style.setProperty('transform', selector === '#promptZone'
        ? `translateX(${(1 - progress) * 100}%)`
        : `translateX(${-progress * 100}vw)`);
    }
  }

  function clearSheet() {
    if (!sheetProgressApplied) return;
    studio.classList.remove('is-prompt-pushing');
    for (const [, element] of strip) element.style.removeProperty('transform');
    sheetProgressApplied = false;
  }

  function render() {
    if (studio && (motion?.sheet || sheetWaiting)) {
      const sheetProgress = sheetWaiting ? motion.to.studioMix : state.studioMix;
      setSheetProgress(sheetProgress);
      if (!sheetProgressApplied) studio.classList.add('is-prompt-pushing');
      sheetProgressApplied = true;
    } else clearSheet();
    const parts = skyParts(state);
    const {x, y} = state.center;
    if (dialUnit !== state.unit) {
      dialUnit = state.unit;
      dial.style.width = dial.style.height = px(2 * radii.face * dialUnit);
    }
    const {faceRadius} = parts.moon;
    dial.style.transform = `translate3d(${px(x - faceRadius)}, ${px(y - faceRadius)}, 0) scale(${state.scale})`;
    const faceAngle = `${state.faceAngle}deg`;
    aperture.style.setProperty('--moon-face-angle', faceAngle);
    orbit.style.rotate = faceAngle;
    // The plate's box is its unscaled circle, turned and scaled about its own centre.
    const plateX = px(parts.plate.center.x - radii.limb);
    const plateY = px(parts.plate.center.y - radii.limb);
    const plateTravel = state.layout ? `translate(${plateX}, ${plateY})` : `translate3d(${plateX}, ${plateY}, 0)`;
    plate.style.transform = `${plateTravel} `
      + `scale(${state.unit}) rotate(${state.plateAngle}deg)`;
    rete.style.rotate = `${state.reteAngle}deg`;
    bezel.style.rotate = `${state.bezelAngle}deg`;
    if (!state.layout && page === 'studio' && studio) {
      studio.style.setProperty('--moon-controls-top', px(moonControlsTop(state) - viewport.shellBar * state.rem));
      if (layoutMix !== state.studioMix || layoutWidth !== state.width || layoutRem !== state.rem) {
        layoutMix = state.studioMix;
        layoutWidth = state.width;
        layoutRem = state.rem;
        const zones = studioZonesAt(layoutWidth, layoutMix, layoutRem);
        studio.style.setProperty('--studio-moon-track', px(zones.moon.width));
        studio.style.setProperty('--studio-track-gutter', px(zones.prompt.x - zones.settings.x - zones.settings.width));
        studio.style.setProperty('--studio-prompt-track', px(zones.prompt.width));
      }
    }
    if (waitingForPage && moonClearsText(state, pageTextRegions(state, page))) {
      const ready = waitingForPage;
      waitingForPage = null;
      ready();
    }
  }

  function renderShift() {
    sky.style.setProperty('--sky-parallax-x', px(shift.x));
    sky.style.setProperty('--sky-parallax-y', px(shift.y));
  }

  function schedule() {
    if (!frame && !documentRef.hidden && !reduced.matches && (motion || shift !== shiftGoal)) {
      frame = windowRef.requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    frame = 0;
    const pushing = motion?.sheet;
    if (motion) {
      elapsed += Math.max(0, now - (previousTime ?? now));
      previousTime = now;
      state = sampleSky(motion, elapsed);
      if (sheetWaiting && moonAtTarget(motion.to)) {
        moveTo(page, promptOpen, 'prompt');
      } else {
        if (elapsed >= motion.duration) {
          motion = null;
          sky.classList.remove('is-train-moving');
        }
        render();
      }
    }
    // The moon and the strip share a horizontal path, so hold any pointer offset during a push.
    if (!pushing && !motion?.sheet && shift !== shiftGoal) {
      const dx = shiftGoal.x - shift.x;
      const dy = shiftGoal.y - shift.y;
      shift = Math.hypot(dx, dy) < SKY_TUNING.parallax.stop
        ? shiftGoal
        : {x: shift.x + dx * SKY_TUNING.parallax.ease, y: shift.y + dy * SKY_TUNING.parallax.ease};
      renderShift();
    }
    schedule();
  }

  function moonAtTarget(target) {
    return Math.hypot(state.center.x - target.center.x, state.center.y - target.center.y) < 1e-6;
  }

  function moveTo(nextPage, nextPromptOpen = false, kind = 'page', onClear) {
    if (page !== nextPage) waitingForPage = null;
    if (onClear) waitingForPage = onClear;
    page = nextPage;
    promptOpen = Boolean(nextPromptOpen);
    const target = getPose();
    sky.dataset.page = target.page;
    sky.dataset.prompt = target.promptOpen ? 'open' : 'closed';
    syncStudioLayoutStyles(target.layout);
    sheetWaiting = false;
    const previousTarget = motion?.to ?? state;
    if (previousTarget?.page === target.page && previousTarget.promptOpen === target.promptOpen
      && previousTarget.width === target.width && previousTarget.height === target.height
      && previousTarget.layout === target.layout && (!target.layout || previousTarget.rem === target.rem)) {
      render();
      return;
    }

    const sheet = Boolean(target.layout && target.page === 'studio' && kind === 'prompt');
    if (sheet && !reduced.matches && motion && !motion.sheet && motion.to.page === 'studio' && !moonAtTarget(motion.to)) {
      // Finish reaching the old studio pose before moving it a full screen with the strip.
      sheetWaiting = true;
      render();
      return;
    }
    const timing = !reduced.matches && sheet ? sheetTiming() : undefined;
    let duration = reduced.matches ? 0
      : timing?.duration ?? (target.layout && kind === 'page' ? 600 : SKY_TUNING.duration[kind]);
    const from = sheet && state && !motion?.sheet ? {...state, studioMix: 1 - target.studioMix} : state;
    if (sheet && motion?.sheet) duration *= Math.abs(target.studioMix - from.studioMix);
    if (!state) state = restingSky(target);
    else if (!duration) state = sampleSky(skyMotion(state, target, 0), 0);
    else {
      state = from;
      motion = skyMotion(from, target, duration, {sheet, ease: timing?.ease});
    }
    if (!duration) motion = null;

    elapsed = 0;
    previousTime = documentRef.hidden ? null : windowRef.performance.now();
    sky.classList.toggle('is-train-moving', Boolean(motion));
    render();
    schedule();
  }

  function resize() {
    const target = getPose();
    documentRef.documentElement.style.setProperty('--page-moon-inset',
      px(pageMoonInset(target.unit, target.rem, target.layout)));
    moveTo(page, promptOpen, 'instant');
  }

  function pointerMove(event) {
    if (documentRef.hidden || reduced.matches) return;
    const x = (event.clientX / windowRef.innerWidth - .5) * 2;
    const y = (event.clientY / windowRef.innerHeight - .5) * 2;
    const factor = clearance.parallax * (state?.rem ?? 1) / Math.max(1, Math.hypot(x, y));
    shiftGoal = {x: x * factor, y: y * factor};
    schedule();
  }

  function visibilityChange() {
    const paused = documentRef.hidden || reduced.matches;
    sky.classList.toggle('is-motion-paused', paused);
    if (paused && frame) {
      windowRef.cancelAnimationFrame(frame);
      frame = 0;
    }
    previousTime = null;
    if (reduced.matches) {
      if (sheetWaiting) {
        moveTo(page, promptOpen, 'instant');
      } else if (motion) {
        state = sampleSky(motion, motion.duration);
        motion = null;
        sky.classList.remove('is-train-moving');
        render();
      }
      shift = shiftGoal = {x: 0, y: 0};
      renderShift();
    }
    schedule();
  }

  resize();
  const observer = typeof ResizeObserverRef === 'function' ? new ResizeObserverRef(resize) : null;
  observer?.observe(sky);
  const layoutChange = () => resize();
  if (typeof compactQuery.addEventListener === 'function') compactQuery.addEventListener('change', layoutChange);
  else compactQuery.addListener?.(layoutChange);
  if (typeof compactShortQuery.addEventListener === 'function') compactShortQuery.addEventListener('change', layoutChange);
  else compactShortQuery.addListener?.(layoutChange);
  windowRef.addEventListener('pointermove', pointerMove, {passive: true});
  documentRef.addEventListener('visibilitychange', visibilityChange);
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', visibilityChange);
  else reduced.addListener?.(visibilityChange);
  visibilityChange();

  return {
    moveTo,
    destroy() {
      observer?.disconnect();
      if (frame) windowRef.cancelAnimationFrame(frame);
      clearSheet();
      if (typeof compactQuery.removeEventListener === 'function') compactQuery.removeEventListener('change', layoutChange);
      else compactQuery.removeListener?.(layoutChange);
      if (typeof compactShortQuery.removeEventListener === 'function') compactShortQuery.removeEventListener('change', layoutChange);
      else compactShortQuery.removeListener?.(layoutChange);
      windowRef.removeEventListener('pointermove', pointerMove);
      documentRef.removeEventListener('visibilitychange', visibilityChange);
      if (typeof reduced.removeEventListener === 'function') reduced.removeEventListener('change', visibilityChange);
      else reduced.removeListener?.(visibilityChange);
    },
  };
}
