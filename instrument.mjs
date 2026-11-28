// The fixed plate layers three engraved arcs: a graduated dial, the setting-star rete, and a
// broad sweep. Setting stars and their short pointer belong to the moving moon layer.
import {
  illumination, moonInks, oklabToSrgb, phaseIndex, phaseNames,
  WASH_POOL_CORE, WASH_POOL_EDGE, WASH_POOL_OPACITY, WASH_POOL_RADIUS,
} from './moon-surface.mjs';
import {mountMoon} from './moon-gl.mjs';

const D2R = Math.PI / 180;
const f = value => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const polar = (r, degrees) => [r * Math.sin(degrees * D2R), -r * Math.cos(degrees * D2R)];

const BASE_MOON_RADIUS = 110;
const referenceMoon = (width, height) => ({x: width * .2, y: height * .4});

export function plateGeometry(width, height) {
  const unit = Math.min(width / 1440, height / 900);
  const moon = referenceMoon(width, height);
  return {
    width,
    height,
    unit,
    moon,
    ringA: {x: moon.x + 467 * unit, y: moon.y + 377 * unit, radius: 707 * unit},
    ringB: {x: moon.x + 196 * unit, y: moon.y + 488 * unit, radius: 402 * unit},
    arcC: {x: moon.x + 461 * unit, y: moon.y - 996 * unit, radius: 1310 * unit},
  };
}

// Sparse, deterministic stars cover the viewport and do not vary with the cast.
export function catalogue(count = 72, width = 1440, height = 900) {
  let state = 20261127;
  const random = () => ((state = Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9 | 0) >>> 0) / 4294967296;
  return Array.from({length: count}, () => {
    const x = random() * width;
    const y = random() * height;
    const size = .45 + random() ** 5 * 1.35;
    const delay = random() * 8;
    return {x, y, size, delay};
  });
}

export const starAngle = (index, count) => count <= 1 ? 0 : index * 360 / count;
export const starRadius = () => BASE_MOON_RADIUS * 1.5;

function backgroundStarMarkup(width, height) {
  return catalogue(72, width, height).map(({x, y, size, delay}, index) => {
    const twinkle = index % 9 === 0 ? ' sky-star-twinkle' : '';
    return `<circle class="sky-star${twinkle}" cx="${f(x)}" cy="${f(y)}" r="${f(size)}" style="--twinkle-delay:${f(delay)}s"/>`;
  }).join('');
}

function ringATicks(ring, unit) {
  let ticks = '';
  for (let degrees = 0; degrees < 360; degrees++) {
    const length = (degrees % 10 === 0 ? 16 : degrees % 5 === 0 ? 10 : 5) * unit;
    const [x1, y1] = polar(ring.radius - length, degrees);
    const [x2, y2] = polar(ring.radius, degrees);
    ticks += `M${f(ring.x + x1)} ${f(ring.y + y1)}L${f(ring.x + x2)} ${f(ring.y + y2)}`;
  }
  return ticks;
}

function ringANumbers(ring, unit) {
  return Array.from({length: 12}, (_, index) => {
    const degrees = index * 30;
    const [x, y] = polar(ring.radius + 32 * unit, degrees);
    return `<text class="limb-num" x="${f(ring.x + x)}" y="${f(ring.y + y)}">${degrees}</text>`;
  }).join('');
}

export function settingOrbitGeometry(width, height) {
  const unit = Math.min(width / 1440, height / 900);
  const moonRadius = BASE_MOON_RADIUS * unit;
  return {
    width: moonRadius * 2,
    height: moonRadius * 2,
    unit,
    center: {x: moonRadius, y: moonRadius},
    moonRadius,
    radius: moonRadius * 1.5,
    pointerStartRadius: moonRadius * 1.12,
    pointerEndRadius: moonRadius * 1.42,
  };
}

function starMarkup(keys, orbit) {
  return keys.map((key, index) => {
    const angle = starAngle(index, keys.length);
    const [x, y] = polar(orbit.radius, angle);
    return `<g class="star" data-key="${key}" transform="translate(${f(orbit.center.x + x)} ${f(orbit.center.y + y)}) rotate(${f(angle)})">
      <path class="star-flame" d="M-2.6 -5Q0 -8 0 -16Q0 -8 2.6 -5Z"/>
      <circle class="star-ping" r="5"/>
      <circle class="star-dot" r="4"/>
    </g>`;
  }).join('');
}

function ruleMarkup(orbit) {
  const {center, pointerStartRadius, pointerEndRadius, radius} = orbit;
  const bodyWidth = 2.6 * orbit.unit;
  const startY = center.y - pointerStartRadius;
  const endY = center.y - pointerEndRadius;
  const sightY = center.y - radius;
  return `<g class="rule">
    <path class="rule-body" d="M${f(center.x - bodyWidth)} ${f(startY)}L${f(center.x)} ${f(endY)}L${f(center.x + bodyWidth)} ${f(startY)}Z"/>
    <path class="rule-fid" d="M${f(center.x)} ${f(startY)}V${f(endY)}"/>
    <g class="rule-sight"><circle class="sight-ring" cx="${f(center.x)}" cy="${f(sightY)}" r="9"/><circle class="sight-dot" cx="${f(center.x)}" cy="${f(sightY)}" r="3.5"/></g>
  </g>`;
}

function orbitMarkup(keys, width, height) {
  const orbit = settingOrbitGeometry(width, height);
  return `<svg class="setting-orbit-layer" viewBox="0 0 ${f(orbit.width)} ${f(orbit.height)}" aria-hidden="true" focusable="false">
    <circle class="setting-orbit" cx="${f(orbit.center.x)}" cy="${f(orbit.center.y)}" r="${f(orbit.radius)}"/>
    <g class="setting-stars">${starMarkup(keys, orbit)}</g>
    ${ruleMarkup(orbit)}
  </svg>`;
}

function plateMarkup(width, height) {
  const geometry = plateGeometry(width, height);
  const {ringA, ringB, arcC, unit} = geometry;
  const viewBox = `0 0 ${f(width)} ${f(height)}`;
  const ringAStyle = `--ring-a-x:${f(ringA.x)}px;--ring-a-y:${f(ringA.y)}px`;
  const ringBStyle = `--ring-b-x:${f(ringB.x)}px;--ring-b-y:${f(ringB.y)}px`;
  return `<svg class="plate-svg" viewBox="${viewBox}" aria-hidden="true" focusable="false">
    <g class="ring-a-motion" style="${ringAStyle}">
      <circle class="en en-ring" cx="${f(ringA.x)}" cy="${f(ringA.y)}" r="${f(ringA.radius)}"/>
      <circle class="en en-ring-fine" cx="${f(ringA.x)}" cy="${f(ringA.y)}" r="${f(ringA.radius - 10 * unit)}"/>
      <path class="en en-tick" d="${ringATicks(ringA, unit)}"/>
      ${ringANumbers(ringA, unit)}
    </g>
    <circle class="en en-arc-c" cx="${f(arcC.x)}" cy="${f(arcC.y)}" r="${f(arcC.radius)}"/>
  </svg>
  <div class="drift" style="${ringBStyle}">
    <div class="rete" style="${ringBStyle}">
      <svg class="rete-svg" viewBox="${viewBox}" aria-hidden="true" focusable="false">
        <circle class="en en-ring-b" cx="${f(ringB.x)}" cy="${f(ringB.y)}" r="${f(ringB.radius)}"/>
        <circle class="en en-ring-b-fine" cx="${f(ringB.x)}" cy="${f(ringB.y)}" r="${f(ringB.radius - 12 * unit)}"/>
      </svg>
    </div>
  </div>
`;
}

// A seed's own sky, in [0, 1): salt 1 the moon's phase, 2 the rete, 3 the rule at rest.
export function seedUnit(seed, salt) {
  let h = 2166136261 ^ salt;
  for (const character of String(seed ?? '')) h = Math.imul(h ^ character.charCodeAt(0), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// The phase stays between a young crescent and an old one, so the moon is never fully dark at rest.
export const phaseOf = seed => Math.PI * (.32 + 1.36 * seedUnit(seed, 1));
// A cast's seed fixes its settled terminator tilt; lunation interpolates toward this value.
export const tiltOf = seed => -40 + 80 * seedUnit(seed, 4);
export const reteOf = seed => 360 * seedUnit(seed, 2);
export const restOf = seed => 360 * seedUnit(seed, 3);

// The rete only ever turns forward, and by more than `minimum` degrees, so a new cast reads as a turn.
export function forwardTurn(current, target, minimum = 100) {
  let delta = ((target - current) % 360 + 360) % 360;
  while (delta < minimum) delta += 360;
  return current + delta;
}

// The rule takes the short way round.
export function nearestTurn(current, target) {
  return current + ((target - current) % 360 + 540) % 360 - 180;
}

const TAU = Math.PI * 2;

function renderedRotation(element, fallback) {
  const value = getComputedStyle(element).rotate;
  const degrees = /^(-?(?:\d+(?:\.\d*)?|\.\d+))deg$/.exec(value);
  return degrees ? Number(degrees[1]) : fallback;
}

export function phaseLitPath(phase, radius = 48) {
  const normalized = ((phase % TAU) + TAU) % TAU;
  const waxing = normalized < Math.PI;
  const outerSweep = waxing ? 1 : 0;
  const innerSweep = waxing
    ? Number(normalized > Math.PI / 2)
    : Number(normalized > Math.PI * 1.5);
  const terminatorRadius = f(Math.abs(Math.cos(normalized)) * radius);
  const top = f(50 - radius);
  const bottom = f(50 + radius);
  return `M50 ${top}A${radius} ${radius} 0 0 ${outerSweep} 50 ${bottom}A${terminatorRadius} ${radius} 0 0 ${innerSweep} 50 ${top}Z`;
}

function phaseMoonMarkup() {
  return `<svg class="moon-phase-svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
    <defs>
      <path id="moon-phase-shape" d="${phaseLitPath(Math.PI)}"/>
      <clipPath id="moon-phase-disc-clip"><circle cx="50" cy="50" r="48"/></clipPath>
      <filter id="moon-phase-soft-edge" x="-0.1" y="-0.1" width="1.2" height="1.2">
        <feGaussianBlur stdDeviation=".38"/>
      </filter>
      <mask id="moon-phase-wash-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
        <use href="#moon-phase-shape" fill="white" filter="url(#moon-phase-soft-edge)"/>
      </mask>
      ${WASH_POOL_RADIUS.map((_, index) => `<radialGradient id="moon-phase-pool-${index}" cx=".5" cy=".5" r=".5">
        <stop offset="0"/>
        <stop offset="${WASH_POOL_CORE / WASH_POOL_EDGE}"/>
        <stop offset=".64"/>
        <stop class="moon-phase-pool-stop" offset="1" stop-opacity="0"/>
      </radialGradient>`).join('')}
    </defs>
    <circle class="moon-phase-dark" cx="50" cy="50" r="48"/>
    <use class="moon-phase-lit" href="#moon-phase-shape" opacity="0"/>
    <g class="moon-phase-wash" clip-path="url(#moon-phase-disc-clip)" mask="url(#moon-phase-wash-mask)">
      <circle class="moon-phase-ground" cx="50" cy="50" r="48"/>
      ${WASH_POOL_RADIUS.map((_, index) => `<circle class="moon-phase-pool" data-pool="${index}" fill="url(#moon-phase-pool-${index})"/>`).join('')}
    </g>
    <circle class="moon-phase-limb" cx="50" cy="50" r="48"/>
  </svg>`;
}

export function instrumentReadingText(phase, text, sighting, tilt = 0) {
  const pct = illumination(phase);
  const roundedTilt = Math.round(tilt);
  const tiltText = roundedTilt < 0 ? `−${Math.abs(roundedTilt)}` : String(roundedTilt);
  const reading = text('{name} · 照明 {pct}% · 倾角 {tilt}°', {
    name: text(pct === 0 ? '新月' : phaseNames[phaseIndex(phase)]),
    pct,
    tilt: tiltText,
  });
  return sighting ? `${reading} · ${sighting}` : reading;
}

// Bind the instrument to its markup: `#dial` holds the moon and setting-star orbit, while `#skyPlate`
// holds the engraved plate. text(key, params) translates; label(key) names an attribute.
export function mountInstrument(dial, {
  keys,
  text,
  label,
  plate: plateTarget,
  reading: readingTarget,
  settledReading: settledReadingTarget,
  onFirstFrame = () => {},
} = {}) {
  const aperture = dial.querySelector('.aperture');
  const plate = plateTarget ?? document.querySelector('#skyPlate');
  const reading = readingTarget ?? document.querySelector('#reading') ?? dial.querySelector('.reading');
  const settledReading = settledReadingTarget ?? document.querySelector('#settledReading');
  const lockedKeys = new Set();
  const angles = {rete: 0, rule: 0};
  const turn = (element, angle) => { element.style.rotate = `${f(angle)}deg`; };
  let seed = '';
  let activeKey = null;
  let active = null;
  let drift;
  let rete;
  let rule;
  let stars = new Map();

  function viewportSize(width, height) {
    return {
      width: width || plate.clientWidth || window.innerWidth,
      height: height || plate.clientHeight || window.innerHeight,
    };
  }

  function buildPlate(width, height) {
    const size = viewportSize(width, height);
    const sky = plate.closest('#sky');
    if (sky) {
      let starField = sky.querySelector(':scope > .sky-stars-background');
      if (!starField) {
        sky.insertAdjacentHTML('afterbegin', '<svg class="sky-stars-background" aria-hidden="true" focusable="false"></svg>');
        starField = sky.querySelector(':scope > .sky-stars-background');
      }
      starField.setAttribute('viewBox', `0 0 ${f(size.width)} ${f(size.height)}`);
      starField.replaceChildren();
      starField.insertAdjacentHTML('afterbegin', backgroundStarMarkup(size.width, size.height));
    }
    const previousDrift = drift ? renderedRotation(drift, 0) : 0;
    const previousRete = (rete ? renderedRotation(rete, angles.rete) : angles.rete) + previousDrift;
    const previousRule = rule ? renderedRotation(rule, angles.rule) : angles.rule;
    plate.replaceChildren();
    plate.insertAdjacentHTML('afterbegin', plateMarkup(size.width, size.height));
    drift = plate.querySelector('.drift');
    rete = plate.querySelector('.rete');
    dial.querySelector('.setting-orbit-layer')?.remove();
    dial.insertAdjacentHTML('beforeend', orbitMarkup(keys, size.width, size.height));
    const orbitLayer = dial.querySelector('.setting-orbit-layer');
    rule = orbitLayer.querySelector('.rule');
    stars = new Map([...orbitLayer.querySelectorAll('.star')].map(star => [star.dataset.key, star]));
    active = activeKey ? stars.get(activeKey) ?? null : null;
    for (const key of lockedKeys) stars.get(key)?.classList.add('is-fixed');
    active?.classList.add('is-active');
    if (active) rule.classList.add('is-sighting');
    const geometry = plateGeometry(size.width, size.height);
    for (const element of [drift, rete]) {
      element.style.transformOrigin = `${f(geometry.ringB.x)}px ${f(geometry.ringB.y)}px`;
    }
    rule.style.transformBox = 'view-box';
    rule.style.transformOrigin = '50% 50%';
    turn(rete, previousRete);
    turn(rule, previousRule);
    angles.rete = previousRete;
    angles.rule = previousRule;
  }

  if (!aperture || !reading || !settledReading) throw new TypeError('The sky needs an aperture and both moon readouts');
  aperture.insertAdjacentHTML('beforeend', phaseMoonMarkup());
  buildPlate();
  new ResizeObserver(([{contentRect}]) => buildPlate(contentRect.width, contentRect.height)).observe(plate);
  const forcedColors = matchMedia('(forced-colors: active)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let moon = null;
  let firstFrameReported = false;
  const reportFirstFrame = () => {
    if (firstFrameReported) return;
    firstFrameReported = true;
    onFirstFrame();
  };
  const phaseMoon = aperture.querySelector('.moon-phase-lit');
  const phaseShape = aperture.querySelector('#moon-phase-shape');
  const phaseWash = aperture.querySelector('.moon-phase-wash');
  const phaseGround = aperture.querySelector('.moon-phase-ground');
  const phasePools = [...aperture.querySelectorAll('.moon-phase-pool')];
  const phaseGradients = phasePools.map(pool => aperture.querySelector(`#moon-phase-pool-${pool.dataset.pool}`));
  let currentPhase = Math.PI;
  let currentTilt = 0;
  let moonState = {phase: currentPhase, tilt: currentTilt};

  function updatePhaseShape(phase, tilt = currentTilt) {
    currentPhase = phase;
    currentTilt = tilt;
    const path = phaseLitPath(phase);
    const rotation = `rotate(${-tilt} 50 50)`;
    if (phaseShape.getAttribute('d') !== path) phaseShape.setAttribute('d', path);
    if (phaseShape.getAttribute('transform') !== rotation) phaseShape.setAttribute('transform', rotation);
    const opacity = forcedColors.matches ? '1' : '0';
    const display = forcedColors.matches ? 'none' : 'inline';
    if (phaseMoon.getAttribute('opacity') !== opacity) phaseMoon.setAttribute('opacity', opacity);
    if (phaseWash.getAttribute('display') !== display) phaseWash.setAttribute('display', display);
  }

  function renderPhase(phase, tilt = currentTilt) {
    updatePhaseShape(phase, tilt);
    if (!active) reading.textContent = instrumentReadingText(phase, text, undefined, tilt);
  }

  const rgb = ink => `rgb(${oklabToSrgb(ink).map(Math.round).join(' ')})`;

  function renderFallback(view, night, paperNight) {
    updatePhaseShape(view.phase, view.tilt);
    if (forcedColors.matches) return;
    const inks = moonInks(view.tones, night, paperNight);
    phaseGround.setAttribute('fill', rgb(inks.highland));
    for (let index = 0; index < phasePools.length; index++) {
      const pool = phasePools[index];
      const point = view.pools[index];
      if (!point) {
        pool.setAttribute('r', '0');
        continue;
      }
      const [x, y, radius] = point;
      pool.setAttribute('cx', String(50 + x * 48));
      pool.setAttribute('cy', String(50 - y * 48));
      pool.setAttribute('r', String(48 * radius * WASH_POOL_EDGE));
      const color = rgb(inks.pools[index]);
      const [core, inner, shoulder, edge] = phaseGradients[index].querySelectorAll('stop');
      for (const stop of [core, inner, shoulder, edge]) stop.setAttribute('stop-color', color);
      core.setAttribute('stop-opacity', String(WASH_POOL_OPACITY[index]));
      inner.setAttribute('stop-opacity', String(WASH_POOL_OPACITY[index]));
      shoulder.setAttribute('stop-opacity', String(WASH_POOL_OPACITY[index] * .58));
    }
  }

  // Accessible text uses the cast's destination phase, independent of visual phase frames.
  function readSettled(sighting) {
    settledReading.textContent = instrumentReadingText(moonState.phase, text, sighting, moonState.tilt);
  }

  if (!forcedColors.matches) moon = mountMoon(aperture, {
    pointer: dial, onPhase: renderPhase, onFallback: renderFallback, onFirstFrame: reportFirstFrame,
  });

  forcedColors.addEventListener('change', () => {
    renderPhase(currentPhase, currentTilt);
    if (forcedColors.matches || moon) return;
    moon = mountMoon(aperture, {pointer: dial, onPhase: renderPhase, onFallback: renderFallback});
    moon.show({...moonState, phase: currentPhase}, 'instant');
  });

  function showMoon(state, kind) {
    moonState = state;
    if (!moon && !forcedColors.matches) moon = mountMoon(aperture, {pointer: dial, onPhase: renderPhase, onFallback: renderFallback});
    if (moon) moon.show(state, kind);
    else renderPhase(state.phase, state.tilt);
  }

  const driftAngle = () => renderedRotation(drift, 0);

  function rest() {
    active?.classList.remove('is-active');
    active = null;
    activeKey = null;
    rule.classList.remove('is-sighting');
    const visibleRule = renderedRotation(rule, angles.rule);
    angles.rule = nearestTurn(visibleRule, restOf(seed));
    turn(rule, angles.rule);
    renderPhase(currentPhase);
    readSettled();
  }

  function focus(key) {
    const star = stars.get(key);
    if (!star) return;
    const index = keys.indexOf(key);
    const angle = starAngle(index, keys.length);
    const visibleRule = renderedRotation(rule, angles.rule);
    angles.rule = nearestTurn(visibleRule, angle);
    turn(rule, angles.rule);
    if (active !== star) {
      active?.classList.remove('is-active');
      star.classList.add('is-active');
      active = star;
    }
    activeKey = key;
    rule.classList.add('is-sighting');
    const sighted = ((angle % 360) + 360) % 360;
    const sighting = text('{label} · {deg}°', {label: label(key), deg: sighted.toFixed(1)});
    reading.textContent = sighting;
    readSettled(sighting);
  }

  function ping(key) {
    const star = stars.get(key);
    if (!star || reduced.matches) return;
    star.classList.remove('ping');
    void star.getBoundingClientRect();
    star.classList.add('ping');
  }

  // kind: 'first' places everything at once; 'cast' turns the rete and runs a lunation;
  // 'edit' re-tints the moon if its palette changes. Restoring a different
  // seed places its sky directly, without giving the restore a new cast's lunation.
  function cast({seed: next, colors, kind}) {
    const changedSeed = seed !== String(next ?? '');
    seed = String(next ?? '');
    const phase = phaseOf(seed);
    const tilt = tiltOf(seed);
    if (kind === 'first') {
      currentPhase = phase;
      angles.rete = reteOf(seed) - driftAngle();
      angles.rule = restOf(seed);
      turn(rete, angles.rete);
      turn(rule, angles.rule);
      renderPhase(phase, tilt);
      showMoon({phase, tilt, seed, colors}, 'instant');
      if (forcedColors.matches) requestAnimationFrame(() => requestAnimationFrame(reportFirstFrame));
      // Commit the first placement before the transitions are allowed to run.
      void dial.offsetWidth;
      plate.classList.add('is-placed');
    } else if (kind === 'cast') {
      const sidereal = driftAngle();
      const visibleRete = renderedRotation(rete, angles.rete) + sidereal;
      angles.rete = forwardTurn(visibleRete, reteOf(seed)) - sidereal;
      turn(rete, angles.rete);
      showMoon({phase, tilt, seed, colors}, 'lunation');
    } else if (kind === 'restore' && changedSeed) {
      const sidereal = driftAngle();
      angles.rete = reteOf(seed) - sidereal;
      rete.style.transitionProperty = 'none';
      turn(rete, angles.rete);
      void rete.getBoundingClientRect();
      rete.style.removeProperty('transition-property');
      showMoon({phase, tilt, seed, colors}, 'instant');
    } else {
      showMoon({phase, tilt, seed, colors}, 'retint');
    }
    // A row still being read keeps its star sighted after the rete turns.
    if (active) focus(active.dataset.key);
    else rest();
  }

  function locks(locked) {
    for (const [key, star] of stars) star.classList.toggle('is-fixed', locked.includes(key));
    lockedKeys.clear();
    for (const key of locked) lockedKeys.add(key);
    plate.setAttribute('aria-label', text('星盘：{n} 颗设定星，其中 {locked} 颗已锁定', {n: keys.length, locked: locked.length}));
  }

  function refreshLanguage() {
    if (active) focus(active.dataset.key);
    else {
      renderPhase(currentPhase);
      readSettled();
    }
    locks([...lockedKeys]);
  }

  function themeChanged() {
    moon?.themeChanged();
  }

  return {cast, focus, rest, ping, locks, refreshLanguage, themeChanged};
}
