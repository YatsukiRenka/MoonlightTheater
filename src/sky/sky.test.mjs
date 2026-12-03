import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {moonMechanismMarkup, starAngle} from '../studio/instrument.mjs';
import {mountSky} from './sky.mjs';
import {
  SKY_TUNING, moonClearsText, moonControlsTop, pageMoonInset, pageTextRegions, poseFor,
  restingSky, sampleSky, skyMotion, skyParts, zenithDistance,
} from './sky-poses.mjs';
import {COMPACT_QUERY, COMPACT_SHORT_QUERY, compactStudioLayout, studioZones} from '../studio/studio-layout.mjs';

const sizes = [[1280, 720], [1440, 900], [1920, 1080]];
const poses = [['studio', false], ['studio', true], ['library', false], ['history', false], ['settings', false]];
const {text, parallax} = SKY_TUNING.clearance;
const angleDifference = degrees => ((degrees + 180) % 360 + 360) % 360 - 180;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const skyCss = readFileSync(new URL('../../styles/sky.css', import.meta.url), 'utf8');

function close(actual, expected, context) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${context}: ${actual}, expected ${expected}`);
}

function cssDeclarations(css, selectorPart, context) {
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .find(([, selector]) => selector.includes(selectorPart));
  assert.ok(rule, `${context}: missing CSS rule for ${selectorPart}`);
  return rule[2];
}

function svgNumber(markup, expression, context) {
  const match = expression.exec(markup);
  assert.ok(match, `${context}: missing SVG geometry`);
  return Number(match[1]);
}

function assertClear(moon, regions, context) {
  for (const {x, y, width, height} of regions) {
    const point = {
      x: Math.min(x + width, Math.max(x, moon.center.x)),
      y: Math.min(y + height, Math.max(y, moon.center.y)),
    };
    const gap = distance(moon.center, point) - moon.radius - parallax;
    assert.ok(gap >= text - 1e-6, `${context}: moon/text clearance ${gap}px`);
  }
}

const windowCorners = ({width, height}) => [{x: 0, y: 0}, {x: width, y: 0}, {x: 0, y: height}, {x: width, y: height}];

// The instrument is one piece: the moon sits on the plate's zenith, and the limb is larger than the window.
function assertGeometry(state, context, moving = false) {
  const {moon, plate} = skyParts(state);
  const {width, height, unit} = state;
  close(distance(moon.center, plate.center), zenithDistance(unit), `${context}: the moon stays on the zenith`);
  // The zenith is straight "up" on the plate, whatever way the plate is turned.
  const turn = state.plateAngle * Math.PI / 180;
  close(plate.center.x + zenithDistance(unit) * Math.sin(turn), moon.center.x, `${context}: zenith x`);
  close(plate.center.y - zenithDistance(unit) * Math.cos(turn), moon.center.y, `${context}: zenith y`);
  assert.ok(plate.radius * 2 > Math.max(width, height), `${context}: the limb cannot fit in the window`);
  const reach = windowCorners(state).map(corner => distance(plate.center, corner));
  assert.ok(Math.min(...reach) < plate.radius, `${context}: part of the window is inside the limb`);
  if (!moving) {
    // At rest the rim clips exactly one corner, by the tuned depth.
    const outside = reach.filter(length => length > plate.radius);
    assert.equal(outside.length, 1, `${context}: the limb clips one corner`);
    close(outside[0] - plate.radius, SKY_TUNING.sliver * unit, `${context}: depth of the clipped corner`);
  }
  assert.ok(moon.center.x >= moon.radius + parallax && width - moon.center.x >= moon.radius + parallax, context);
  const bar = SKY_TUNING.viewport.shellBar;
  assertClear(moon, [
    {x: 0, y: 0, width, height: bar},
    {x: 0, y: height - bar, width, height: bar},
  ], context);
  return moon;
}

// The rete is geared to the plate, and the bezel turns with the moon's roll.
function assertGearing(start, state, route, context) {
  close(state.reteAngle - start.reteAngle, SKY_TUNING.reteGearing * (state.plateAngle - start.plateAngle), `${context}: rete gearing`);
  const share = route.roll ? (state.bezelAngle - start.bezelAngle) / route.roll : 0;
  assert.ok(share >= -1e-9 && share <= 1 + 1e-9, `${context}: bezel follows the roll`);
}

function assertStudioFrame(state, context) {
  if (state.page !== 'studio') return;
  for (const tilt of [-40, 0, 40]) {
    close(angleDifference(tilt + state.faceAngle), tilt, context);
  }
  for (let i = 0; i < 17; i++) {
    const angle = starAngle(i, 17);
    close(angleDifference(angle + state.faceAngle - angle), 0, context);
  }
}

test('resting poses keep the moon on the zenith, outside running text, with the limb clipping one corner', () => {
  for (const [width, height] of sizes) {
    for (const [name, open] of poses) {
      const context = `${width}×${height} ${name} ${open}`;
      const pose = restingSky(poseFor(name, open, width, height));
      const moon = assertGeometry(pose, context);
      assertClear(moon, pageTextRegions(pose), context);
      assert.ok(moonClearsText(pose, pageTextRegions(pose)), context);
      assertStudioFrame(pose, context);
      if (name === 'studio') {
        const zone = studioZones(width, open).moon;
        close(moon.center.x, zone.x + zone.width / 2, context);
        assert.ok(moon.center.x + moon.radius + parallax <= zone.x + zone.width, context);
        if (open) close(moon.center.y - SKY_TUNING.viewport.shellBar, moon.center.x, context);
      } else {
        const withPrompt = poseFor(name, true, width, height);
        assert.deepEqual(withPrompt, poseFor(name, false, width, height));
      }
    }
  }
});

test('the moon bezel, setting orbit, and pointer share moon centre and scale in every pose', () => {
  const keys = Array.from({length: 17}, (_, index) => `row-${index}`);
  const markup = moonMechanismMarkup(keys);
  const svg = /<svg class="moon-mechanism"[^>]*viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(markup);
  assert.ok(svg, 'moon mechanism has a local viewBox');
  const viewBoxWidth = Number(svg[1]);
  const viewBoxHeight = Number(svg[2]);
  const center = /<g class="moon-mechanism-center" transform="translate\(([-\d.]+) ([-\d.]+)\)">/.exec(markup);
  assert.ok(center, 'moon mechanism has a centered local coordinate system');
  close(Number(center[1]), viewBoxWidth / 2, 'mechanism origin x');
  close(Number(center[2]), viewBoxHeight / 2, 'mechanism origin y');

  const bezelRadius = svgNumber(markup, /<circle class="moon-bezel en en-ring"[^>]*r="([\d.]+)"/, 'bezel');
  const orbitRadius = svgNumber(markup, /<circle class="setting-orbit"[^>]*r="([\d.]+)"/, 'setting orbit');
  const bezel = /<circle class="moon-bezel en en-ring"([^>]*)\/>/.exec(markup);
  assert.ok(bezel, 'static bezel rim exists');
  assert.equal(Number(/\bcx="([-.\d]+)"/.exec(bezel[1])?.[1] ?? 0), 0);
  assert.equal(Number(/\bcy="([-.\d]+)"/.exec(bezel[1])?.[1] ?? 0), 0);
  assert.ok(markup.indexOf('class="moon-bezel en en-ring"') < markup.indexOf('class="moon-bezel-spin'),
    'bezel rim stays outside rotating tick group');
  const centerStart = markup.indexOf(center[0]);
  const centeredMarkup = markup.slice(centerStart, markup.lastIndexOf('</svg>'));
  const bezelIndex = centeredMarkup.indexOf('class="moon-bezel en en-ring"');
  const orbitIndex = centeredMarkup.indexOf('class="setting-orbit"');
  assert.ok(bezelIndex >= 0 && orbitIndex > bezelIndex, 'centered wrapper contains bezel and orbit');
  const orbitCircle = /<circle class="setting-orbit"([^>]*)\/>/.exec(centeredMarkup);
  assert.ok(orbitCircle, 'setting orbit circle exists inside centered wrapper');
  assert.equal(Number(/\bcx="([-.\d]+)"/.exec(orbitCircle[1])?.[1] ?? 0), 0);
  assert.equal(Number(/\bcy="([-.\d]+)"/.exec(orbitCircle[1])?.[1] ?? 0), 0);

  const pointer = /<path class="rule-fid" d="M([-.\d]+) ([-.\d]+)V([-.\d]+)"/.exec(markup);
  assert.ok(pointer, 'pointer fiducial exposes inner and outer endpoints');
  const innerRadius = Math.hypot(Number(pointer[1]), Number(pointer[2]));
  const outerRadius = Math.hypot(Number(pointer[1]), Number(pointer[3]));
  close(Number(pointer[1]), 0, 'pointer endpoints share one radial line');
  assert.ok(Number(pointer[2]) < 0 && Number(pointer[3]) < Number(pointer[2]),
    'pointer starts on negative Y and extends outward');
  assert.ok(innerRadius < outerRadius, 'pointer inner endpoint precedes outer endpoint');
  close(innerRadius / SKY_TUNING.radii.face, 1.12, 'pointer inner radius ratio');
  close(outerRadius / SKY_TUNING.radii.face, 1.42, 'pointer outer radius ratio');

  const dialCss = cssDeclarations(skyCss, '#sky > #dial', 'moon transform');
  const overlayCss = cssDeclarations(skyCss, '.moon-mechanism', 'moon mechanism overlay');
  const orbitCss = cssDeclarations(skyCss, '.moon-orbit, .rule', 'orbit and pointer rotation');
  assert.match(dialCss, /transform-origin:\s*0\s+0\s*;/);
  assert.match(overlayCss, /position:\s*absolute\s*;/);
  assert.match(overlayCss, /inset:\s*0\s*;/);
  assert.match(overlayCss, /width:\s*100%\s*;/);
  assert.match(overlayCss, /height:\s*100%\s*;/);
  assert.doesNotMatch(overlayCss, /(?:^|;)\s*translate\s*:/);
  assert.match(orbitCss, /transform-box:\s*view-box\s*;/);
  assert.match(orbitCss, /transform-origin:\s*0\s+0\s*;/);

  for (const [width, height] of sizes) {
    for (const [page, promptOpen] of poses) {
      const {moon, controller} = fakeEnvironment(width, height);
      try {
        controller.moveTo(page, promptOpen, 'instant');
        const pose = poseFor(page, promptOpen, width, height);
        const part = skyParts(pose).moon;
        const transform = /^translate3d\(([-\d.]+)px, ([-\d.]+)px, 0\) scale\(([-\d.]+)\)$/.exec(moon.style.transform);
        assert.ok(transform, `${width}×${height} ${page} ${promptOpen}: rendered moon transform`);
        const translateX = Number(transform[1]);
        const translateY = Number(transform[2]);
        const scale = Number(transform[3]);
        const dialWidth = Number.parseFloat(moon.style.width);
        const dialHeight = Number.parseFloat(moon.style.height);
        const context = `${width}×${height} ${page} ${promptOpen}`;

        close(dialWidth, viewBoxWidth * pose.unit, `${context}: dial width`);
        close(dialHeight, viewBoxHeight * pose.unit, `${context}: dial height`);
        close(scale, pose.scale, `${context}: pose scale`);
        close(translateX + dialWidth / 2 * scale, pose.center.x, `${context}: moon/bezel/orbit centre x`);
        close(translateY + dialHeight / 2 * scale, pose.center.y, `${context}: moon/bezel/orbit centre y`);
        close(bezelRadius * dialWidth / viewBoxWidth * scale, part.radius, `${context}: bezel radius`);
        close(orbitRadius * dialWidth / viewBoxWidth * scale, part.orbitRadius, `${context}: orbit radius`);
        close(innerRadius * dialWidth / viewBoxWidth * scale, part.faceRadius * 1.12,
          `${context}: pointer inner radius`);
        close(outerRadius * dialWidth / viewBoxWidth * scale, part.faceRadius * 1.42,
          `${context}: pointer outer radius`);
      } finally {
        controller.destroy();
      }
    }
  }

  const {moon, controller, step} = fakeEnvironment();
  const orbit = moon.nodes.get('.moon-orbit');
  try {
    const start = restingSky(poseFor('studio', false, 1440, 900));
    const target = poseFor('studio', true, 1440, 900);
    controller.moveTo('studio', true, 'prompt');
    step(300);
    const moving = sampleSky(skyMotion(start, target, SKY_TUNING.duration.prompt), 300);
    const transform = /^translate3d\(([-\d.]+)px, ([-\d.]+)px, 0\) scale\(([-\d.]+)\)$/.exec(moon.style.transform);
    assert.ok(transform, 'moving moon transform is rendered');
    const dialWidth = Number.parseFloat(moon.style.width);
    const dialHeight = Number.parseFloat(moon.style.height);
    const scale = Number(transform[3]);
    close(Number(transform[1]) + dialWidth / 2 * scale, moving.center.x, 'moving moon/bezel/orbit centre x');
    close(Number(transform[2]) + dialHeight / 2 * scale, moving.center.y, 'moving moon/bezel/orbit centre y');
    close(bezelRadius * dialWidth / viewBoxWidth * scale,
      SKY_TUNING.radii.m * moving.unit * moving.scale, 'moving bezel radius');
    close(orbitRadius * dialWidth / viewBoxWidth * scale,
      SKY_TUNING.radii.orbit * moving.unit * moving.scale, 'moving orbit radius');
    const faceRotation = Number.parseFloat(orbit.style.rotate);
    close(faceRotation, moving.faceAngle, 'moving orbit direction');
    const radians = faceRotation * Math.PI / 180;
    const localX = Number(pointer[1]);
    for (const [end, localY, multiplier] of [['inner', Number(pointer[2]), 1.12], ['outer', Number(pointer[3]), 1.42]]) {
      const x = localX * Math.cos(radians) - localY * Math.sin(radians);
      const y = localX * Math.sin(radians) + localY * Math.cos(radians);
      close(Math.hypot(x, y) * dialWidth / viewBoxWidth * scale,
        SKY_TUNING.radii.face * moving.unit * moving.scale * multiplier,
        `moving pointer ${end} radius`);
      close(angleDifference(Math.atan2(x, -y) * 180 / Math.PI - faceRotation), 0,
        `moving pointer ${end} direction`);
    }
  } finally {
    controller.destroy();
  }
});

function assertMotion(start, target, context, checkInterruptions) {
  const duration = start.page === 'studio' && target.page === 'studio' ? 600 : 900;
  const route = skyMotion(start, target, duration);
  assert.deepEqual(sampleSky(route, 0), start);
  let showText = false;
  let previous = start;
  for (let step = 0; step <= 20; step++) {
    const sample = sampleSky(route, duration * step / 20);
    const label = `${context} at ${step * 5}%`;
    const moon = assertGeometry(sample, label, step < 20);
    assertGearing(start, sample, route, label);
    const regions = pageTextRegions(sample, target.page);
    if (moonClearsText(sample, regions)) showText = true;
    if (showText) assertClear(moon, regions, label);
    if (start.page === 'studio' && target.page === 'studio'
      && moonClearsText(start, pageTextRegions(start, 'studio'))) {
      assert.ok(showText, `${label}: prompt can stay visible during the glide`);
    }
    if (checkInterruptions && step > 0 && step < 20 && step % 4 === 0) {
      for (const [page, prompt] of poses) {
        assertMotion(sample, poseFor(page, prompt, start.width, start.height), `${label}, retargeted to ${page} ${prompt}`, false);
      }
    }
    previous = sample;
  }
  close(distance(previous.center, target.center), 0, context);
  close(previous.scale, target.scale, context);
  assert.ok(showText, `${context}: incoming content can enter`);
  assertStudioFrame(previous, context);
}

test('every glide and sampled interruption keeps the moon on the zenith, the gearing, and the text clearance', () => {
  for (const [width, height] of sizes) {
    for (const [fromPage, fromOpen] of poses) {
      const start = restingSky(poseFor(fromPage, fromOpen, width, height));
      for (const [toPage, toOpen] of poses) {
        assertMotion(start, poseFor(toPage, toOpen, width, height),
          `${width}×${height} ${fromPage} ${fromOpen} to ${toPage} ${toOpen}`, true);
      }
    }
  }
});

test('the moon rolls by its travelled distance, turns its face on the way, and rests upright on the studio', () => {
  const start = restingSky(poseFor('studio', false, 1440, 900));
  const target = poseFor('studio', true, 1440, 900);
  const route = skyMotion(start, target, 600);
  const onTheWay = sampleSky(route, 300);
  const end = sampleSky(route, 600);
  const rolled = -distance(start.center, end.center) / (SKY_TUNING.radii.m * start.unit) * 180 / Math.PI;
  close(end.bezelAngle, rolled, 'the bezel rolls through the path length');
  assert.notEqual(onTheWay.faceAngle, 0);
  assertStudioFrame(end, 'fixed star and readout frame');
});

test('the plate turns between pages and takes the short way round', () => {
  for (const [width, height] of sizes) {
    const angles = poses.map(([page, open]) => poseFor(page, open, width, height).plateAngle);
    assert.ok(new Set(angles.map(angle => Math.round(angle))).size >= 3, `${width}×${height}: pages show the plate at different turns`);
    const start = restingSky(poseFor('library', false, width, height));
    const route = skyMotion(start, poseFor('history', false, width, height), 900);
    assert.ok(Math.abs(route.plateTurnBy) <= 180);
  }
});

test('at rest only the bezel and the rete turn, at their tuned periods', () => {
  const {sky, moon, controller} = fakeEnvironment();
  try {
    const bezel = moon.nodes.get('.moon-bezel-spin');
    const rete = sky.nodes.get('[data-gear="plate"]').nodes.get('.rete');
    assert.equal(bezel.style.values.get('--gear-idle-duration'), `${SKY_TUNING.idle.bezel}ms`);
    assert.equal(rete.style.values.get('--gear-idle-duration'), `${SKY_TUNING.idle.rete}ms`);
    assert.notEqual(bezel.style.values.get('--gear-idle-direction'), rete.style.values.get('--gear-idle-direction'));
    assert.equal(SKY_TUNING.idle.bezel, 300_000);
    assert.equal(SKY_TUNING.idle.rete, 300_000);
  } finally {
    controller.destroy();
  }
});

function fakeElement() {
  return {
    style: {
      values: new Map(),
      setProperty(name, value) { this.values.set(name, value); },
      removeProperty(name) { this.values.delete(name); },
    },
    nodes: new Map(),
    attributes: new Map(),
    classList: new Set(),
    querySelector(selector) { return this.nodes.get(selector); },
    setAttribute(name, value) { this.attributes.set(name, value); },
    [Symbol.for('nodejs.util.inspect.custom')]() { return '<sky fixture>'; },
  };
}

function sheetProgress(studio) {
  // The prompt moves from 100% to 0; the design halves move from 0 to -100vw.
  const prompt = studio.nodes.get('#promptZone').style.values.get('transform');
  const design = studio.nodes.get('.settings-zone').style.values.get('transform');
  if (prompt === undefined) return NaN;
  const fromPrompt = 1 - Number.parseFloat(prompt.slice('translateX('.length)) / 100;
  const fromDesign = -Number.parseFloat(design.slice('translateX('.length)) / 100;
  assert.ok(Math.abs(fromPrompt - fromDesign) < 1e-9, 'both halves of the strip share one progress');
  return fromPrompt;
}

function fakeEnvironment(width = 1440, height = 900) {
  let time = 0;
  let nextFrame = 1;
  const frames = new Map();
  const reduced = Object.assign(new EventTarget(), {matches: false});
  const compact = Object.assign(new EventTarget(), {matches: width < 960});
  const compactShort = Object.assign(new EventTarget(), {matches: width < 960 && width > height && height < 480});
  const documentRef = Object.assign(new EventTarget(), {hidden: false, documentElement: fakeElement()});
  const windowRef = Object.assign(new EventTarget(), {
    innerWidth: width,
    innerHeight: height,
    performance: {now: () => time},
    matchMedia(query) {
      if (query === COMPACT_QUERY) return compact;
      if (query === COMPACT_SHORT_QUERY) return compactShort;
      return reduced;
    },
    requestAnimationFrame(callback) { const id = nextFrame++; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const sky = Object.assign(fakeElement(), {clientWidth: width, clientHeight: height, dataset: {}});
  sky.classList.toggle = (name, on) => on ? sky.classList.add(name) : sky.classList.delete(name);
  sky.classList.remove = name => sky.classList.delete(name);
  const moon = fakeElement();
  const studio = fakeElement();
  for (const selector of ['.moon-zone', '.settings-zone', '#promptZone']) studio.nodes.set(selector, fakeElement());
  studio.classList.remove = name => studio.classList.delete(name);
  sky.nodes.set('#dial', moon);
  for (const selector of ['.aperture', '.moon-orbit', '.moon-bezel-spin']) moon.nodes.set(selector, fakeElement());
  const plate = fakeElement();
  plate.nodes.set('.rete', fakeElement());
  sky.nodes.set('[data-gear="plate"]', plate);
  function step(ms) {
    time += ms;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(time);
  }
  const controller = mountSky(sky, {studio, documentRef, windowRef, reduced, ResizeObserverRef: null});
  return {sky, moon, studio, controller, frames, step, reduced, compact, compactShort, documentRef, windowRef};
}

test('the moving sky retargets without snapping and drops superseded page reveals', () => {
  const {sky, moon, studio, controller, frames, step} = fakeEnvironment();
  const shown = [];
  try {
    const closed = moon.style.transform;
    const aperture = moon.nodes.get('.aperture');
    const orbit = moon.nodes.get('.moon-orbit');
    controller.moveTo('studio', true, 'prompt');
    step(300);
    assert.notEqual(moon.style.transform, closed);
    assert.notEqual(orbit.style.rotate, '0deg');
    assert.equal(aperture.style.values.get('--moon-face-angle'), orbit.style.rotate);
    const from = moon.style.transform;
    const movingTrack = studio.style.values.get('--studio-moon-track');
    controller.moveTo('studio', false, 'prompt');
    assert.equal(moon.style.transform, from);
    assert.equal(studio.style.values.get('--studio-moon-track'), movingTrack);
    step(600);
    assert.equal(moon.style.transform, closed);
    assert.equal(frames.size, 0);

    controller.moveTo('library', false, 'page', () => shown.push('library'));
    step(300);
    assert.deepEqual(shown, []);
    controller.moveTo('history', false, 'page', () => shown.push('history'));
    step(900);
    assert.deepEqual(shown, ['history']);
    assert.equal(sky.classList.has('is-train-moving'), false);
    assert.equal(frames.size, 0);
  } finally {
    controller.destroy();
  }
});

test('whole-sky parallax settles within six pixels and schedules no idle frames', () => {
  const {sky, moon, controller, frames, step, windowRef} = fakeEnvironment();
  try {
    const closed = moon.style.transform;
    windowRef.dispatchEvent(Object.assign(new Event('pointermove'), {clientX: 0, clientY: 0}));
    assert.equal(frames.size, 1);
    for (let i = 0; i < 100 && frames.size; i++) step(16);
    assert.equal(frames.size, 0);
    assert.equal(moon.style.transform, closed);
    const x = parseFloat(sky.style.values.get('--sky-parallax-x'));
    const y = parseFloat(sky.style.values.get('--sky-parallax-y'));
    close(Math.hypot(x, y), 6, 'parallax travel');
  } finally {
    controller.destroy();
  }
});

test('a hidden tab pauses the active train and reduced motion completes it without rAF', () => {
  const {sky, moon, controller, frames, step, reduced, documentRef} = fakeEnvironment();
  try {
    const closed = moon.style.transform;
    controller.moveTo('studio', true, 'prompt');
    step(200);
    const travelling = moon.style.transform;
    assert.notEqual(travelling, closed);
    documentRef.hidden = true;
    documentRef.dispatchEvent(new Event('visibilitychange'));
    assert.equal(sky.classList.has('is-motion-paused'), true);
    assert.equal(frames.size, 0);
    step(700);
    assert.equal(moon.style.transform, travelling);

    documentRef.hidden = false;
    documentRef.dispatchEvent(new Event('visibilitychange'));
    step(16);
    assert.equal(moon.style.transform, travelling);
    reduced.matches = true;
    reduced.dispatchEvent(new Event('change'));
    assert.notEqual(moon.style.transform, travelling);
    assert.match(moon.style.transform, /scale\(0\.68\)$/);
    assert.equal(sky.classList.has('is-motion-paused'), true);
    assert.equal(frames.size, 0);
  } finally {
    controller.destroy();
  }
});

test('a smaller window with a smaller root font shows the same sky, smaller', () => {
  // 1280 × 720 at 80% is the 1600 × 900 page; 1080 × 675 at 75% is the 1440 × 900 page.
  for (const [width, height, rem] of [[1600, 900, .8], [1440, 900, .75], [1920, 1200, .5]]) {
    for (const [page, open] of poses) {
      const full = restingSky(poseFor(page, open, width, height));
      const small = restingSky(poseFor(page, open, width * rem, height * rem, rem));
      const context = `${page} ${open} ${width}x${height} at ${rem}`;
      assert.ok(distance(small.center, {x: full.center.x * rem, y: full.center.y * rem}) < 1e-6, context);
      assert.ok(Math.abs(small.unit - full.unit * rem) < 1e-9, context);
      assert.ok(Math.abs(angleDifference(small.plateAngle - full.plateAngle)) < 1e-6, context);
      const regions = pageTextRegions(small);
      assert.deepEqual(regions.map(region => Object.values(region).map(value => Math.round(value * 1e6))),
        pageTextRegions(full).map(region => Object.values(region).map(value => Math.round(value * rem * 1e6))), context);
      assert.ok(moonClearsText(small, regions), context);
    }
  }
});

const compactSizes = [
  [320, 568, 'compact'],
  [360, 640, 'compact'], [390, 844, 'compact'], [430, 932, 'compact'],
  [768, 1024, 'compact'], [844, 390, 'compact-short'],
];

function assertCompactPlate(pose, context) {
  const {moon, plate} = skyParts(pose);
  const clearance = (SKY_TUNING.clearance.parallax + SKY_TUNING.clearance.text) * pose.rem;
  const zenith = pose.page === 'studio' && pose.promptOpen
    ? {x: -moon.radius - clearance, y: moon.center.y}
    : moon.center;
  close(distance(zenith, plate.center), zenithDistance(pose.unit), `${context}: zenith`);
  const corners = windowCorners(pose);
  const reach = corners.map(corner => distance(plate.center, corner));
  const outside = reach.filter(length => length > plate.radius);
  assert.equal(outside.length, 1, `${context}: the plate clips one corner`);
  close(outside[0] - plate.radius, pose.clipDepth, `${context}: clipped corner depth`);
  return moon;
}

test('compact poses mirror their moon seat, clear page text, and keep the plate over the window', () => {
  for (const [width, height, layout] of compactSizes) {
    const mirror = compactStudioLayout(width, 1, layout);
    const closed = restingSky(poseFor('studio', false, width, height, 1, layout));
    const studioMoon = assertCompactPlate(closed, `${width}×${height} studio`);
    close(studioMoon.center.x, mirror.seat.x + mirror.seat.size / 2, 'seat center x');
    close(studioMoon.center.y, mirror.seat.y + mirror.seat.size / 2, 'seat center y');
    close(studioMoon.radius, mirror.seat.size / 2 - 8, 'bezel inset from seat edge');
    assert.ok(studioMoon.orbitRadius < studioMoon.radius, 'setting markers fit inside the bezel');
    assert.ok(studioMoon.faceRadius * 1.42 < studioMoon.radius, 'pointer fits inside the bezel');
    assert.deepEqual(pageTextRegions(closed), []);
    assert.equal(moonControlsTop(closed), mirror.seat.y + mirror.seat.size);
    assert.equal(pageMoonInset(closed.unit, closed.rem, closed.layout), 0);
    assert.ok(moonClearsText(closed, pageTextRegions(closed)), `${width}×${height} studio clearance`);

    for (const [page, promptOpen] of [['studio', true], ['library', false], ['history', false], ['settings', false]]) {
      const state = restingSky(poseFor(page, promptOpen, width, height, 1, layout));
      const context = `${width}×${height} ${page} ${promptOpen}`;
      const moon = assertCompactPlate(state, context);
      if (page === 'studio') {
        close(moon.center.x, studioMoon.center.x - width, `${context}: seat shifted one screen left`);
        close(moon.center.y, studioMoon.center.y, `${context}: same seat height`);
        close(moon.radius, studioMoon.radius, `${context}: same size`);
      } else {
        const clearance = (SKY_TUNING.clearance.parallax + SKY_TUNING.clearance.text) * state.rem;
        const expectedX = page === 'history' ? -clearance : width + clearance;
        close(moon.center.x + (expectedX < 0 ? moon.radius : -moon.radius), expectedX,
          `${context}: bezel beyond window edge`);
      }
      assert.ok(moonClearsText(state, pageTextRegions(state)), `${context}: text clearance`);
      assertClear(moon, pageTextRegions(state), context);
    }
  }
});

test('compact prompt uses the sheet timing for the moon through the final frame in both directions', () => {
  const width = 390;
  const {moon, studio, controller, step, windowRef} = fakeEnvironment(width, 844);
  const tokens = {'--t-sheet': '360ms', '--ease-mech': 'cubic-bezier(.62, 0, .22, 1)'};
  windowRef.getComputedStyle = () => ({fontSize: '16px', getPropertyValue: name => tokens[name] ?? ''});
  const x = () => Number.parseFloat(moon.style.transform.split('(')[1]);
  const progress = () => sheetProgress(studio);
  const closed = x();
  try {
    for (const open of [true, false]) {
      controller.moveTo('studio', open, 'prompt');
      assert.equal(progress(), open ? 0 : 1);
      assert.equal(studio.classList.has('is-prompt-pushing'), true);
      step(158.4); // The midpoint of this Bézier curve is at 44% of the time.
      assert.ok(Math.abs(progress() - .5) < 1e-5);
      close(x(), closed - width * progress(), 'moon tracks moving views');
      step(165.6);
      assert.ok(progress() > 0 && progress() < 1, 'still travelling at 90% of the sheet duration');
      close(x(), closed - width * progress(), 'moon tracks moving views near the end');
      step(36);
      assert.equal(studio.classList.has('is-prompt-pushing'), false);
      for (const selector of ['.moon-zone', '.settings-zone', '#promptZone']) {
        assert.equal(studio.nodes.get(selector).style.values.has('transform'), false, `${selector} inline transform cleared`);
      }
      close(x(), open ? closed - width : closed, 'moon arrives with the sheet');
    }
  } finally {
    controller.destroy();
  }
});

test('compact prompt reverses from the rendered position and settles instantly with reduced motion', () => {
  const width = 390;
  const {moon, studio, controller, step, frames, reduced} = fakeEnvironment(width, 844);
  const x = () => Number.parseFloat(moon.style.transform.split('(')[1]);
  const progress = () => sheetProgress(studio);
  const closed = x();
  try {
    controller.moveTo('studio', true, 'prompt');
    step(180);
    for (const open of [false, true]) {
      const previous = progress();
      const previousX = x();
      controller.moveTo('studio', open, 'prompt');
      assert.equal(progress(), previous);
      assert.equal(x(), previousX);
      step(30);
      assert.ok(open ? progress() > previous : progress() < previous);
      close(x(), closed - width * progress(), 'moon tracks both reversals');
    }
    reduced.matches = true;
    reduced.dispatchEvent(new Event('change'));
    assert.equal(studio.classList.has('is-prompt-pushing'), false);
    assert.equal(frames.size, 0);
    close(x(), closed - width, 'reduced motion settles ongoing push');
    controller.moveTo('studio', false, 'prompt');
    assert.equal(studio.classList.has('is-prompt-pushing'), false);
    assert.equal(frames.size, 0);
    close(x(), closed, 'reduced motion closes instantly');
  } finally {
    controller.destroy();
  }
});

test('a compact push requested during navigation starts when the moon reaches the studio seat', () => {
  const width = 390;
  const {moon, studio, controller, step} = fakeEnvironment(width, 844);
  const x = () => Number.parseFloat(moon.style.transform.split('(')[1]);
  const progress = () => sheetProgress(studio);
  const closed = x();
  try {
    controller.moveTo('library', false, 'instant');
    controller.moveTo('studio', false, 'page');
    step(80);
    const entering = x();
    controller.moveTo('studio', true, 'prompt');
    assert.equal(x(), entering, 'requesting the prompt does not jump to the seat');
    step(200);
    assert.equal(progress(), 0, 'design stays in place while the moon is still arriving');
    step(260);
    close(x(), closed, 'moon reaches its original seat before the push');
    step(180);
    assert.ok(progress() > 0 && progress() < 1);
    close(x(), closed - width * progress(), 'moon and views move together after the page glide');
    step(180);
    close(x(), closed - width, 'moon arrives on time');
  } finally {
    controller.destroy();
  }
});

test('compact page glides clear incoming text before their 600 ms motion ends', () => {
  for (const [width, height, layout] of compactSizes) {
    const start = restingSky(poseFor('studio', false, width, height, 1, layout));
    const target = poseFor('library', false, width, height, 1, layout);
    const route = skyMotion(start, target, 600);
    let clearAt = Infinity;
    for (let elapsed = 0; elapsed <= 600; elapsed += 30) {
      const state = sampleSky(route, elapsed);
      if (moonClearsText(state, pageTextRegions(state, target.page))) {
        clearAt = elapsed;
        break;
      }
    }
    assert.ok(clearAt < 600, `${width}×${height}: target text clears early`);
    const arrived = sampleSky(route, clearAt);
    assert.ok(Math.abs(distance(arrived.center, target.center)) < 1e-6, `${width}×${height}: moon reaches seat before plate turn ends`);
    const {moon, plate} = skyParts(arrived);
    close(distance(moon.center, plate.center), zenithDistance(arrived.unit), `${width}×${height}: zenith during late turn`);
  }
});

test('compact poses remain finite when the on-screen keyboard leaves a short viewport', () => {
  for (const [width, height, layout] of [[320, 180, 'compact-short'], [360, 240, 'compact']]) {
    for (const [page, promptOpen] of poses) {
      const pose = poseFor(page, promptOpen, width, height, 1, layout);
      const {moon, plate} = skyParts(pose);
      assert.ok(Number.isFinite(pose.plateAngle), `${width}×${height} ${page} angle`);
      assert.ok(Number.isFinite(pose.clipDepth), `${width}×${height} ${page} clip depth`);
      for (const point of [pose.center, moon.center, plate.center]) {
        assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${width}×${height} ${page} position`);
      }
    }
  }
});

test('sky follows both compact media queries, removes compact inline studio geometry, and restores wide styles', () => {
  const {sky, studio, controller, frames, step, compact, compactShort, documentRef, windowRef} = fakeEnvironment();
  try {
    assert.equal(studio.style.values.get('--studio-settings-inset'), '1.5rem');
    windowRef.innerWidth = sky.clientWidth = 360;
    windowRef.innerHeight = sky.clientHeight = 640;
    compact.matches = true;
    compact.dispatchEvent(new Event('change'));
    assert.equal(documentRef.documentElement.style.values.get('--page-moon-inset'), '0px');
    assert.equal(studio.style.values.has('--studio-settings-inset'), false);
    assert.equal(studio.style.values.has('--moon-controls-top'), false);
    assert.equal(studio.style.values.has('--studio-moon-track'), false);
    assert.equal(studio.style.values.has('--studio-track-gutter'), false);
    assert.equal(studio.style.values.has('--studio-prompt-track'), false);

    let revealed = false;
    controller.moveTo('library', false, 'page', () => { revealed = true; });
    step(540);
    assert.equal(revealed, true);
    assert.equal(sky.classList.has('is-train-moving'), true);
    step(60);
    assert.equal(sky.classList.has('is-train-moving'), false);
    controller.moveTo('studio', false, 'instant');
    assert.equal(frames.size, 0);

    windowRef.innerWidth = sky.clientWidth = 844;
    windowRef.innerHeight = sky.clientHeight = 390;
    compactShort.matches = true;
    compactShort.dispatchEvent(new Event('change'));
    assert.equal(frames.size, 0);
    const short = poseFor('studio', false, 844, 390, 1, 'compact-short');
    close(skyParts(short).moon.center.x, 112, 'compact-short seat center');
    close(skyParts(short).moon.center.y, 128, 'compact-short seat center');

    compact.matches = false;
    compactShort.matches = false;
    compact.dispatchEvent(new Event('change'));
    assert.equal(documentRef.documentElement.style.values.get('--page-moon-inset'),
      `${pageMoonInset(poseFor('studio', false, 844, 390).unit)}px`);
    assert.equal(studio.style.values.get('--studio-settings-inset'), '1.5rem');
    for (const property of ['--moon-controls-top', '--studio-moon-track', '--studio-track-gutter', '--studio-prompt-track']) {
      assert.equal(studio.style.values.has(property), true, `${property} restored in wide`);
    }
  } finally {
    controller.destroy();
  }
});
