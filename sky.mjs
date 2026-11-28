import {STUDIO_ORBIT_GAP, studioZones} from './studio-layout.mjs';

const HEADER_HEIGHT = 72;
const FOOTER_HEIGHT = 72;
const BASE_WIDTH = 1440;
const BASE_HEIGHT = 900;
const BASE_MOON_RADIUS = 110;
const MARGIN_UNITS = 140;
const POSE_CLEARANCE = 27;

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

function viewportUnit(width, height) {
  return Math.min(width / BASE_WIDTH, height / BASE_HEIGHT);
}

function studioMoon(promptOpen, width, height, controlsHeight) {
  const moonZone = studioZones(width, promptOpen).moon;
  return {
    center: {
      x: moonZone.x + moonZone.width / 2,
      y: height / 2 - (STUDIO_ORBIT_GAP + controlsHeight) / 2,
    },
    scale: promptOpen ? .68 : 1,
  };
}

function pageMoon(page, width, height, unit) {
  const margin = 80 * unit;
  const radius = BASE_MOON_RADIUS * .5 * unit;
  if (page === 'library') {
    return {center: {x: width - margin, y: HEADER_HEIGHT + radius + POSE_CLEARANCE}, scale: .5};
  }
  if (page === 'history') {
    return {center: {x: margin, y: height - FOOTER_HEIGHT - radius - POSE_CLEARANCE}, scale: .5};
  }
  return {center: {x: margin, y: HEADER_HEIGHT + radius + POSE_CLEARANCE}, scale: .5};
}

function plateFor(page, promptOpen, center, baseCenter, unit) {
  const pagePose = {
    studio: {scale: promptOpen ? .72 : 1, rotate: 0},
    library: {scale: .72, rotate: -18, x: -92 * unit, y: 44 * unit},
    history: {scale: .72, rotate: 14, x: 64 * unit, y: -44 * unit},
    settings: {scale: .72, rotate: 26, x: -54 * unit, y: -78 * unit},
  }[page] ?? {scale: .72, rotate: 0};
  const translate = page === 'studio'
    ? {x: center.x - baseCenter.x, y: center.y - baseCenter.y}
    : {x: pagePose.x, y: pagePose.y};
  const origin = page === 'studio' ? baseCenter : center;
  const transform = [
    `translate3d(${translate.x}px, ${translate.y}px, 0)`,
    `translate(${origin.x}px, ${origin.y}px)`,
    `rotate(${pagePose.rotate}deg)`,
    `scale(${pagePose.scale})`,
    `translate(${-origin.x}px, ${-origin.y}px)`,
  ].join(' ');
  return {
    origin: {...origin},
    translate,
    scale: pagePose.scale,
    rotate: pagePose.rotate,
    transform,
  };
}

export function poseTextRegions(pose, width, height) {
  const mainTop = HEADER_HEIGHT;
  const mainBottom = height - FOOTER_HEIGHT;
  const unit = viewportUnit(width, height);
  const pageMargin = studioZones(width, false).margin;
  const chromeRegions = [
    {x: pageMargin, y: 0, width: width - pageMargin * 2, height: mainTop},
    {x: pageMargin, y: mainBottom, width: width - pageMargin * 2, height: FOOTER_HEIGHT},
  ];
  if (pose.page === 'studio') {
    const zones = studioZones(width, pose.promptOpen);
    const moonControlsTop = pose.moon.center.y + pose.moon.orbitDiameter / 2 + STUDIO_ORBIT_GAP;
    const regions = [
      ...chromeRegions,
      {x: zones.settings.x, y: mainTop, width: zones.settings.width, height: mainBottom - mainTop},
      {
        x: zones.moon.x,
        y: moonControlsTop,
        width: zones.moon.width,
        height: Math.max(0, mainBottom - moonControlsTop),
      },
    ];
    if (pose.promptOpen) {
      regions.push({x: zones.prompt.x, y: mainTop, width: zones.prompt.width, height: mainBottom - mainTop});
    }
    return regions;
  }
  const corner = MARGIN_UNITS * unit + POSE_CLEARANCE;
  const regions = [...chromeRegions];
  if (pose.page === 'library') {
    regions.push({x: pageMargin, y: mainTop, width: Math.max(0, width - pageMargin - corner), height: mainBottom - mainTop});
    return regions;
  }
  regions.push({x: corner, y: mainTop, width: Math.max(0, width - corner - pageMargin), height: mainBottom - mainTop});
  return regions;
}

export function poseFor(page, promptOpen, width, height, {controlsHeight = 56} = {}) {
  if (!(width > 0) || !(height > 0)) throw new RangeError('Viewport dimensions must be positive');
  const normalizedPage = ['studio', 'library', 'history', 'settings'].includes(page) ? page : 'studio';
  const open = normalizedPage === 'studio' && Boolean(promptOpen);
  const unit = viewportUnit(width, height);
  const moonPose = normalizedPage === 'studio'
    ? studioMoon(open, width, height, controlsHeight)
    : pageMoon(normalizedPage, width, height, unit);
  const {center, scale} = moonPose;
  const baseCenter = {x: width * .2, y: height * .4};
  const moon = {
    center,
    scale,
    radius: BASE_MOON_RADIUS * unit * scale,
    diameter: BASE_MOON_RADIUS * 2 * unit,
    orbitDiameter: BASE_MOON_RADIUS * 3 * unit * scale,
  };
  const pose = {
    page: normalizedPage,
    promptOpen: open,
    unit,
    moon,
    plate: plateFor(normalizedPage, open, center, baseCenter, unit),
  };
  pose.textRegions = poseTextRegions(pose, width, height);
  return pose;
}

function number(value) {
  return `${Math.round(value * 100) / 100}px`;
}

function parallaxController(sky, {
  plate,
  moon,
  windowRef = window,
  documentRef = document,
  reduced = windowRef.matchMedia('(prefers-reduced-motion: reduce)'),
} = {}) {
  let frame = 0;
  let currentX = 0;
  let currentY = 0;
  let targetX = 0;
  let targetY = 0;
  let destroyed = false;

  const setOffsets = (plateX, plateY) => {
    plate.style.translate = `${number(plateX)} ${number(plateY)}`;
    moon.style.translate = `${number(-plateX / 2)} ${number(-plateY / 2)}`;
  };

  function stopFrame() {
    if (!frame) return;
    windowRef.cancelAnimationFrame(frame);
    frame = 0;
  }

  function reset() {
    stopFrame();
    currentX = currentY = targetX = targetY = 0;
    setOffsets(0, 0);
  }

  function active() {
    return !destroyed && !documentRef.hidden && !reduced.matches;
  }

  function settle() {
    frame = 0;
    if (!active()) {
      reset();
      return;
    }
    currentX += (targetX - currentX) * .16;
    currentY += (targetY - currentY) * .16;
    if (Math.abs(targetX - currentX) < .025 && Math.abs(targetY - currentY) < .025) {
      currentX = targetX;
      currentY = targetY;
      setOffsets(currentX, currentY);
      return;
    }
    setOffsets(currentX, currentY);
    frame = windowRef.requestAnimationFrame(settle);
  }

  function pointerMove(event) {
    if (!active()) {
      reset();
      return;
    }
    const x = clamp((event.clientX / Math.max(1, windowRef.innerWidth) - .5) * 2, -1, 1);
    const y = clamp((event.clientY / Math.max(1, windowRef.innerHeight) - .5) * 2, -1, 1);
    const distance = Math.hypot(x, y);
    const magnitude = Math.min(1, distance);
    targetX = distance ? x / distance * magnitude * 6 : 0;
    targetY = distance ? y / distance * magnitude * 6 : 0;
    if (!frame && (Math.abs(targetX - currentX) >= .025 || Math.abs(targetY - currentY) >= .025)) {
      frame = windowRef.requestAnimationFrame(settle);
    }
  }

  function visibilityChange() {
    if (!active()) reset();
  }

  windowRef.addEventListener('pointermove', pointerMove, {passive: true});
  documentRef.addEventListener('visibilitychange', visibilityChange);
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', visibilityChange);
  else reduced.addListener?.(visibilityChange);

  return {
    destroy() {
      destroyed = true;
      reset();
      windowRef.removeEventListener('pointermove', pointerMove);
      documentRef.removeEventListener('visibilitychange', visibilityChange);
      if (typeof reduced.removeEventListener === 'function') reduced.removeEventListener('change', visibilityChange);
      else reduced.removeListener?.(visibilityChange);
    },
  };
}

export function mountSky(sky, {
  plate = sky.querySelector('#skyPlate'),
  moon = sky.querySelector('#dial'),
  studio = document.querySelector('#studio'),
  readout = studio?.querySelector('#reading'),
  documentRef = document,
  windowRef = window,
  ResizeObserverRef = ResizeObserver,
  reduced = windowRef.matchMedia('(prefers-reduced-motion: reduce)'),
  initialPage = 'studio',
  initialPromptOpen = false,
} = {}) {
  let page = initialPage;
  let promptOpen = Boolean(initialPromptOpen);
  let observer;
  let readoutExit;
  let activeMotion = 'instant';
  let lastControlsHeight = 56;
  const moonControls = studio?.querySelector('#moonControls');

  function readControlsHeight() {
    const height = moonControls?.getBoundingClientRect().height ?? 0;
    if (height > 0) lastControlsHeight = height;
    return lastControlsHeight;
  }

  function currentPose() {
    return poseFor(page, promptOpen, sky.clientWidth || windowRef.innerWidth,
      sky.clientHeight || windowRef.innerHeight, {controlsHeight: readControlsHeight()});
  }

  function transitionEnded(event) {
    if (event.target === event.currentTarget && event.propertyName === 'transform') activeMotion = 'instant';
  }

  function fadeReadout() {
    if (!readout || reduced.matches || !readout.textContent.trim()) return;
    const bounds = readout.getBoundingClientRect();
    if (!(bounds.width > 0) || !(bounds.height > 0)) return;
    readoutExit?.remove();
    const exit = documentRef.createElement('span');
    readoutExit = exit;
    exit.className = 'sky-reading-exit';
    exit.textContent = readout.textContent;
    exit.style.left = number(bounds.left);
    exit.style.top = number(bounds.top);
    exit.style.width = number(bounds.width);
    exit.style.height = number(bounds.height);
    exit.addEventListener('animationend', () => {
      exit.remove();
      if (readoutExit === exit) readoutExit = null;
    }, {once: true});
    sky.append(exit);
  }

  function moveTo(nextPage, nextPromptOpen = false, motion = 'page') {
    if (nextPage === 'studio') {
      readoutExit?.remove();
      readoutExit = null;
    } else if (page === 'studio' && motion === 'page') {
      fadeReadout();
    }
    page = nextPage;
    promptOpen = Boolean(nextPromptOpen);
    activeMotion = motion === 'instant' || reduced.matches ? 'instant' : motion;
    const pose = currentPose();
    sky.dataset.page = pose.page;
    sky.dataset.prompt = pose.promptOpen ? 'open' : 'closed';
    sky.dataset.motion = motion;
    plate.style.transform = pose.plate.transform;
    moon.style.width = number(pose.moon.diameter);
    moon.style.height = number(pose.moon.diameter);
    moon.style.transform = `translate3d(${number(pose.moon.center.x - pose.moon.radius)}, ${number(pose.moon.center.y - pose.moon.radius)}, 0) scale(${pose.moon.scale})`;
    if (studio) {
      studio.style.setProperty('--moon-orbit-diameter', number(pose.moon.orbitDiameter));
    }
    return pose;
  }

  if (typeof ResizeObserverRef === 'function') {
    observer = new ResizeObserverRef(entries => {
      const viewportChanged = entries.some(entry => entry.target === sky);
      const controlsEntry = entries.find(entry => entry.target === moonControls);
      if (viewportChanged) {
        moveTo(page, promptOpen, 'instant');
        return;
      }
      if (!controlsEntry) return;
      const measuredHeight = controlsEntry.contentRect.height;
      if (!(measuredHeight > 0) || Math.abs(measuredHeight - lastControlsHeight) < .5) return;
      lastControlsHeight = measuredHeight;
      moveTo(page, promptOpen, activeMotion);
    });
    observer.observe(sky);
    if (moonControls) observer.observe(moonControls);
  }

  plate.addEventListener?.('transitionend', transitionEnded);
  moon.addEventListener?.('transitionend', transitionEnded);

  const parallax = parallaxController(sky, {plate, moon, windowRef, documentRef, reduced});
  const pauseAmbient = () => {
    sky.classList.toggle('is-motion-paused', documentRef.hidden || reduced.matches);
    if (reduced.matches) {
      activeMotion = 'instant';
      readoutExit?.remove();
      readoutExit = null;
    }
  };
  documentRef.addEventListener('visibilitychange', pauseAmbient);
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', pauseAmbient);
  else reduced.addListener?.(pauseAmbient);
  pauseAmbient();
  moveTo(page, promptOpen, 'instant');

  return {
    moveTo,
    pose: currentPose,
    destroy() {
      observer?.disconnect();
      parallax.destroy();
      plate.removeEventListener?.('transitionend', transitionEnded);
      moon.removeEventListener?.('transitionend', transitionEnded);
      documentRef.removeEventListener('visibilitychange', pauseAmbient);
      if (typeof reduced.removeEventListener === 'function') reduced.removeEventListener('change', pauseAmbient);
      else reduced.removeListener?.(pauseAmbient);
    },
  };
}
