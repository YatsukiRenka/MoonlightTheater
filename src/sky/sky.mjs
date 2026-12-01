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

  function render() {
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
    plate.style.transform = `translate3d(${px(parts.plate.center.x - radii.limb)}, ${px(parts.plate.center.y - radii.limb)}, 0) `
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
    if (motion) {
      elapsed += Math.max(0, now - (previousTime ?? now));
      previousTime = now;
      state = sampleSky(motion, elapsed);
      if (elapsed >= motion.duration) {
        motion = null;
        sky.classList.remove('is-train-moving');
      }
      render();
    }
    if (shift !== shiftGoal) {
      const dx = shiftGoal.x - shift.x;
      const dy = shiftGoal.y - shift.y;
      shift = Math.hypot(dx, dy) < SKY_TUNING.parallax.stop
        ? shiftGoal
        : {x: shift.x + dx * SKY_TUNING.parallax.ease, y: shift.y + dy * SKY_TUNING.parallax.ease};
      renderShift();
    }
    schedule();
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
    const previousTarget = motion?.to ?? state;
    if (previousTarget?.page === target.page && previousTarget.promptOpen === target.promptOpen
      && previousTarget.width === target.width && previousTarget.height === target.height
      && previousTarget.layout === target.layout && (!target.layout || previousTarget.rem === target.rem)) {
      render();
      return;
    }

    const duration = reduced.matches ? 0
      : target.layout && kind === 'page' ? 600
        : SKY_TUNING.duration[kind];
    if (!state) state = restingSky(target);
    else if (!duration) state = sampleSky(skyMotion(state, target, 0), 0);
    else motion = skyMotion(state, target, duration);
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
      if (motion) {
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
