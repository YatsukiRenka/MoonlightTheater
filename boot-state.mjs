export const bootMilestones = Object.freeze(['dom', 'fonts', 'app', 'moon']);

export const bootTimings = Object.freeze({
  delayedShow: 300,
  minimumVisible: 1200,
  maximumVisible: 6000,
});

export function createBootState({firstLoad, startedAt, visibleAt = startedAt}) {
  return {
    phase: firstLoad ? 'visible' : 'pending',
    startedAt,
    visibleAt,
    readyAt: null,
    milestones: Object.fromEntries(bootMilestones.map(name => [name, false])),
  };
}

export function advanceBootState(state, event, now, milestone) {
  if (state.phase === 'done' || state.phase === 'lifting') return state;

  let next = state;
  if (event === 'milestone' && bootMilestones.includes(milestone) && !state.milestones[milestone]) {
    const milestones = {...state.milestones, [milestone]: true};
    const readyAt = bootMilestones.every(name => milestones[name]) ? now : state.readyAt;
    next = {...state, milestones, readyAt};
  } else if (event === 'delay' && state.phase === 'pending') {
    const readyBeforeDelay = state.readyAt !== null && state.readyAt <= state.startedAt + bootTimings.delayedShow;
    next = !readyBeforeDelay
      ? {...state, phase: 'visible', visibleAt: now}
      : {...state, phase: 'done'};
  } else if (event === 'deadline' && state.phase === 'visible') {
    const elapsed = now - state.visibleAt;
    if (elapsed >= bootTimings.maximumVisible
      || (state.readyAt !== null && elapsed >= bootTimings.minimumVisible)) {
      next = {...state, phase: 'lifting'};
    }
  }

  if (next.phase === 'visible' && next.readyAt !== null
    && now - next.visibleAt >= bootTimings.minimumVisible) {
    return {...next, phase: 'lifting'};
  }
  return next;
}

export function bootProgress(state) {
  let complete = 0;
  for (const name of bootMilestones) {
    if (!state.milestones[name]) break;
    complete++;
  }
  return complete / bootMilestones.length;
}

export function nextBootDeadline(state) {
  if (state.phase === 'pending') return state.startedAt + bootTimings.delayedShow;
  if (state.phase !== 'visible') return null;
  return state.readyAt === null
    ? state.visibleAt + bootTimings.maximumVisible
    : state.visibleAt + bootTimings.minimumVisible;
}
