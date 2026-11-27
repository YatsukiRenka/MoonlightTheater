// The instrument: an astrolabe for a low latitude. The plate is a real stereographic projection
// (almucantars, azimuths, tropics, horizon, twilight) inside a limb graduated every 1°, 5° and 10°.
// The rete carries one star pointer per cast attribute over a fixed catalogue of stars; the rule
// sights a star when its row is read. The moon sits in the eyepiece at the zenith and the roll
// pill on the pivot pin. Units are viewBox units centred on the pole.
import {
  bezier, illumination, moonInks, oklabToSrgb, phaseIndex, phaseNames,
  WASH_POOL_CORE, WASH_POOL_EDGE, WASH_POOL_OPACITY, WASH_POOL_RADIUS,
} from './moon-surface.mjs';
import {mountMoon} from './moon-gl.mjs';

const D2R = Math.PI / 180;
const f = value => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};

export const G = {limbOut: 496, limbIn: 440, zenith: 230, aperture: 170, moon: 152};

const OBLIQUITY = 23.44;
const T = degrees => Math.tan(degrees * D2R);
// The tropic of Capricorn is the plate's edge; the equator and the latitude follow from it.
const R = G.limbIn / T((90 + OBLIQUITY) / 2);
const CO = 2 * Math.atan(G.zenith / R) / D2R;
export const LATITUDE = 90 - CO;

const circle = (cx, cy, r) =>
  `M${f(cx - r)} ${f(cy)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0`;
const polar = (r, degrees) => [r * Math.sin(degrees * D2R), -r * Math.cos(degrees * D2R)];

// A circle of equal altitude projects to a circle centred on the meridian (SVG y points down).
export function almucantar(altitude) {
  const z = 90 - altitude;
  const p1 = R * T((CO + z) / 2);
  const p2 = R * T((CO - z) / 2);
  return {cy: -(p1 + p2) / 2, r: Math.abs(p1 - p2) / 2};
}

function plateMarkup() {
  const zenithY = -R * T(CO / 2);
  const nadirY = R * T((90 + LATITUDE) / 2);
  const half = (nadirY - zenithY) / 2;
  const middle = (nadirY + zenithY) / 2;
  const horizon = almucantar(0);
  const rings = altitudes => altitudes.map(altitude => {
    const ring = almucantar(altitude);
    return circle(0, ring.cy, ring.r);
  }).join('');
  const azimuths = [15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165].map(azimuth => {
    const cx = half / T(azimuth);
    const r = Math.hypot(cx, half);
    return circle(cx, middle, r) + circle(-cx, middle, r);
  }).join('');
  const twilight = almucantar(-18);
  const tropics = [R * T((90 - OBLIQUITY) / 2), R].map(r => circle(0, 0, r)).join('');
  let ticks = '';
  for (let degrees = 0; degrees < 360; degrees++) {
    const length = degrees % 10 === 0 ? 16 : degrees % 5 === 0 ? 10 : 5;
    const [x1, y1] = polar(G.limbIn, degrees);
    const [x2, y2] = polar(G.limbIn + length, degrees);
    ticks += `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`;
  }
  let numbers = '';
  for (let degrees = 0; degrees < 360; degrees += 30) {
    numbers += `<text class="limb-num" transform="rotate(${degrees}) translate(0 ${-(G.limbIn + 32)})">${degrees}</text>`;
  }
  let dots = '';
  for (let degrees = 10; degrees < 360; degrees += 10) {
    if (degrees % 30 === 0) continue;
    const [x, y] = polar(G.limbIn + 30, degrees);
    dots += circle(x, y, 1.1);
  }
  return `<svg class="plate-svg" viewBox="-500 -500 1000 1000" aria-hidden="true" focusable="false">
  <defs>
    <clipPath id="clipPlate"><circle r="${G.limbIn}"/></clipPath>
    <clipPath id="clipSky"><path d="${circle(0, horizon.cy, horizon.r)}"/></clipPath>
  </defs>
  <g clip-path="url(#clipPlate)">
    <path class="en en-tropic" d="${tropics}"/>
    <path class="en en-axis" d="M0 ${-G.limbIn}V${G.limbIn}M${-G.limbIn} 0H${G.limbIn}"/>
    <g clip-path="url(#clipSky)">
      <path class="en en-fine" d="${rings([5, 15, 25, 35, 45, 55, 65, 75, 85])}"/>
      <path class="en en-alm" d="${rings([10, 20, 30, 40, 50, 60, 70, 80])}"/>
      <path class="en en-az" d="${azimuths}"/>
    </g>
    <path class="en en-horizon" d="${circle(0, horizon.cy, horizon.r)}"/>
    <path class="en en-twilight" d="${circle(0, twilight.cy, twilight.r)}"/>
  </g>
  <path class="en en-ring" d="${circle(0, 0, G.limbIn)}${circle(0, 0, G.limbOut)}"/>
  <path class="en en-ring-fine" d="${circle(0, 0, G.limbIn + 20)}"/>
  <path class="en en-tick" d="${ticks}"/>
  <path class="en-dot" d="${dots}"/>
  ${numbers}
</svg>`;
}

// The fixed catalogue: about 150 background stars on the rete, the same for every cast.
export function catalogue(count = 150) {
  let state = 20261127;
  const random = () => ((state = Math.imul(state ^ (state >>> 15), 2246822507) + 0x9e3779b9 | 0) >>> 0) / 4294967296;
  return Array.from({length: count}, () => {
    const r = 120 + Math.sqrt(random()) * 312;
    const angle = random() * 360;
    const size = .55 + random() ** 5 * 2.2;
    const [x, y] = polar(r, angle);
    return {x, y, size};
  });
}

export const starAngle = (index, count) => 6 + index * (360 / count);
export const starRadius = index => index % 2 ? 418 : 432;

function reteMarkup(keys) {
  const innerTropic = R * T((90 - OBLIQUITY) / 2);
  const eclipticR = (G.limbIn + innerTropic) / 2;
  const eclipticY = -(G.limbIn - innerTropic) / 2;
  let ecliptic = '';
  for (let degrees = 0; degrees < 360; degrees += 5) {
    const length = degrees % 30 === 0 ? 12 : 5;
    const [x1, y1] = polar(eclipticR - 12, degrees);
    const [x2, y2] = polar(eclipticR - 12 + length, degrees);
    ecliptic += `M${f(x1)} ${f(y1 + eclipticY)}L${f(x2)} ${f(y2 + eclipticY)}`;
  }
  const field = catalogue().map(star => circle(star.x, star.y, star.size)).join('');
  const stars = keys.map((key, index) => {
    const r = starRadius(index);
    return `<g class="star" data-key="${key}" transform="rotate(${f(starAngle(index, keys.length))})">
      <path class="star-flame" d="M-2.6 ${-(r - 20)}Q0 ${-(r - 9)} 0 ${-(r - 5)}Q0 ${-(r - 9)} 2.6 ${-(r - 20)}Z"/>
      <circle class="star-ping" cy="${-r}" r="5"/>
      <circle class="star-dot" cy="${-r}" r="4"/>
    </g>`;
  }).join('');
  return `<svg class="rete-svg" viewBox="-500 -500 1000 1000" aria-hidden="true" focusable="false">
  <path class="en-cat" d="${field}"/>
  <path class="en en-ecl" d="${circle(0, eclipticY, eclipticR)}${circle(0, eclipticY, eclipticR - 12)}"/>
  <path class="en en-ecl-tick" d="${ecliptic}"/>
  <path class="en en-bar" d="M${-G.limbIn} -2.5H${G.limbIn}M${-G.limbIn} 2.5H${G.limbIn}"/>
  ${stars}
</svg>`;
}

function ruleMarkup() {
  let ticks = '';
  for (let y = 100; y <= 430; y += 10) ticks += `M-9 ${-y}h${y % 50 === 0 ? 6 : 3}`;
  return `<svg class="rule-svg" viewBox="-500 -500 1000 1000" aria-hidden="true" focusable="false">
  <path class="rule-body" d="M-9 70V-430L0 -446L9 -430V70Z"/>
  <path class="rule-fid" d="M0 50V-436"/>
  <path class="rule-tick" d="${ticks}"/>
  <g class="rule-sight"><circle class="sight-ring" cy="-432" r="9"/><circle class="sight-dot" cy="-432" r="3.5"/></g>
</svg>`;
}

function stopMarkup() {
  return `<svg class="stop-svg" viewBox="-500 -500 1000 1000" aria-hidden="true" focusable="false">
  <circle class="field-stop" cx="0" cy="${-G.zenith}" r="${G.aperture + 7}"/>
  <circle class="field-stop fine" cx="0" cy="${-G.zenith}" r="${G.aperture + 1}"/>
  <circle class="pin" r="5"/>
</svg>`;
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
export const restOf = seed => 140 + 80 * seedUnit(seed, 3);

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

export const RETE_TICK_PERIOD = 4000;
export const RETE_TICK_DURATION = 1400;
export const RETE_TICK_DEGREES = .25;
const TAU = Math.PI * 2;
const easeMech = bezier(.62, 0, .22, 1);

export function mountSiderealMotion(drift, {
  documentRef = document,
  reduced = matchMedia('(prefers-reduced-motion: reduce)'),
  IntersectionObserverRef = IntersectionObserver,
  now = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let onScreen = typeof IntersectionObserverRef !== 'function';
  let animation = null;
  let accumulates = false;
  let timer = 0;
  let angle = 0;
  let nextTickAt = now() + RETE_TICK_PERIOD;
  let pausedAt = null;
  const easing = getComputedStyle(documentRef.documentElement).getPropertyValue('--ease-mech').trim() || 'cubic-bezier(.62, 0, .22, 1)';
  const running = () => onScreen && !documentRef.hidden && !reduced.matches;

  function currentAngle() {
    if (!animation) return angle % 360;
    const currentTime = Math.max(0, Number(animation.currentTime ?? 0));
    if (!accumulates) return (angle + RETE_TICK_DEGREES * easeMech(currentTime / RETE_TICK_DURATION)) % 360;
    const iterations = Math.floor(currentTime / RETE_TICK_PERIOD);
    const progress = (currentTime % RETE_TICK_PERIOD) / RETE_TICK_DURATION;
    return (angle + RETE_TICK_DEGREES * (iterations + easeMech(progress))) % 360;
  }

  function startCompositorAnimation() {
    if (animation || typeof drift.animate !== 'function' || !('iterationComposite' in (globalThis.KeyframeEffect?.prototype || {}))) return false;
    const candidate = drift.animate([
      {rotate: '0deg', offset: 0, easing},
      {rotate: `${RETE_TICK_DEGREES}deg`, offset: RETE_TICK_DURATION / RETE_TICK_PERIOD},
      {rotate: `${RETE_TICK_DEGREES}deg`, offset: 1},
    ], {duration: RETE_TICK_PERIOD, iterations: Infinity, iterationComposite: 'accumulate'});
    if (candidate.effect?.iterationComposite !== 'accumulate') {
      candidate.cancel();
      return false;
    }
    animation = candidate;
    accumulates = true;
    animation.pause();
    return true;
  }

  function scheduleTick() {
    if (!running() || timer || accumulates) return;
    timer = setTimer(beginTick, Math.max(0, nextTickAt - now()));
  }

  function beginTick() {
    timer = 0;
    if (!running()) {
      update();
      return;
    }
    if (animation && animation.playState !== 'finished') {
      nextTickAt = now() + RETE_TICK_PERIOD;
      scheduleTick();
      return;
    }
    nextTickAt = Math.max(nextTickAt, now()) + RETE_TICK_PERIOD;
    if (typeof drift.animate !== 'function') {
      angle += RETE_TICK_DEGREES;
      drift.style.rotate = `${angle}deg`;
      scheduleTick();
      return;
    }
    animation = drift.animate([
      {rotate: `${angle}deg`},
      {rotate: `${angle + RETE_TICK_DEGREES}deg`},
    ], {duration: RETE_TICK_DURATION, easing, fill: 'forwards'});
    const tick = animation;
    tick.onfinish = () => {
      if (animation !== tick) return;
      angle += RETE_TICK_DEGREES;
      drift.style.rotate = `${angle}deg`;
      animation.cancel();
      animation = null;
    };
    scheduleTick();
  }

  function update() {
    const current = now();
    if (running()) {
      if (pausedAt !== null) {
        nextTickAt += current - pausedAt;
        pausedAt = null;
      }
      if (!animation) startCompositorAnimation();
      animation?.play();
      scheduleTick();
      return;
    }
    if (pausedAt === null) pausedAt = current;
    clearTimer(timer);
    timer = 0;
    animation?.pause();
  }

  let observer;
  if (typeof IntersectionObserverRef === 'function') {
    observer = new IntersectionObserverRef(entries => {
      onScreen = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0);
      update();
    });
    observer.observe(drift);
  }
  documentRef.addEventListener('visibilitychange', update);
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', update);
  else if (typeof reduced.addListener === 'function') reduced.addListener(update);
  update();

  return {
    angle: currentAngle,
    destroy() {
      observer?.disconnect();
      documentRef.removeEventListener('visibilitychange', update);
      if (typeof reduced.removeEventListener === 'function') reduced.removeEventListener('change', update);
      else reduced.removeListener?.(update);
      clearTimer(timer);
      animation?.cancel();
    },
  };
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

// Bind the instrument to its markup: `.dial` holds `.dial-art` (the drawing, with `.aperture` and
// its canvas), `.reading` and `#settledReading`. text(key, params) translates; label(key) names an attribute.
export function mountInstrument(dial, {keys, text, label, onFirstFrame = () => {}}) {
  const art = dial.querySelector('.dial-art');
  const aperture = art.querySelector('.aperture');
  const reading = dial.querySelector('.reading');
  const settledReading = dial.querySelector('#settledReading');
  // The engraved SVG has a 1000-unit viewBox. Keep its type on the page's rem scale.
  new ResizeObserver(([{contentRect}]) => {
    if (contentRect.width > 0) dial.style.setProperty('--dial-unit-scale', String(1000 / contentRect.width));
  }).observe(dial);
  aperture.insertAdjacentHTML('beforeend', phaseMoonMarkup());
  art.insertAdjacentHTML('afterbegin', `${plateMarkup()}<div class="drift"><div class="rete">${reteMarkup(keys)}</div><div class="rule">${ruleMarkup()}</div></div>${stopMarkup()}`);
  const drift = art.querySelector('.drift');
  const rete = art.querySelector('.rete');
  const rule = art.querySelector('.rule');
  const sight = [...rule.querySelectorAll('.rule-sight circle')];
  const stars = new Map([...art.querySelectorAll('.star')].map(star => [star.dataset.key, star]));
  const forcedColors = matchMedia('(forced-colors: active)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let moon = null;
  let firstFrameReported = false;
  const reportFirstFrame = () => {
    if (firstFrameReported) return;
    firstFrameReported = true;
    onFirstFrame();
  };
  const angles = {rete: 0, rule: 0};
  let seed = '';
  let active = null;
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

  // A single accumulated compositor animation carries the sidereal ticks. Browsers without
  // iterationComposite use the timer path inside mountSiderealMotion.
  const sidereal = mountSiderealMotion(drift, {reduced});
  const driftAngle = sidereal.angle;

  const turn = (element, angle) => { element.style.rotate = `${f(angle)}deg`; };

  function rest() {
    active?.classList.remove('is-active');
    active = null;
    rule.classList.remove('is-sighting');
    const sidereal = driftAngle();
    const visibleRule = renderedRotation(rule, angles.rule) + sidereal;
    angles.rule = nearestTurn(visibleRule, restOf(seed)) - sidereal;
    turn(rule, angles.rule);
    renderPhase(currentPhase);
    readSettled();
  }

  function focus(key) {
    const star = stars.get(key);
    if (!star) return;
    const index = keys.indexOf(key);
    const sidereal = driftAngle();
    const angle = angles.rete + sidereal + starAngle(index, keys.length);
    const visibleRule = renderedRotation(rule, angles.rule) + sidereal;
    angles.rule = nearestTurn(visibleRule, angle) - sidereal;
    turn(rule, angles.rule);
    if (active !== star) {
      active?.classList.remove('is-active');
      star.classList.add('is-active');
      active = star;
    }
    // The rule's body covers the star it sights, so the rule carries a sight ring at that radius.
    for (const circle of sight) circle.setAttribute('cy', -starRadius(index));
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
      angles.rete = reteOf(seed);
      angles.rule = restOf(seed);
      turn(rete, angles.rete);
      turn(rule, angles.rule);
      renderPhase(phase, tilt);
      showMoon({phase, tilt, seed, colors}, 'instant');
      if (forcedColors.matches) requestAnimationFrame(() => requestAnimationFrame(reportFirstFrame));
      // Commit the first placement before the transitions are allowed to run.
      void dial.offsetWidth;
      dial.classList.add('is-placed');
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
    art.setAttribute('aria-label', text('星盘：{n} 颗设定星，其中 {locked} 颗已锁定', {n: keys.length, locked: locked.length}));
  }

  function refreshLanguage() {
    if (active) focus(active.dataset.key);
    else {
      renderPhase(currentPhase);
      readSettled();
    }
    locks([...stars].filter(([, star]) => star.classList.contains('is-fixed')).map(([key]) => key));
  }

  function themeChanged() {
    moon?.themeChanged();
  }

  return {cast, focus, rest, ping, locks, refreshLanguage, themeChanged};
}
