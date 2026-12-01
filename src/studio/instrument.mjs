// The old astrolabe at page scale: one plate with its rete, and the moon at the plate's zenith.
import {
  illumination, moonInks, oklabToSrgb, phaseIndex, phaseNames,
  WASH_POOL_CORE, WASH_POOL_EDGE, WASH_POOL_OPACITY, WASH_POOL_RADIUS,
} from '../sky/moon-surface.mjs';
import {mountMoon} from '../sky/moon-gl.mjs';
import {SKY_TUNING} from '../sky/sky-poses.mjs';

const D2R = Math.PI / 180;
const f = value => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};
const escapeAttribute = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

const polar = (r, degrees) => [r * Math.sin(degrees * D2R), -r * Math.cos(degrees * D2R)];

const OLD_PLATE = {limbIn: 440, limbOut: 496, zenith: 230};
const OBLIQUITY = 23.44;
const {radii} = SKY_TUNING;
const T = degrees => Math.tan(degrees * D2R);
const projectionRadius = OLD_PLATE.limbIn / T((90 + OBLIQUITY) / 2);
const colatitude = 2 * Math.atan(OLD_PLATE.zenith / projectionRadius);
const latitude = Math.PI / 2 - colatitude;
const oldTropicRadius = projectionRadius * T((90 - OBLIQUITY) / 2);

const circle = (cx, cy, radius) =>
  `M${f(cx - radius)} ${f(cy)}a${f(radius)} ${f(radius)} 0 1 0 ${f(2 * radius)} 0a${f(radius)} ${f(radius)} 0 1 0 ${f(-2 * radius)} 0`;

export function catalogue(count = 150, width = 1440, height = 900) {
  let state = 20261127;
  const random = () => ((state = Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9 | 0) >>> 0) / 4294967296;
  return Array.from({length: count}, () => ({
    x: random() * width,
    y: random() * height,
    size: .55 + random() ** 5 * 2.2,
    delay: random() * 8,
  }));
}

export const starAngle = (index, count) => count <= 1 ? 0 : index * 360 / count;

const twinkles = (_, index) => index % 9 === 0;

function backgroundStarMarkup(width, height) {
  return catalogue(150, width, height).filter((star, index) => !twinkles(star, index)).map(({x, y, size}) =>
    `<circle class="sky-star" cx="${f(x / width * 100)}%" cy="${f(y / height * 100)}%" r="${f(size)}px"/>`).join('');
}

// A fading SVG circle repaints the whole star field every frame; a fading element does not.
function twinklingStarMarkup(width, height) {
  return catalogue(150, width, height).filter(twinkles).map(({x, y, size, delay}) =>
    `<i class="sky-star-twinkle" style="left:${f(x / width * 100)}%;top:${f(y / height * 100)}%;width:${f(2 * size)}px;height:${f(2 * size)}px;--twinkle-delay:${f(delay)}s"></i>`).join('');
}

// Tick marks from `from` to `from + length(degrees)` along each radius.
function tickPath(from, step, length) {
  let path = '';
  for (let degrees = 0; degrees < 360; degrees += step) {
    const [x1, y1] = polar(from, degrees);
    const [x2, y2] = polar(from + length(degrees), degrees);
    path += `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`;
  }
  return path;
}

function almucantar(altitude) {
  const zenithDistance = Math.PI / 2 - altitude * D2R;
  const first = projectionRadius * Math.tan((colatitude + zenithDistance) / 2);
  const second = projectionRadius * Math.tan((colatitude - zenithDistance) / 2);
  return {cy: -(first + second) / 2, radius: Math.abs(first - second) / 2};
}

// The plate: the old engraving in its own units (pole at the origin, zenith straight above it).
function plateFaceMarkup() {
  const {limbIn, limbOut} = OLD_PLATE;
  const zenithY = -projectionRadius * Math.tan(colatitude / 2);
  const nadirY = projectionRadius * Math.tan((Math.PI / 2 + latitude) / 2);
  const half = (nadirY - zenithY) / 2;
  const middle = (nadirY + zenithY) / 2;
  const horizon = almucantar(0);
  const rings = altitudes => altitudes.map(altitude => {
    const ring = almucantar(altitude);
    return circle(0, ring.cy, ring.radius);
  }).join('');
  const azimuths = [15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165].map(azimuth => {
    const cx = half / Math.tan(azimuth * D2R);
    const radius = Math.hypot(cx, half);
    return circle(cx, middle, radius) + circle(-cx, middle, radius);
  }).join('');
  const twilight = almucantar(-18);
  const ticks = tickPath(limbIn, 1, degrees => degrees % 10 === 0 ? 16 : degrees % 5 === 0 ? 10 : 5);
  let dots = '';
  for (let degrees = 10; degrees < 360; degrees += 10) {
    if (degrees % 30 === 0) continue;
    const [x, y] = polar(limbIn + 30, degrees);
    dots += circle(x, y, 1.1);
  }
  const numbers = Array.from({length: 12}, (_, index) => {
    const degrees = index * 30;
    return `<text class="limb-num" transform="rotate(${degrees}) translate(0 ${-(limbIn + 32)})">${degrees}</text>`;
  }).join('');
  return `<svg class="plate-face" viewBox="${-limbOut} ${-limbOut} ${2 * limbOut} ${2 * limbOut}" aria-hidden="true" focusable="false">
    <defs>
      <clipPath id="instrument-plate-edge"><circle r="${limbIn}"/></clipPath>
      <clipPath id="instrument-plate-sky"><path d="${circle(0, horizon.cy, horizon.radius)}"/></clipPath>
    </defs>
    <g clip-path="url(#instrument-plate-edge)">
      <path class="en en-axis" d="M0 ${-limbIn}V${limbIn}M${-limbIn} 0H${limbIn}"/>
      <path class="en en-tropic" d="${circle(0, 0, oldTropicRadius)}${circle(0, 0, projectionRadius)}"/>
      <g clip-path="url(#instrument-plate-sky)">
        <path class="en en-fine" d="${rings([5, 15, 25, 35, 45, 55, 65, 75, 85])}"/>
        <path class="en en-alm" d="${rings([10, 20, 30, 40, 50, 60, 70, 80])}"/>
        <path class="en en-az" d="${azimuths}"/>
      </g>
      <path class="en en-horizon" d="${circle(0, horizon.cy, horizon.radius)}"/>
      <path class="en en-twilight" d="${circle(0, twilight.cy, twilight.radius)}"/>
    </g>
    <path class="en en-ring" d="${circle(0, 0, limbIn)}${circle(0, 0, limbOut)}"/>
    <path class="en en-ring-fine" d="${circle(0, 0, limbIn + 20)}"/>
    <path class="en en-tick" d="${ticks}"/><path class="en en-dot" d="${dots}"/>${numbers}
  </svg>`;
}

// The rete: the eccentric ecliptic ring, turning about the pole inside the limb.
function reteMarkup() {
  const {limbIn, limbOut} = OLD_PLATE;
  const eclipticRadius = (limbIn + oldTropicRadius) / 2;
  const eclipticY = -(limbIn - oldTropicRadius) / 2;
  let ticks = '';
  for (let degrees = 0; degrees < 360; degrees += 5) {
    const length = degrees % 30 === 0 ? 12 : 5;
    const [x1, y1] = polar(eclipticRadius - 12, degrees);
    const [x2, y2] = polar(eclipticRadius - 12 + length, degrees);
    ticks += `M${f(x1)} ${f(y1 + eclipticY)}L${f(x2)} ${f(y2 + eclipticY)}`;
  }
  return `<svg class="rete gear-spin" viewBox="${-limbOut} ${-limbOut} ${2 * limbOut} ${2 * limbOut}" aria-hidden="true" focusable="false">
    <path class="en en-ecl" d="${circle(0, eclipticY, eclipticRadius)}${circle(0, eclipticY, eclipticRadius - 12)}"/>
    <path class="en en-ecl-tick" d="${ticks}"/>
  </svg>`;
}

// One element holds the whole instrument: it moves and turns as a piece, and the rete turns inside it.
function plateMarkup() {
  return `<div class="sky-gear" data-gear="plate" style="--gear-radius:${radii.limb}px">${plateFaceMarkup()}${reteMarkup()}</div>`;
}

function starMarkup(keys) {
  return keys.map((key, index) => {
    const angle = starAngle(index, keys.length);
    const radius = radii.orbit;
    return `<g class="star" data-key="${escapeAttribute(key)}" transform="rotate(${f(angle)})">
      <path class="star-flame" d="M-2.6 ${-(radius - 20)}Q0 ${-(radius - 9)} 0 ${-(radius - 5)}Q0 ${-(radius - 9)} 2.6 ${-(radius - 20)}Z"/>
      <circle class="star-ping" cy="${-radius}" r="5"/>
      <circle class="star-dot" cy="${-radius}" r="4"/>
    </g>`;
  }).join('');
}

function ruleMarkup() {
  const start = radii.face * 1.12;
  const end = radii.face * 1.42;
  const radius = radii.orbit;
  return `<g class="rule">
    <path class="rule-body" d="M-2.6 ${-start}L0 ${-end}L2.6 ${-start}Z"/>
    <path class="rule-fid" d="M0 ${-start}V${-end}"/>
    <g class="rule-sight"><circle class="sight-ring" cy="${-radius}" r="9"/><circle class="sight-dot" cy="${-radius}" r="3.5"/></g>
  </g>`;
}

// Rotating the ticks is enough to show the turn. Unrotated rims keep exact screen bounds.
export function moonMechanismMarkup(keys) {
  const radius = radii.m;
  const diameter = 2 * radii.face;
  let ticks = '';
  for (let degrees = 0; degrees < 360; degrees++) {
    const length = degrees % 30 === 0 ? 8 : degrees % 10 === 0 ? 5 : 2.5;
    const [x1, y1] = polar(radius - length, degrees);
    const [x2, y2] = polar(radius, degrees);
    ticks += `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`;
  }
  return `<svg class="moon-mechanism" viewBox="0 0 ${diameter} ${diameter}" aria-hidden="true" focusable="false">
    <g class="moon-mechanism-center" transform="translate(${radii.face} ${radii.face})">
      <circle class="moon-bezel en en-ring" r="${radius}"/>
      <circle class="moon-bezel-fine en en-ring-fine" r="${radius - 4}"/>
      <g class="moon-orbit">
        <circle class="setting-orbit" r="${radii.orbit}"/>
        <g class="setting-stars">${starMarkup(keys)}</g>
        ${ruleMarkup()}
      </g>
    </g>
  </svg><svg class="moon-bezel-spin gear-spin" data-gear="m" viewBox="${-radii.face} ${-radii.face} ${diameter} ${diameter}" aria-hidden="true" focusable="false">
    <path class="moon-bezel-tick en en-tick" d="${ticks}"/>
  </svg>`;
}

// A seed fixes the moon phase and terminator tilt.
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
// The rule takes the short way round.
export function nearestTurn(current, target) {
  return current + ((target - current) % 360 + 540) % 360 - 180;
}

const TAU = Math.PI * 2;

export function terminatorLightDirection(phase, tilt = 0) {
  const normalized = ((phase % TAU) + TAU) % TAU;
  // The first quarter lights the right side. The moon renderer's positive tilt is counterclockwise.
  return (normalized <= Math.PI ? 90 : 270) - tilt;
}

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
  keys: initialKeys = [],
  text,
  label,
  plate: plateTarget,
  reading: readingTarget,
  settledReading: settledReadingTarget,
  onFirstFrame = () => {},
} = {}) {
  let keys = [...initialKeys];
  const aperture = dial.querySelector('.aperture');
  const plate = plateTarget ?? document.querySelector('#skyPlate');
  const reading = readingTarget ?? document.querySelector('#reading') ?? dial.querySelector('.reading');
  const settledReading = settledReadingTarget ?? document.querySelector('#settledReading');
  const lockedKeys = new Set();
  const angles = {rule: 0};
  const turn = (element, angle) => { element.style.rotate = `${f(angle)}deg`; };
  let seed = '';
  let activeKey = null;
  let retainedKey = null;
  let active = null;
  let rule;
  let stars = new Map();

  function indexStars() {
    const orbit = dial.querySelector('.moon-orbit');
    stars = new Map([...orbit.querySelectorAll('.star')].map(star => [star.dataset.key, star]));
    active = activeKey ? stars.get(activeKey) ?? null : null;
    for (const key of lockedKeys) stars.get(key)?.classList.add('is-fixed');
    active?.classList.add('is-active');
    rule.classList.toggle('is-sighting', Boolean(active));
  }

  function refreshStars() {
    const settingStars = dial.querySelector('.setting-stars');
    settingStars.replaceChildren();
    settingStars.insertAdjacentHTML('afterbegin', starMarkup(keys));
    indexStars();
  }

  function buildScene() {
    const sky = plate.closest('#sky');
    if (sky) {
      let starField = sky.querySelector(':scope > .sky-stars-background');
      if (!starField) {
        sky.insertAdjacentHTML('afterbegin', '<svg class="sky-stars-background" aria-hidden="true" focusable="false"></svg>');
        starField = sky.querySelector(':scope > .sky-stars-background');
      }
      starField.replaceChildren();
      starField.insertAdjacentHTML('afterbegin', backgroundStarMarkup(window.innerWidth || 1440, window.innerHeight || 900));
      sky.querySelector(':scope > .sky-twinkles')?.remove();
      starField.insertAdjacentHTML('afterend',
        `<div class="sky-twinkles" aria-hidden="true">${twinklingStarMarkup(window.innerWidth || 1440, window.innerHeight || 900)}</div>`);
    }
    plate.replaceChildren();
    plate.insertAdjacentHTML('afterbegin', plateMarkup());
    for (const old of dial.querySelectorAll('.moon-mechanism, .moon-bezel-spin')) old.remove();
    dial.insertAdjacentHTML('beforeend', moonMechanismMarkup(keys));
    const orbit = dial.querySelector('.moon-orbit');
    rule = orbit.querySelector('.rule');
    indexStars();
    turn(rule, angles.rule);
  }

  if (!aperture || !plate || !reading || !settledReading) throw new TypeError('The sky needs an aperture and both moon readouts');
  dial.style.width = dial.style.height = `${2 * radii.face}px`;
  aperture.insertAdjacentHTML('beforeend', phaseMoonMarkup());
  buildScene();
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

  function turnRuleTo(target) {
    const current = renderedRotation(rule, angles.rule);
    angles.rule = nearestTurn(current, target);
    turn(rule, angles.rule);
  }

  function restorePhaseReadout() {
    renderPhase(currentPhase);
    readSettled();
  }

  function rest() {
    active?.classList.remove('is-active');
    active = null;
    activeKey = null;
    retainedKey = null;
    rule.classList.remove('is-sighting');
    turnRuleTo(terminatorLightDirection(moonState.phase, moonState.tilt));
    restorePhaseReadout();
  }

  function point(key) {
    const star = stars.get(key);
    if (!star) return;
    retainedKey = key;
    active?.classList.remove('is-active');
    active = null;
    activeKey = null;
    rule.classList.remove('is-sighting');
    turnRuleTo(starAngle(keys.indexOf(key), keys.length));
    restorePhaseReadout();
  }

  function focus(key) {
    const star = stars.get(key);
    if (!star) return;
    const angle = starAngle(keys.indexOf(key), keys.length);
    retainedKey = key;
    turnRuleTo(angle);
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

  function cast({seed: next, colors, kind}) {
    const changedSeed = seed !== String(next ?? '');
    seed = String(next ?? '');
    const phase = phaseOf(seed);
    const tilt = tiltOf(seed);
    if (kind === 'first') {
      renderPhase(phase, tilt);
      showMoon({phase, tilt, seed, colors}, 'instant');
      if (forcedColors.matches) requestAnimationFrame(() => requestAnimationFrame(reportFirstFrame));
    } else if (kind === 'cast') {
      showMoon({phase, tilt, seed, colors}, 'lunation');
    } else if (kind === 'restore' && changedSeed) {
      showMoon({phase, tilt, seed, colors}, 'instant');
    } else {
      showMoon({phase, tilt, seed, colors}, 'retint');
    }
    if (active) focus(activeKey);
    else if (retainedKey) point(retainedKey);
    else rest();
  }

  function locks(locked) {
    for (const [key, star] of stars) star.classList.toggle('is-fixed', locked.includes(key));
    lockedKeys.clear();
    for (const key of locked) lockedKeys.add(key);
    plate.setAttribute('aria-label', text('星盘：{n} 颗设定星，其中 {locked} 颗已锁定', {n: keys.length, locked: locked.length}));
  }

  function setKeys(nextKeys = []) {
    const next = [...nextKeys];
    if (keys.length === next.length && keys.every((key, index) => key === next[index])) return false;
    keys = next;
    if (activeKey && !keys.includes(activeKey)) activeKey = null;
    if (retainedKey && !keys.includes(retainedKey)) retainedKey = null;
    refreshStars();
    if (activeKey) focus(activeKey);
    else if (retainedKey) point(retainedKey);
    else rest();
    locks([...lockedKeys].filter(key => keys.includes(key)));
    return true;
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

  return {cast, focus, point, rest, ping, locks, setKeys, refreshLanguage, themeChanged};
}
