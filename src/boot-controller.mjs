import {advanceBootState, bootMilestones, bootProgress, bootTimings, createBootState, nextBootDeadline} from './boot-state.mjs';
import {COMPACT_QUERY} from './studio/studio-layout.mjs';

const otherPages = new Set(['library', 'history', 'tools', 'settings', 'libraryRules', 'historyBackup']);

export function bootArcOffset(progress) {
  return 1 - progress;
}

export function bootLiftTimeout(duration, remaining = Infinity) {
  return Math.min(Math.max(0, duration) + 50, Math.max(0, remaining));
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

export function bootTargetVisible(target, width, height, compact) {
  if (!target || target.bottom <= 0 || target.top >= height) return false;
  return !compact || (target.right > 0 && target.left < width);
}

export function startBootCurtain() {
  const root = document.documentElement;
  const curtain = document.getElementById('bootCurtain');
  if (!curtain || !['first', 'repeat'].includes(root.dataset.bootMode)
    || ['lifting', 'done'].includes(root.dataset.bootState)) {
    return {
      milestone(name) {
        if (name === 'app') window.dispatchEvent(new Event('moonlightappready'));
      },
    };
  }

  const startedAt = Number(root.dataset.bootStartedAt ?? performance.now());
  const firstLoad = root.dataset.bootMode === 'first' || root.dataset.bootState === 'visible';
  const visibleAt = Number(root.dataset.bootVisibleAt ?? performance.now());
  let state = createBootState({firstLoad, startedAt, visibleAt});
  let timer;
  let liftTimer;
  let completed = false;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const progressArc = curtain.querySelector('.boot-progress circle');
  const aperture = curtain.querySelector('.boot-aperture');

  function hide() {
    clearTimeout(timer);
    clearTimeout(liftTimer);
    window.removeEventListener('moonlightbootfailure', onBootFailure);
    curtain.removeEventListener('bootwaxend', onWaxEnd);
    curtain.removeEventListener('animationend', finishLift);
    reducedMotion.removeEventListener('change', stopLiftForReducedMotion);
    completed = true;
    if (window.moonlightBootCurtain) window.moonlightBootCurtain.hide();
    else try { curtain.hidePopover?.(); } catch {}
    root.dataset.bootState = 'done';
    delete root.dataset.bootExit;
  }

  function finishLift(event) {
    if ((event.target === aperture && event.animationName === 'boot-flight')
      || (event.target === curtain && event.animationName === 'boot-fade')) hide();
  }

  function stopLiftForReducedMotion(event) {
    if (event.matches && state.phase === 'lifting') hide();
  }

  function onWaxEnd() {
    dispatch('deadline');
  }

  function onBootFailure(event) {
    hide();
    event.preventDefault();
  }

  function show() {
    if (window.moonlightBootCurtain) window.moonlightBootCurtain.show();
    else try { curtain.showPopover?.(); } catch {}
  }

  function aimAtEyepiece() {
    if (state.readyAt === null || reducedMotion.matches || otherPages.has(location.hash.slice(1))) return false;
    const eyepiece = document.querySelector('#sky .aperture');
    const targetRect = eyepiece?.getBoundingClientRect();
    if (!bootTargetVisible(targetRect, innerWidth, innerHeight, matchMedia(COMPACT_QUERY).matches)) return false;

    const flip = bootFlip(aperture?.getBoundingClientRect(), targetRect);
    if (!flip) return false;

    aperture.style.setProperty('--boot-eye-x', `${flip.x}px`);
    aperture.style.setProperty('--boot-eye-y', `${flip.y}px`);
    aperture.style.setProperty('--boot-eye-scale-x', String(flip.scaleX));
    aperture.style.setProperty('--boot-eye-scale-y', String(flip.scaleY));
    curtain.dataset.bootExit = 'eyepiece';
    root.dataset.bootExit = 'eyepiece';
    return true;
  }

  function lift() {
    clearTimeout(timer);
    const deadline = state.visibleAt + bootTimings.maximumVisible;
    if (reducedMotion.matches || performance.now() >= deadline) {
      hide();
      return;
    }

    const style = getComputedStyle(curtain);
    const flightDuration = parseFloat(style.getPropertyValue('--boot-flight-duration')) || 0;
    const flight = bootLiftTimeout(flightDuration) <= deadline - performance.now() && aimAtEyepiece();
    const duration = flight ? flightDuration : parseFloat(style.getPropertyValue('--boot-fade-duration')) || 0;
    root.dataset.bootState = 'lifting';
    curtain.addEventListener('animationend', finishLift);
    // Release input if the exit animation stalls or would run past the curtain deadline.
    liftTimer = setTimeout(hide, bootLiftTimeout(duration, deadline - performance.now()));
  }

  function render() {
    if (completed) return;
    progressArc?.style.setProperty('stroke-dashoffset', String(bootArcOffset(bootProgress(state))));
    if (state.phase === 'lifting') {
      lift();
      return;
    }
    root.dataset.bootState = state.phase;

    if (state.phase === 'visible') show();
    if (state.phase === 'done') {
      hide();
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
    if (state.phase === 'lifting' || state.phase === 'done') return;
    if (state.phase === 'visible') {
      const visibleAt = Math.max(state.visibleAt, Number(root.dataset.bootVisibleAt) || 0);
      const waxPending = curtain.dataset.bootWax === 'pending' || curtain.dataset.bootWax === 'active';
      if (visibleAt !== state.visibleAt || waxPending !== state.waxPending) state = {...state, visibleAt, waxPending};
    }
    const next = advanceBootState(state, event, performance.now(), milestone);
    if (next === state) {
      if (event === 'deadline') render();
      return;
    }
    const becameReady = state.readyAt === null && next.readyAt !== null;
    state = next;
    if (event === 'milestone' && milestone === 'app' && root.dataset.bootState === 'visible') {
      window.moonlightBootCurtain?.raise();
    }
    render();
    // Notify after rendering because ready() can dispatch bootwaxend synchronously.
    if (becameReady) window.moonlightBootCurtain?.ready?.();
  }

  curtain.addEventListener('bootwaxend', onWaxEnd);
  window.addEventListener('moonlightbootfailure', onBootFailure, {once: true});
  reducedMotion.addEventListener('change', stopLiftForReducedMotion);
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

  render();
  window.moonlightBootCurtain?.activate();

  return {
    milestone(name) {
      if (!bootMilestones.includes(name)) return;
      dispatch('milestone', name);
      if (name === 'app') window.dispatchEvent(new Event('moonlightappready'));
    },
  };
}
