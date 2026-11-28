import {STUDIO_SETTINGS_INSET, studioZonesAt} from './studio-layout.mjs';
import {
  GEAR_NAMES, SKY_TUNING, idleSpeeds, moonClearsText, moonControlsTop, pageMoonInset,
  pageTextRegions, poseFor, restingTrain, sampleTrain, trainMotion, trainParts,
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
  const wheels = GEAR_NAMES.slice(1).map(name => sky.querySelector(`[data-gear="${name}"]`));
  const spins = [dial.querySelector('.moon-bezel-spin'), ...wheels.map(wheel => wheel.querySelector('.gear-spin'))];
  // Keep the CSS idle phase on its own rotate property. Pausing it preserves the current mesh
  // while JS adds each travel delta through transform.
  for (const [index, speed] of idleSpeeds().entries()) {
    spins[index].style.setProperty('--gear-idle-duration', `${360 / Math.abs(speed)}ms`);
    spins[index].style.setProperty('--gear-idle-direction', speed < 0 ? 'reverse' : 'normal');
  }
  studio?.style.setProperty('--studio-settings-inset', px(STUDIO_SETTINGS_INSET));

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

  function getPose() {
    return poseFor(page, promptOpen, sky.clientWidth || windowRef.innerWidth,
      sky.clientHeight || windowRef.innerHeight);
  }

  function render() {
    const parts = trainParts(state);
    const {x, y} = state.center;
    if (dialUnit !== state.unit) {
      dialUnit = state.unit;
      dial.style.width = dial.style.height = px(2 * radii.face * dialUnit);
    }
    const {faceRadius} = parts[0];
    dial.style.transform = `translate3d(${px(x - faceRadius)}, ${px(y - faceRadius)}, 0) scale(${state.scale})`;
    const faceAngle = `${state.faceAngle}deg`;
    aperture.style.setProperty('--moon-face-angle', faceAngle);
    orbit.style.rotate = faceAngle;
    for (const [index, {center}] of parts.slice(1).entries()) {
      wheels[index].setAttribute('transform', `translate(${center.x} ${center.y}) scale(${state.unit})`);
    }
    for (const [index, spin] of spins.entries()) {
      spin.style.transform = `rotate(${state.rotations[index]}deg)`;
    }
    if (page === 'studio' && studio) {
      studio.style.setProperty('--moon-controls-top', px(moonControlsTop(state) - viewport.shellBar));
      if (layoutMix !== state.studioMix || layoutWidth !== state.width) {
        layoutMix = state.studioMix;
        layoutWidth = state.width;
        const zones = studioZonesAt(layoutWidth, layoutMix);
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
      state = sampleTrain(motion, elapsed);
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
    const previousTarget = motion?.to ?? state;
    if (previousTarget?.page === target.page && previousTarget.promptOpen === target.promptOpen
      && previousTarget.width === target.width && previousTarget.height === target.height) {
      render();
      return;
    }

    const duration = reduced.matches ? 0 : SKY_TUNING.duration[kind];
    if (!state) state = restingTrain(target);
    else if (!duration) state = sampleTrain(trainMotion(state, target, 0), 0);
    else motion = trainMotion(state, target, duration);
    if (!duration) motion = null;

    elapsed = 0;
    previousTime = documentRef.hidden ? null : windowRef.performance.now();
    sky.classList.toggle('is-train-moving', Boolean(motion));
    render();
    schedule();
  }

  function resize() {
    const target = getPose();
    documentRef.documentElement.style.setProperty('--page-moon-inset', px(pageMoonInset(target.unit)));
    moveTo(page, promptOpen, 'instant');
  }

  function pointerMove(event) {
    if (documentRef.hidden || reduced.matches) return;
    const x = (event.clientX / windowRef.innerWidth - .5) * 2;
    const y = (event.clientY / windowRef.innerHeight - .5) * 2;
    const factor = clearance.parallax / Math.max(1, Math.hypot(x, y));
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
        state = sampleTrain(motion, motion.duration);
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
      windowRef.removeEventListener('pointermove', pointerMove);
      documentRef.removeEventListener('visibilitychange', visibilityChange);
      if (typeof reduced.removeEventListener === 'function') reduced.removeEventListener('change', visibilityChange);
      else reduced.removeListener?.(visibilityChange);
    },
  };
}
