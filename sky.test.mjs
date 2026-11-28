import assert from 'node:assert/strict';
import test from 'node:test';
import {mountSky, poseFor} from './sky.mjs';
import {STUDIO_ORBIT_GAP, studioZones} from './studio-layout.mjs';

const viewports = [[1280, 720], [1440, 900], [1920, 1080]];
const pages = ['studio', 'library', 'history', 'settings'];
const MOON_PARALLAX_LIMIT = 3;

function moonBox(pose) {
  return {
    x: pose.moon.center.x - pose.moon.radius,
    y: pose.moon.center.y - pose.moon.radius,
    width: pose.moon.radius * 2,
    height: pose.moon.radius * 2,
  };
}

function studioOrbitBox(pose) {
  const radius = pose.moon.orbitDiameter / 2;
  return {
    x: pose.moon.center.x - radius,
    y: pose.moon.center.y - radius,
    width: radius * 2,
    height: radius * 2,
  };
}

function overlaps(first, second) {
  return first.x < second.x + second.width
    && first.x + first.width > second.x
    && first.y < second.y + second.height
    && first.y + first.height > second.y;
}

function clearance(first, second) {
  const horizontal = Math.max(
    second.x - (first.x + first.width),
    first.x - (second.x + second.width),
    0,
  );
  const vertical = Math.max(
    second.y - (first.y + first.height),
    first.y - (second.y + second.height),
    0,
  );
  return Math.hypot(horizontal, vertical);
}

function expandForParallax(box, allowance) {
  return {
    x: box.x - allowance,
    y: box.y - allowance,
    width: box.width + allowance * 2,
    height: box.height + allowance * 2,
  };
}

test('every page pose keeps moon inside viewport and 24px clear of text and controls', () => {
  for (const [width, height] of viewports) {
    for (const page of pages) {
      for (const promptOpen of [false, true]) {
        const pose = poseFor(page, promptOpen, width, height);
        const box = moonBox(pose);
        assert.ok(box.x >= 0, `${width}×${height} ${page} left ${box.x}`);
        assert.ok(box.y >= 0, `${width}×${height} ${page} top ${box.y}`);
        assert.ok(box.x + box.width <= width, `${width}×${height} ${page} right`);
        assert.ok(box.y + box.height <= height, `${width}×${height} ${page} bottom`);
        const movingMoonBox = expandForParallax(box, MOON_PARALLAX_LIMIT);
        for (const region of pose.textRegions) {
          const minimumClearance = clearance(movingMoonBox, region);
          assert.ok(minimumClearance >= 24,
            `${width}x${height} ${page} worst-case clearance ${minimumClearance}px from ${JSON.stringify(region)}`);
        }
      }
    }
  }
});

test('the studio orbit stays clear of settings and prompt zones at every desktop size', () => {
  for (const [width, height] of viewports) {
    for (const promptOpen of [false, true]) {
      const pose = poseFor('studio', promptOpen, width, height);
      for (const region of pose.textRegions) {
        assert.equal(overlaps(studioOrbitBox(pose), region), false,
          `${width}x${height} studio orbit overlaps ${JSON.stringify(region)}`);
      }
    }
  }
});

test('the studio moon follows zone and control-stack geometry in both poses', () => {
  const closed = poseFor('studio', false, 1440, 900);
  const open = poseFor('studio', true, 1440, 900);
  const closedZone = studioZones(1440, false).moon;
  const openZone = studioZones(1440, true).moon;
  const centerY = 900 / 2 - (STUDIO_ORBIT_GAP + 56) / 2;
  assert.deepEqual(closed.moon.center, {x: closedZone.x + closedZone.width / 2, y: centerY});
  assert.equal(closed.moon.scale, 1);
  assert.deepEqual(open.moon.center, {x: openZone.x + openZone.width / 2, y: centerY});
  assert.equal(open.moon.scale, .68);
  assert.equal(open.plate.scale, .72);
  assert.equal(open.plate.rotate, 0);
  assert.equal(closed.moon.orbitDiameter, 330);
  assert.equal(open.moon.orbitDiameter, 224.4);
});

test('control height moves the centered moon stack without changing orbit ratio', () => {
  const short = poseFor('studio', false, 1280, 720, {controlsHeight: 56});
  const tall = poseFor('studio', false, 1280, 720, {controlsHeight: 120});
  assert.equal(short.moon.center.y, 318);
  assert.equal(tall.moon.center.y, 286);
  assert.equal(short.moon.orbitDiameter / (short.moon.radius * 2), 1.5);
  assert.equal(tall.moon.orbitDiameter / (tall.moon.radius * 2), 1.5);
});

test('other pages reserve different corner margins and use restrained plate shifts', () => {
  const [width, height] = [1440, 900];
  const poses = ['library', 'history', 'settings'].map(page => poseFor(page, false, width, height));
  assert.deepEqual(poses.map(pose => pose.moon.center), [
    {x: 1360, y: 154},
    {x: 80, y: 746},
    {x: 80, y: 154},
  ]);
  assert.deepEqual(poses.map(pose => pose.plate.rotate), [-18, 14, 26]);
  assert.deepEqual(poses.map(pose => pose.plate.origin), [
    {x: 1360, y: 154},
    {x: 80, y: 746},
    {x: 80, y: 154},
  ]);
  assert.deepEqual(poses.map(pose => pose.plate.translate), [
    {x: -92, y: 44},
    {x: 64, y: -44},
    {x: -54, y: -78},
  ]);
  assert.ok(poses.every(pose => pose.moon.scale === .5));
});

function fakeStyle() {
  return {
    transform: '',
    translate: '',
    width: '',
    height: '',
    values: new Map(),
    setProperty(name, value) { this.values.set(name, value); },
  };
}

function fakeEnvironment(width = 1440, height = 900) {
  const pendingFrames = [];
  let nextFrame = 1;
  const reduced = Object.assign(new EventTarget(), {matches: false});
  const documentRef = Object.assign(new EventTarget(), {hidden: false});
  const windowRef = Object.assign(new EventTarget(), {
    innerWidth: width,
    innerHeight: height,
    matchMedia: () => reduced,
    requestAnimationFrame(callback) {
      const id = nextFrame++;
      pendingFrames.push({id, callback});
      return id;
    },
    cancelAnimationFrame(id) {
      const index = pendingFrames.findIndex(frame => frame.id === id);
      if (index >= 0) pendingFrames.splice(index, 1);
    },
  });
  const plate = {style: fakeStyle()};
  const moon = {style: fakeStyle()};
  const classes = new Set();
  const sky = {
    clientWidth: width,
    clientHeight: height,
    style: fakeStyle(),
    dataset: {},
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
    },
    querySelector(selector) {
      return selector === '#skyPlate' ? plate : selector === '#dial' ? moon : null;
    },
  };
  class ResizeObserverMock {
    observe() {}
    disconnect() {}
  }
  const mount = options => mountSky(sky, {
    plate,
    moon,
    studio: null,
    readout: null,
    documentRef,
    windowRef,
    ResizeObserverRef: ResizeObserverMock,
    reduced,
    ...options,
  });
  return {sky, plate, moon, classes, documentRef, windowRef, reduced, pendingFrames, mount};
}

test('pose targets retarget directly from current transforms and set page or prompt duration', () => {
  const {sky, plate, moon, mount} = fakeEnvironment();
  const controller = mount();
  try {
    controller.moveTo('studio', false, 'instant');
    const closedTransform = plate.style.transform;
    controller.moveTo('studio', true, 'prompt');
    const openTransform = plate.style.transform;
    assert.notEqual(openTransform, closedTransform);
    assert.equal(sky.dataset.motion, 'prompt');
    assert.match(moon.style.transform, /scale\(0\.68\)$/);

    controller.moveTo('studio', false, 'prompt');
    assert.equal(plate.style.transform, closedTransform);
    assert.equal(sky.dataset.motion, 'prompt');

    controller.moveTo('library', false, 'page');
    assert.notEqual(plate.style.transform, closedTransform);
    assert.equal(sky.dataset.motion, 'page');
    assert.match(moon.style.transform, /scale\(0\.5\)$/);
  } finally {
    controller.destroy();
  }
});

test('parallax caps movement at six pixels, eases to rest, and stops scheduling frames', () => {
  const {plate, moon, windowRef, pendingFrames, mount} = fakeEnvironment(1440, 900);
  const controller = mount();
  try {
    windowRef.dispatchEvent(Object.assign(new Event('pointermove'), {clientX: 0, clientY: 0}));
    assert.equal(pendingFrames.length, 1);
    let steps = 0;
    while (pendingFrames.length && steps < 100) {
      pendingFrames.shift().callback();
      steps++;
    }
    assert.ok(steps < 100, 'parallax settles');
    assert.equal(pendingFrames.length, 0, 'no frame remains scheduled at rest');
    const [plateX, plateY] = plate.style.translate.match(/-?\d+(?:\.\d+)?/g).map(Number);
    const [moonX, moonY] = moon.style.translate.match(/-?\d+(?:\.\d+)?/g).map(Number);
    assert.ok(Math.hypot(plateX, plateY) <= 6);
    assert.ok(Math.hypot(moonX, moonY) <= 3);

    windowRef.dispatchEvent(Object.assign(new Event('pointermove'), {clientX: 720, clientY: 450}));
    while (pendingFrames.length && steps < 200) {
      pendingFrames.shift().callback();
      steps++;
    }
    assert.equal(pendingFrames.length, 0, 'settling back to centre also stops rAF');
  } finally {
    controller.destroy();
  }
});

test('hidden tabs and reduced motion pause ambient motion and parallax', () => {
  const {sky, documentRef, windowRef, reduced, pendingFrames, mount} = fakeEnvironment();
  const controller = mount();
  try {
    assert.equal(sky.classList.contains('is-motion-paused'), false);
    documentRef.hidden = true;
    documentRef.dispatchEvent(new Event('visibilitychange'));
    assert.equal(sky.classList.contains('is-motion-paused'), true);
    windowRef.dispatchEvent(Object.assign(new Event('pointermove'), {clientX: 0, clientY: 0}));
    assert.equal(pendingFrames.length, 0);

    documentRef.hidden = false;
    documentRef.dispatchEvent(new Event('visibilitychange'));
    reduced.matches = true;
    reduced.dispatchEvent(new Event('change'));
    assert.equal(sky.classList.contains('is-motion-paused'), true);
    windowRef.dispatchEvent(Object.assign(new Event('pointermove'), {clientX: 0, clientY: 0}));
    assert.equal(pendingFrames.length, 0);
  } finally {
    controller.destroy();
  }
});
