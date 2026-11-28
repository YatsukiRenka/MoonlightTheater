import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {moonMechanismMarkup, starAngle} from './instrument.mjs';
import {mountSky} from './sky.mjs';
import {
  GEAR_NAMES, SKY_TUNING, chromeTextRegions, idleSpeeds, moonClearsText, pageTextRegions, poseFor,
  restingTrain, sampleTrain, trainMotion, trainParts,
} from './sky-poses.mjs';
import {studioZones} from './studio-layout.mjs';

const sizes = [[1280, 720], [1440, 900], [1920, 1080]];
const poses = [['studio', false], ['studio', true], ['library', false], ['history', false], ['settings', false]];
const {text, parallax} = SKY_TUNING.clearance;
const angleDifference = degrees => ((degrees + 180) % 360 + 360) % 360 - 180;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const skyCss = readFileSync(new URL('./sky.css', import.meta.url), 'utf8');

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

function assertGeometry(state, context) {
  const parts = trainParts(state);
  const [moon, ...wheels] = parts;
  for (const [i, length] of SKY_TUNING.links.entries()) {
    close(distance(parts[i].center, parts[i + 1].center), length * state.unit, context);
  }
  const ring = wheels.pop();
  const {width, height} = state;
  for (const {center: {x, y}} of wheels) {
    assert.ok(x >= parallax && x <= width - parallax && y >= parallax && y <= height - parallax, context);
  }
  // W3 lies inside the rim, while a viewport corner lies outside it for any parallax.
  assert.ok(distance(ring.center, parts[3].center) < ring.radius, context);
  const farthest = Math.max(...[{x: 0, y: 0}, {x: width, y: 0}, {x: 0, y: height}, {x: width, y: height}]
    .map(corner => distance(ring.center, corner)));
  assert.ok(farthest - parallax > ring.radius, `${context}: R must cut the viewport`);
  assert.ok(ring.radius * 2 > Math.max(width, height), `${context}: R cannot fit in the viewport`);
  assert.ok(moon.center.x >= moon.radius + parallax && width - moon.center.x >= moon.radius + parallax, context);
  assertClear(moon, chromeTextRegions(state), context);
  return moon;
}

function assertRolling(start, state, context) {
  const parts = trainParts(state);
  const before = trainParts(start);
  for (let i = 0; i < parts.length - 1; i++) {
    const heading = (a, b) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    const deltaAlpha = angleDifference(heading(parts[i].center, parts[i + 1].center)
      - heading(before[i].center, before[i + 1].center));
    const deltaPrior = state.rotations[i] - start.rotations[i];
    const ratio = parts[i].pitchRadius / parts[i + 1].pitchRadius;
    const expected = i < 3
      ? -ratio * deltaPrior + (1 + ratio) * deltaAlpha
      : ratio * deltaPrior + (1 - ratio) * deltaAlpha;
    close(state.rotations[i + 1] - start.rotations[i + 1], expected, context);
  }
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

test('resting poses place the whole moon outside running text and keep the chain geometry at each desktop size', () => {
  for (const [width, height] of sizes) {
    for (const [name, open] of poses) {
      const context = `${width}×${height} ${name} ${open}`;
      const pose = restingTrain(poseFor(name, open, width, height));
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
  const gearCss = cssDeclarations(skyCss, '.gear-spin', 'bezel tick rotation');
  const orbitCss = cssDeclarations(skyCss, '.moon-orbit, .rule', 'orbit and pointer rotation');
  assert.match(dialCss, /transform-origin:\s*0\s+0\s*;/);
  assert.match(overlayCss, /position:\s*absolute\s*;/);
  assert.match(overlayCss, /inset:\s*0\s*;/);
  assert.match(overlayCss, /width:\s*100%\s*;/);
  assert.match(overlayCss, /height:\s*100%\s*;/);
  assert.doesNotMatch(overlayCss, /(?:^|;)\s*translate\s*:/);
  assert.match(gearCss, /transform-box:\s*view-box\s*;/);
  assert.match(gearCss, /transform-origin:\s*0\s+0\s*;/);
  assert.match(orbitCss, /transform-box:\s*view-box\s*;/);
  assert.match(orbitCss, /transform-origin:\s*0\s+0\s*;/);

  for (const [width, height] of sizes) {
    for (const [page, promptOpen] of poses) {
      const {moon, controller} = fakeEnvironment(width, height);
      try {
        controller.moveTo(page, promptOpen, 'instant');
        const pose = poseFor(page, promptOpen, width, height);
        const [part] = trainParts(pose);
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
    const start = restingTrain(poseFor('studio', false, 1440, 900));
    const target = poseFor('studio', true, 1440, 900);
    controller.moveTo('studio', true, 'prompt');
    step(300);
    const moving = sampleTrain(trainMotion(start, target, SKY_TUNING.duration.prompt), 300);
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
  const route = trainMotion(start, target, duration);
  assert.deepEqual(sampleTrain(route, 0), start);
  let showText = false;
  let previous = start;
  for (let step = 0; step <= 20; step++) {
    const sample = sampleTrain(route, duration * step / 20);
    const label = `${context} at ${step * 5}%`;
    const moon = assertGeometry(sample, label);
    assertRolling(previous, sample, label);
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

test('every glide and sampled interruption keeps link lengths, rolling, viewport and text clearance', () => {
  for (const [width, height] of sizes) {
    for (const [fromPage, fromOpen] of poses) {
      const start = restingTrain(poseFor(fromPage, fromOpen, width, height));
      for (const [toPage, toOpen] of poses) {
        assertMotion(start, poseFor(toPage, toOpen, width, height),
          `${width}×${height} ${fromPage} ${fromOpen} to ${toPage} ${toOpen}`, true);
      }
    }
  }
});

test('M rolls by its travelled distance, visibly turns the face, and returns its face to the cast frame', () => {
  const start = restingTrain(poseFor('studio', false, 1440, 900));
  const target = poseFor('studio', true, 1440, 900);
  const route = trainMotion(start, target, 600);
  const onTheWay = sampleTrain(route, 300);
  const end = sampleTrain(route, 600);
  const angle = -distance(start.center, onTheWay.center) / trainParts(start)[0].pitchRadius * 180 / Math.PI;
  close(onTheWay.rotations[0], angle, 'driver rolls through path distance');
  assert.notEqual(onTheWay.faceAngle, 0);
  assertStudioFrame(end, 'fixed star and readout frame');
  assert.notEqual(end.rotations[0], 0, 'the geared bezel preserves its roll');
});

test('idle turns M in four minutes and keeps each mesh rolling at fixed link angles', () => {
  const speeds = idleSpeeds();
  const start = restingTrain(poseFor('studio', false, 1440, 900));
  const running = {...start, rotations: speeds.map(speed => speed * 240_000)};
  close(running.rotations[0], 360, 'M period');
  assertRolling(start, running, 'idle');
  assertStudioFrame(running, 'no idle rotation of face or stars');
});

function fakeElement() {
  return {
    style: {values: new Map(), setProperty(name, value) { this.values.set(name, value); }},
    nodes: new Map(),
    attributes: new Map(),
    classList: new Set(),
    querySelector(selector) { return this.nodes.get(selector); },
    setAttribute(name, value) { this.attributes.set(name, value); },
  };
}

function fakeEnvironment(width = 1440, height = 900) {
  let time = 0;
  let nextFrame = 1;
  const frames = new Map();
  const reduced = Object.assign(new EventTarget(), {matches: false});
  const documentRef = Object.assign(new EventTarget(), {hidden: false, documentElement: fakeElement()});
  const windowRef = Object.assign(new EventTarget(), {
    innerWidth: width,
    innerHeight: height,
    performance: {now: () => time},
    matchMedia: () => reduced,
    requestAnimationFrame(callback) { const id = nextFrame++; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const sky = Object.assign(fakeElement(), {clientWidth: width, clientHeight: height, dataset: {}});
  sky.classList.toggle = (name, on) => on ? sky.classList.add(name) : sky.classList.delete(name);
  sky.classList.remove = name => sky.classList.delete(name);
  const moon = fakeElement();
  const studio = fakeElement();
  sky.nodes.set('#dial', moon);
  for (const selector of ['.aperture', '.moon-orbit', '.moon-bezel-spin']) moon.nodes.set(selector, fakeElement());
  for (const name of GEAR_NAMES.slice(1)) {
    const gear = fakeElement();
    gear.nodes.set('.gear-spin', fakeElement());
    sky.nodes.set(`[data-gear="${name}"]`, gear);
  }
  function step(ms) {
    time += ms;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(time);
  }
  const controller = mountSky(sky, {studio, documentRef, windowRef, reduced, ResizeObserverRef: null});
  return {sky, moon, studio, controller, frames, step, reduced, documentRef, windowRef};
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
