import {advanceBootState, bootMilestones, bootProgress, createBootState, nextBootDeadline} from './boot-state.mjs';

const otherPages = new Set(['library', 'history', 'settings', 'libraryRules', 'historyBackup']);

export function bootArcOffset(progress) {
  return 1 - progress;
}

export function bootLiftTimeout(duration, delay = 0) {
  return Math.max(0, duration) + Math.max(0, delay) + 50;
}

export function bootFlip(source, target) {
  if (!source?.width || !source.height || !target?.width || !target.height) return null;
  return {
    x: target.left + target.width / 2 - (source.left + source.width / 2),
    y: target.top + target.height / 2 - (source.top + source.height / 2),
    scaleX: target.width / source.width,
    scaleY: target.height / source.height,
  };
}

export function startBootCurtain() {
  const root = document.documentElement;
  const curtain = document.getElementById('bootCurtain');
  if (!curtain || !['first', 'repeat'].includes(root.dataset.bootMode)
    || ['lifting', 'done'].includes(root.dataset.bootState)) {
    return {milestone() {}};
  }

  const startedAt = Number(root.dataset.bootStartedAt) || performance.now();
  const firstLoad = root.dataset.bootMode === 'first' || root.dataset.bootState === 'visible';
  const visibleAt = Number(root.dataset.bootVisibleAt) || performance.now();
  let state = createBootState({firstLoad, startedAt, visibleAt});
  let timer;
  let liftTimer;
  let completed = false;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const progressArc = curtain.querySelector('.boot-progress circle');
  const aperture = curtain.querySelector('.boot-aperture');

  function hide() {
    clearTimeout(liftTimer);
    curtain.removeEventListener('animationend', finishLift);
    reducedMotion.removeEventListener('change', stopLiftForReducedMotion);
    completed = true;
    if (window.moonlightBootCurtain) window.moonlightBootCurtain.hide();
    else try { curtain.hidePopover?.(); } catch {}
    root.dataset.bootState = 'done';
  }

  function finishLift(event) {
    if ((event.target === aperture && event.animationName === 'boot-flight')
      || (event.target === curtain && event.animationName === 'boot-fade')) hide();
  }

  function stopLiftForReducedMotion(event) {
    if (event.matches && state.phase === 'lifting') hide();
  }

  function show() {
    if (window.moonlightBootCurtain) window.moonlightBootCurtain.show();
    else try { curtain.showPopover?.(); } catch {}
  }

  function aimAtEyepiece() {
    if (state.readyAt === null || reducedMotion.matches || otherPages.has(location.hash.slice(1))) return false;
    const eyepiece = document.querySelector('#studio .aperture');
    const targetRect = eyepiece?.getBoundingClientRect();
    if (!targetRect || targetRect.bottom <= 0 || targetRect.top >= innerHeight) return false;

    const flip = bootFlip(aperture?.getBoundingClientRect(), targetRect);
    if (!flip) return false;

    aperture.style.setProperty('--boot-eye-x', `${flip.x}px`);
    aperture.style.setProperty('--boot-eye-y', `${flip.y}px`);
    aperture.style.setProperty('--boot-eye-scale-x', String(flip.scaleX));
    aperture.style.setProperty('--boot-eye-scale-y', String(flip.scaleY));
    curtain.dataset.bootExit = 'eyepiece';
    return true;
  }

  function render() {
    if (completed) return;
    progressArc?.style.setProperty('stroke-dashoffset', String(bootArcOffset(bootProgress(state))));
    const flight = state.phase === 'lifting' && aimAtEyepiece();
    root.dataset.bootState = state.phase;

    if (state.phase === 'visible') show();
    if (state.phase === 'done') {
      hide();
      return;
    }
    if (state.phase === 'lifting') {
      clearTimeout(timer);
      clearTimeout(liftTimer);
      if (reducedMotion.matches) {
        hide();
        return;
      }
      curtain.addEventListener('animationend', finishLift);
      // The timeout releases input if CSS animations cannot finish.
      const token = flight ? '--boot-flight-duration' : '--boot-fade-duration';
      const style = getComputedStyle(curtain);
      const duration = parseFloat(style.getPropertyValue(token)) || 0;
      const delay = parseFloat(style.getPropertyValue('--boot-flight-delay')) || 0;
      liftTimer = setTimeout(hide, bootLiftTimeout(duration, delay));
      return;
    }

    clearTimeout(timer);
    const deadline = nextBootDeadline(state);
    if (deadline !== null) {
      const event = state.phase === 'pending' ? 'delay' : 'deadline';
      timer = setTimeout(() => dispatch(event), Math.max(0, Math.ceil(deadline - performance.now())));
    }
  }

  function dispatch(event, milestone) {
    const paintedAt = Number(root.dataset.bootVisibleAt);
    if (state.phase === 'visible' && paintedAt > state.visibleAt) state = {...state, visibleAt: paintedAt};
    const next = advanceBootState(state, event, performance.now(), milestone);
    if (next === state) {
      if (event === 'deadline') render();
      return;
    }
    state = next;
    if (event === 'milestone' && milestone === 'app' && root.dataset.bootState === 'visible') {
      window.moonlightBootCurtain?.raise();
    }
    render();
  }

  for (const milestone of bootMilestones) {
    if (milestone === 'dom') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => dispatch('milestone', milestone), {once: true});
      } else {
        dispatch('milestone', milestone);
      }
    } else if (milestone === 'fonts') {
      const ready = document.fonts?.ready;
      if (ready && typeof ready.then === 'function') ready.then(() => dispatch('milestone', milestone), () => dispatch('milestone', milestone));
      else dispatch('milestone', milestone);
    }
  }

  reducedMotion.addEventListener('change', stopLiftForReducedMotion);
  render();
  window.moonlightBootCurtain?.activate();

  return {
    milestone(name) {
      if (bootMilestones.includes(name)) dispatch('milestone', name);
    },
  };
}
