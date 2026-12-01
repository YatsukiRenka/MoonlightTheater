import assert from 'node:assert/strict';
import test from 'node:test';
import {mountMoon} from './moon-gl.mjs';
import {
  CRATERS, DISC, MARIA, RAYS, bezier, craterRelief, createCanvasMoon, illumination, lunation,
  mareBoundaryDistance, moonInks, moonLight, phaseIndex, phaseNames, tritone, washPools,
} from './moon-surface.mjs';

const TAU = Math.PI * 2;
const unit = ([x, y, z]) => Math.abs(Math.hypot(x, y, z) - 1) < 1e-9;

test('the near side is fixed: maria and ray craters sit where they are on the Moon', () => {
  assert.ok(MARIA.every(unit) && RAYS.every(unit));
  const [tycho, copernicus, aristarchus] = RAYS;
  // Seen from the Earth with north up: Tycho in the south, Copernicus near the centre a little west,
  // Aristarchus further west and north; Mare Crisium near the eastern limb.
  assert.ok(tycho[1] < -.6 && tycho[0] < 0);
  assert.ok(copernicus[1] > 0 && copernicus[0] < 0 && copernicus[2] > .9);
  assert.ok(aristarchus[0] < copernicus[0] && aristarchus[1] > copernicus[1]);
  const crisium = MARIA[7];
  assert.ok(crisium[0] > .8 && crisium[1] > 0);
  // The crater field is the same on every load, all on the visible hemisphere.
  assert.equal(CRATERS.length, 64);
  assert.ok(CRATERS.every(([x, y, z, radius]) => unit([x, y, z]) && z >= 0 && radius > 0 && radius < .2));
  assert.ok(DISC > .85 && DISC < 1);
});

function shorelineRadius(index) {
  const [cx, cy, cz, reach] = MARIA[index];
  const centre = [cx, cy, cz];
  const horizontal = Math.hypot(cx, cz);
  const east = [cz / horizontal, 0, -cx / horizontal];
  const north = [-cx * cy / horizontal, horizontal, -cz * cy / horizontal];
  // Find each edge along a great-circle ray so limb projection cannot fake an irregular outline.
  return angle => {
    const tangent = east.map((value, axis) => value * Math.cos(angle) + north[axis] * Math.sin(angle));
    const distanceAt = radius => mareBoundaryDistance(...centre.map((value, axis) =>
      value * Math.cos(radius) + tangent[axis] * Math.sin(radius)), index);
    let inside = 0;
    let outside = 2 * reach;
    assert.ok(distanceAt(inside) < 0 && distanceAt(outside) > 0);
    for (let step = 0; step < 20; step++) {
      const midpoint = (inside + outside) / 2;
      if (distanceAt(midpoint) < 0) inside = midpoint;
      else outside = midpoint;
    }
    return (inside + outside) / 2;
  };
}

function arcDeviation([start, second, middle, fourth, end]) {
  // Use three points to reconstruct a possible circle, then check the two held-out points.
  const [x, y] = middle.map((value, axis) => value - start[axis]);
  const [u, v] = end.map((value, axis) => value - start[axis]);
  const determinant = 2 * (x * v - y * u);
  if (Math.abs(determinant) < 1e-8) return Infinity;
  const middleLength = x * x + y * y;
  const endLength = u * u + v * v;
  const centreX = start[0] + (middleLength * v - endLength * y) / determinant;
  const centreY = start[1] + (endLength * x - middleLength * u) / determinant;
  const radius = Math.hypot(start[0] - centreX, start[1] - centreY);
  return Math.max(...[second, fourth].map(([px, py]) => Math.abs(Math.hypot(px - centreX, py - centreY) - radius)));
}

test('fixed maria have variable radii and no circular arc spanning more than 40 degrees', () => {
  const samples = 32;
  for (const [index, [,,, reach]] of MARIA.entries()) {
    const radiusAt = shorelineRadius(index);
    const radii = Array.from({length: samples}, (_, sample) => radiusAt(sample * TAU / samples));
    const mean = radii.reduce((sum, radius) => sum + radius, 0) / samples;
    const variance = radii.reduce((sum, radius) => sum + (radius - mean) ** 2, 0) / samples;
    assert.ok(Math.sqrt(variance) / mean >= .12, `mare ${index}: shoreline radius varies by direction`);
    assert.ok(Math.abs(mean / reach - 1) < .1, `mare ${index}: average radius stays near its nominal reach`);

    for (let start = 0; start < 2 * samples; start++) {
      // Sweep overlapping 40-degree windows. A circle predicts both held-out points
      // to within 0.6% of the mare's mean radius when the edge is effectively circular.
      const window = Array.from({length: 5}, (_, offset) => {
        const angle = start * TAU / (2 * samples) + offset * TAU / 36;
        const radius = radiusAt(angle);
        return [radius * Math.cos(angle), radius * Math.sin(angle)];
      });
      assert.ok(arcDeviation(window) > .006 * mean, `mare ${index}: circular arc from sample ${start}`);
    }
  }
});

test('the palette becomes a tritone sorted by luminance', () => {
  const tones = tritone(['#fff3e0', '#f2a9c6', '#9b3557']);
  assert.deepEqual(tones.dark, [0x9b, 0x35, 0x57]);
  assert.deepEqual(tones.mid, [0xf2, 0xa9, 0xc6]);
  assert.deepEqual(tones.light, [0xff, 0xf3, 0xe0]);
  // Order of the swatches does not matter.
  assert.deepEqual(tritone(['#9b3557', '#fff3e0', '#f2a9c6']), tones);
});

test('the moon accepts the short and alpha hex forms a library palette can declare', () => {
  assert.deepEqual(tritone(['#123', '#987f', '#ccddeeff']), tritone(['#112233', '#998877', '#ccddee']));
});

test('palettes without three swatches use the silver fallback', () => {
  const silver = tritone([]);
  for (const colors of [undefined, null, ['#fff'], ['red', 'blue', 'green'], ['#123456', '#abcdef']]) {
    assert.deepEqual(tritone(colors), silver);
  }
  const lum = ([r, g, b]) => .2126 * r + .7152 * g + .0722 * b;
  assert.ok(lum(silver.dark) < lum(silver.mid) && lum(silver.mid) < lum(silver.light));
});

const saturatedPalettes = {
  strawberry: ['#fff3e0', '#f2a9c6', '#9b3557'],
  navy: ['#343e5e', '#dedee0', '#b58567'],
  vermilion: ['#302d34', '#f2efeb', '#c64a47'],
  coral: ['#f18e7c', '#b6d8e7', '#404050'],
  forest: ['#7bb9af', '#f5e6c9', '#60493e'],
};
const themeFields = [
  {night: [11, 9, 18], paperNight: false},
  {night: [239, 234, 245], paperNight: true},
];

test('the wash uses three palette inks in dark and light themes', () => {
  for (const swatches of Object.values(saturatedPalettes)) {
    const tones = tritone(swatches);
    for (const {night, paperNight} of themeFields) {
      const inks = moonInks(tones, night, paperNight);
      assert.equal(inks.pools.length, 3);
      assert.ok(inks.pools.every(ink => ink.every(Number.isFinite)));
      assert.ok(inks.terminator.every(Number.isFinite));
    }
  }
  const palette = moonInks(tritone([]), themeFields[0].night, false);
  const namedSilver = moonInks(tritone(['#ece7f4', '#8a8396', '#2a2238']), themeFields[0].night, false);
  assert.deepEqual(palette.pools, namedSilver.pools, 'manual palettes keep the silver wash inks');
});

test('wash pool centres are seed-stable and remain on the lit visible hemisphere', () => {
  const first = washPools('R10-M: seed 01', .72 * Math.PI, 23);
  const repeat = washPools('R10-M: seed 01', .72 * Math.PI, 23);
  const otherSeed = washPools('R10-M: seed 02', .72 * Math.PI, 23);
  assert.deepEqual(repeat, first);
  assert.equal(first.length, 3);
  assert.notDeepEqual(otherSeed, first, 'different seeds place the wash differently');

  for (const [x, y, radius] of first) {
    assert.ok(x * x + y * y < 1, 'pool centre lies on visible disc');
    assert.ok(radius > 0 && radius < 1, 'pool radius fits lunar coordinates');
    const [lightX, lightY, lightZ] = moonLight(.72 * Math.PI, 23);
    const z = Math.sqrt(1 - x * x - y * y);
    assert.ok(x * lightX + y * lightY + z * lightZ > 0, 'pool centre lies on illuminated hemisphere');
  }
});

test('legacy art style does not enter moon render inputs', t => {
  const prior = new Map();
  const install = (name, value) => {
    prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {value, configurable: true});
  };
  t.after(() => {
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const forced = Object.assign(new EventTarget(), {matches: true});
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible', documentElement: {dataset: {theme: 'dark'}},
  });
  install('document', document);
  install('matchMedia', query => query === '(forced-colors: active)' ? forced : {
    matches: false,
    addEventListener() {},
  });
  install('getComputedStyle', () => ({getPropertyValue: () => '#0b0912'}));
  install('ResizeObserver', class { observe() {} });

  const snapshots = [];
  const aperture = {querySelector: () => ({}), clientWidth: 24};
  const moon = mountMoon(aperture, {onFallback: view => snapshots.push(view)});
  const cast = {phase: .78 * Math.PI, tilt: -23, seed: 'art-style-seed', colors: saturatedPalettes.strawberry};
  moon.show({...cast, style: 'clean_cel'});
  moon.show({...cast, style: 'soft_pastel'});

  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1], snapshots[0]);
  assert.equal(Object.hasOwn(snapshots[0], 'style'), false);
});

test('tilt rotates the light in the image plane without changing its elevation', () => {
  const phase = .71 * Math.PI;
  const untilted = moonLight(phase, 0);
  const tilted = moonLight(phase, 27);
  assert.ok(Math.abs(Math.hypot(...untilted) - 1) < 1e-12);
  assert.ok(Math.abs(Math.hypot(...tilted) - 1) < 1e-12);
  assert.equal(tilted[2], untilted[2]);
  assert.ok(Math.abs(tilted[1]) > .1);
});

function projectedTilt([x, y]) {
  if (Math.hypot(x, y) < .08) return null;
  let degrees = Math.atan2(y, x) * 180 / Math.PI;
  degrees = ((degrees + 90) % 180 + 180) % 180 - 90;
  return degrees;
}

const projectedSine = ([x, y]) => Math.sign(x) * Math.hypot(x, y);

test('the reading names the phase and its illumination', () => {
  assert.equal(illumination(0), 0);
  assert.equal(illumination(Math.PI), 100);
  assert.equal(illumination(Math.PI / 2), 50);
  assert.equal(illumination(TAU), 0);
  const name = phase => phaseNames[phaseIndex(phase)];
  assert.equal(name(.2 * Math.PI), '蛾眉月');
  assert.equal(name(.5 * Math.PI), '上弦月');
  assert.equal(name(.8 * Math.PI), '盈凸月');
  assert.equal(name(Math.PI), '满月');
  assert.equal(name(1.2 * Math.PI), '亏凸月');
  assert.equal(name(1.5 * Math.PI), '下弦月');
  assert.equal(name(1.8 * Math.PI), '残月');
  assert.equal(name(1.5 * Math.PI + 4 * TAU), '下弦月');
  assert.equal(name(-.5 * Math.PI), '下弦月');
});

function paintedMoon(width = 225) {
  let image;
  const canvas = {width, height: width, getContext: () => ({
    createImageData: (width, height) => ({data: new Uint8ClampedArray(width * height * 4)}),
    putImageData: frame => { image = frame; },
  })};
  const moon = createCanvasMoon(canvas);
  const tones = tritone(saturatedPalettes.strawberry);
  moon.build(width);
  const at = (x, y) => {
    const column = Math.floor(canvas.width * (1 + x * DISC) / 2);
    const row = Math.floor(canvas.height * (1 - y * DISC) / 2);
    const offset = (row * canvas.width + column) * 4;
    return [...image.data.slice(offset, offset + 4)];
  };
  return {moon, tones, at};
}

test('the Canvas2D renderer keeps a bounded terrain map while scaling its output', () => {
  let createdImage;
  let imageAllocations = 0;
  const canvas = {width: 448, height: 448, getContext: () => ({
    createImageData: (width, height) => {
      imageAllocations++;
      return createdImage = {width, height, data: new Uint8ClampedArray(width * height * 4)};
    },
    putImageData: image => { createdImage = image; },
  })};
  const moon = createCanvasMoon(canvas);
  moon.build(448);
  const terrainSize = moon.size;
  moon.build(448);
  assert.ok(terrainSize <= 320, 'terrain resolution stays bounded');
  assert.equal(moon.size, terrainSize, 'resizing does not rebuild or resize terrain');
  moon.render({phase: Math.PI, tones: tritone(), seed: 'first'});
  assert.equal(createdImage.width, 448, 'the wash scales to the device-pixel canvas');
  assert.equal(createdImage.height, 448);
  assert.equal(imageAllocations, 1, 'render cache allocates one output frame per size');
  canvas.width = canvas.height = 512;
  moon.render({phase: Math.PI, tones: tritone(), seed: 'first'});
  assert.equal(createdImage.width, 512);
  assert.equal(imageAllocations, 2, 'only resized output frame reallocates');
  assert.equal(moon.size, terrainSize, 'output resize reuses the cached terrain map');
});

const linearBytes = Array.from({length: 256}, (_, byte) => {
  const value = byte / 255;
  return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
});

function oklabFromLinear([r, g, b]) {
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [
    .2104542553 * l + .7936177850 * m - .0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + .4505937099 * s,
    .0259040371 * l + .7827717662 * m - .8086757660 * s,
  ];
}

const pixelLab = rgba => oklabFromLinear(rgba.slice(0, 3).map(byte => linearBytes[byte]));

test('light-theme violet hatching covers 18–25% of paper on the unlit disc', () => {
  const {moon, tones, at} = paintedMoon(449);
  moon.render({phase: 0, tones, dpr: 2, ...themeFields[1]});
  const samples = Array.from({length: 500}, (_, index) => pixelLab(
    at(-.40 + (index % 50) * .006, -.2 + Math.floor(index / 50) * .016),
  )[0]);
  const paper = Math.max(...samples);
  const ink = pixelLab([36, 26, 56])[0];
  const average = samples.reduce((sum, lightness) => sum + lightness, 0) / samples.length;
  const covered = (paper - average) / (paper - ink);
  assert.ok(covered >= .18 && covered <= .25, `screen covers ${covered} of the shadow paper`);
  assert.ok(paper > .75 && Math.min(...samples) < .4, 'the hatch prints distinct fine ink marks over visible paper');
});

test('the Canvas2D wash keeps tonal variation at full and near-full phase', () => {
  const fixture = paintedMoon(320);
  const seed = 'near-full-wash';
  const tilt = 29;
  for (const phase of [Math.PI, .99 * Math.PI]) {
    const pools = washPools(seed, phase, tilt);
    fixture.moon.render({phase, tilt, seed, pools, tones: fixture.tones, ...themeFields[0]});
    const lightness = pools.map(([x, y]) => pixelLab(fixture.at(x, y))[0]);
    lightness.push(pixelLab(fixture.at(-.86, -.36))[0]);
    assert.ok(Math.max(...lightness) - Math.min(...lightness) > .025,
      `${phase === Math.PI ? 'full' : 'near-full'} wash retains palette variation`);
  }
});

test('crater slopes reverse with the sun and the low sun casts a shadow across the floor', () => {
  const crater = [0, 0, 1, .10];
  const reliefAt = (x, lightX, lightZ, diameter = 160) => craterRelief(x, 0, Math.sqrt(1 - x * x), lightX, lightZ, crater, diameter);
  const noonX = Math.sqrt(1 - .30 ** 2);
  assert.ok(reliefAt(-.072, noonX, .30) > 0, 'far inner wall catches light');
  assert.ok(reliefAt(.072, noonX, .30) < 0, 'near inner wall faces away');
  assert.ok(reliefAt(.072, -noonX, .30) > 0);
  assert.ok(reliefAt(-.072, -noonX, .30) < 0);
  const lowX = Math.sqrt(1 - .07 ** 2);
  for (const x of [-.02, 0, .02]) {
    assert.equal(reliefAt(x, noonX, .30), 0, 'higher sun clears the floor');
    assert.ok(reliefAt(x, lowX, .07) < -.25, 'rim casts shadow well beyond the near wall');
  }
  assert.equal(reliefAt(0, lowX, .07, 20), 0, 'tiny projected crater fades out');
});

test('moon draws at most 60 fps, animates tilt, and idles when settled', t => {
  let now = 0;
  let observer;
  let resize;
  let contextRequests = 0;
  let framebuffer;
  let light;
  let nextFrame = 0;
  const frames = new Map();
  const paints = [];
  const phases = [];
  const forced = Object.assign(new EventTarget(), {matches: true});
  const reduced = Object.assign(new EventTarget(), {matches: false});
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'hidden', documentElement: {classList: {add() {}, remove() {}}, dataset: {}},
  });
  const gl = new Proxy({
    createFramebuffer: () => ({}),
    bindFramebuffer: (_, current) => { framebuffer = current; },
    getShaderParameter: () => true,
    getProgramParameter: (_, name) => name === 'ACTIVE_UNIFORMS' ? 1 : true,
    getActiveUniform: () => ({name: 'uLight'}),
    getUniformLocation: (_, name) => name,
    uniform3fv: (location, values) => { if (location === 'uLight') light = [...values]; },
    drawArrays: () => { if (!framebuffer) paints.push({now, light: [...light]}); },
  }, {get: (target, key) => target[key] ?? (/^[A-Z0-9_]+$/.test(key) ? key : () => {})});
  const canvas = Object.assign(new EventTarget(), {getContext: () => { contextRequests++; return gl; }});
  const box = {left: 0, top: 0, width: 24, height: 24};
  const aperture = {clientWidth: 24, querySelector: () => canvas, getBoundingClientRect: () => box};
  const pointer = Object.assign(new EventTarget(), {getBoundingClientRect: () => box});
  const globals = {
    document, devicePixelRatio: 1,
    matchMedia: query => query === '(forced-colors: active)' ? forced
      : query === '(prefers-reduced-motion: reduce)' ? reduced : {matches: query.includes('pointer: fine')},
    getComputedStyle: () => ({getPropertyValue: () => '#0b0912'}),
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: id => frames.delete(id),
    IntersectionObserver: class { constructor(callback) { observer = callback; } observe() {} },
    ResizeObserver: class { constructor(callback) { resize = callback; } observe() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable: true});
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : Reflect.deleteProperty(globalThis, key));
  }
  t.mock.method(performance, 'now', () => now);
  const advance = (rate, ms) => {
    const start = now;
    for (let i = 1; i <= Math.ceil(ms * rate / 1000); i++) {
      now = start + i * 1000 / rate;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(now);
    }
  };
  const assertSustainedCadence = (segment, label) => {
    const duration = segment.at(-1).now - segment[0].now;
    const fps = (segment.length - 1) * 1000 / duration;
    assert.ok(Math.abs(fps - 60) < 3, `${label} averaged ${fps.toFixed(1)} fps`);
  };
  const intersect = visible => observer([{isIntersecting: visible, intersectionRatio: Number(visible)}]);
  const tab = visible => {
    document.visibilityState = visible ? 'visible' : 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const force = active => {
    forced.matches = active;
    forced.dispatchEvent(new Event('change'));
  };

  const moon = mountMoon(aperture, {pointer, onPhase: (phase, tilt) => phases.push({now, phase, tilt, paints: paints.length})});
  moon.show({phase: Math.PI, tilt: 0, seed: 'first', colors: []});
  intersect(true);
  tab(true);
  assert.equal(contextRequests, 0, 'forced colours prevents initialization');
  assert.equal(frames.size, 0);
  intersect(false);
  force(false);
  assert.equal(contextRequests, 0, 'offscreen prevents initialization');
  assert.equal(frames.size, 0);
  tab(false);
  intersect(true);
  assert.equal(contextRequests, 0, 'hidden tab prevents initialization');
  assert.equal(frames.size, 0);
  tab(true);
  advance(120, 40);
  assert.equal(contextRequests, 1);
  assert.equal(paints.length, 1);
  assert.equal(frames.size, 0, 'initial paint reaches rest');
  assert.equal(phases.at(-1).phase, Math.PI);

  const transitions = [
    [120, .6, 18, 0, () => force(true), () => force(false)],
    [144, 2.2, -24, 18, () => intersect(false), () => intersect(true)],
    [144, .9, 31, -24, () => tab(false), () => tab(true)],
  ];
  for (const [rate, target, targetTilt, sourceTilt, hide, reveal] of transitions) {
    const before = paints.length;
    const readoutsBefore = phases.length;
    moon.show({phase: target, tilt: targetTilt, seed: `seed-${target}`, colors: []}, 'lunation');
    advance(rate, 380);
    assert.ok(paints.length > before, 'transition draws while visible');
    assert.equal(phases.length, readoutsBefore, 'phase readout stays still during lunation');
    const changingTilts = paints.slice(before).map(({light}) => projectedTilt(light)).filter(Number.isFinite);
    assert.ok(changingTilts.some(value => Math.abs(value - sourceTilt) > 1), 'tilt moves during lunation');
    assert.ok(changingTilts.some(value => Math.abs(value - targetTilt) > 1), 'tilt has not snapped to its target');
    assert.ok(changingTilts.every(value => value >= Math.min(sourceTilt, targetTilt) - 1
      && value <= Math.max(sourceTilt, targetTilt) + 1), 'intermediate tilt stays between its endpoints');
    hide();
    const hidden = paints.length;
    resize();
    advance(rate, 1800);
    assert.equal(paints.length, hidden, 'transition and resize draw nothing while hidden');
    assert.equal(frames.size, 0, 'hidden canvas schedules no frame');
    reveal();
    advance(rate, 20);
    assert.ok(Math.abs(projectedSine(paints.at(-1).light) - projectedSine(paints[hidden - 1].light)) < .15,
      'resumes from suspended phase');
    advance(rate, 1500);
    assert.ok(paints.at(-1).light.every((value, index) => Math.abs(value - moonLight(target, targetTilt)[index]) < 1e-6),
      'paints final phase and tilt');
    assert.equal(phases.length, readoutsBefore + 1, 'readout updates once after lunation settles');
    assert.equal(phases.at(-1).phase, target);
    assert.equal(phases.at(-1).tilt, targetTilt);
    assert.equal(phases.at(-1).paints, paints.length, 'final readout follows the final transition paint');
    assertSustainedCadence(paints.slice(before, hidden), 'visible transition before suspension');
    assertSustainedCadence(paints.slice(hidden, phases.at(-1).paints), 'resumed transition');
    assert.equal(frames.size, 0, 'finished transition reaches rest');
  }

  const before = paints.length;
  resize();
  resize();
  advance(144, 40);
  assert.equal(paints.length, before + 1);
  assert.equal(frames.size, 0, 'resize reaches rest');

  const resized = paints.length;
  tab(false);
  moon.show({phase: 1.1, tilt: -17, seed: 'instant', colors: []});
  advance(144, 40);
  assert.equal(paints.length, resized, 'instant changes wait for visibility');
  tab(true);
  advance(144, 40);
  assert.ok(paints.at(-1).light.every((value, index) => Math.abs(value - moonLight(1.1, -17)[index]) < 1e-6));
  assert.equal(frames.size, 0);

  const visible = paints.length;
  pointer.dispatchEvent(Object.assign(new Event('pointermove'), {pointerType: 'mouse', clientX: 24, clientY: 12}));
  advance(144, 1000);
  assert.ok(paints.length > visible, 'pointer lean draws');
  assert.equal(frames.size, 0, 'pointer lean settles');

  reduced.matches = true;
  const readoutsBeforeReducedMotion = phases.length;
  moon.show({phase: 1.4, tilt: 26, seed: 'reduced-motion', colors: []}, 'lunation');
  advance(144, 40);
  assert.ok(paints.at(-1).light.every((value, index) => Math.abs(value - moonLight(1.4, 26)[index]) < 1e-6),
    'reduced motion jumps to phase and tilt');
  assert.equal(phases.length, readoutsBeforeReducedMotion + 1);
  assert.equal(phases.at(-1).tilt, 26);
  assert.equal(frames.size, 0, 'reduced-motion change reaches rest');
});

test('Canvas2D fallback settles lunations together and exposes phase SVG when both contexts fail', t => {
  let now = 0;
  let nextFrame = 0;
  const frames = new Map();
  const prior = new Map();
  const install = (name, value) => {
    if (!prior.has(name)) prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {value, configurable: true});
  };
  t.after(() => {
    for (const [name, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const frame = () => {
    now += 20;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(now);
  };
  t.mock.method(performance, 'now', () => now);

  for (const hasCanvas2D of [true, false]) {
    let canvas;
    let fallbackVisible = false;
    let painted = 0;
    const context = {
      createImageData: (width, height) => ({data: new Uint8ClampedArray(width * height * 4)}),
      putImageData() { painted++; },
    };
    const makeCanvas = () => Object.assign(new EventTarget(), {
      width: 0,
      height: 0,
      getContext(type) { return type === '2d' && hasCanvas2D ? context : null; },
      cloneNode() { return makeCanvas(); },
      replaceWith(next) { canvas = next; },
    });
    canvas = makeCanvas();
    const document = Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      documentElement: {dataset: {theme: 'light'}, classList: {add() {}, remove() {}}},
    });
    const aperture = {
      clientWidth: 24,
      querySelector: () => canvas,
      getBoundingClientRect: () => ({left: 0, top: 0, width: 24, height: 24}),
      classList: {
        add(value) { if (value === 'is-phase-fallback') fallbackVisible = true; },
        remove(value) { if (value === 'is-phase-fallback') fallbackVisible = false; },
      },
    };
    install('document', document);
    install('devicePixelRatio', 1);
    install('matchMedia', () => ({matches: false, addEventListener() {}}));
    install('getComputedStyle', () => ({getPropertyValue: () => '#efeaf5'}));
    install('requestAnimationFrame', callback => { frames.set(++nextFrame, callback); return nextFrame; });
    install('cancelAnimationFrame', id => frames.delete(id));
    install('IntersectionObserver', class {
      constructor(callback) { this.callback = callback; }
      observe() { this.callback([{isIntersecting: true, intersectionRatio: 1}]); }
    });
    install('ResizeObserver', class { observe() {} });
    const callbacks = [];
    const moon = mountMoon(aperture, {onPhase: (phase, tilt) => callbacks.push({phase, tilt})});
    moon.show({phase: Math.PI, tilt: 8, seed: 'fallback-first', colors: []}, 'instant');
    if (!hasCanvas2D) {
      frame();
      assert.deepEqual(callbacks.at(-1), {phase: Math.PI, tilt: 8}, 'SVG reports initial phase and tilt once visible');
    }
    const phaseBefore = callbacks.length;
    moon.show({phase: 1.2, tilt: -13, seed: 'fallback-second', colors: []}, 'lunation');
    frame();

    if (hasCanvas2D) {
      assert.deepEqual(callbacks.at(-1), {phase: 1.2, tilt: -13}, 'fallback reports phase and tilt with its single frame');
      assert.ok(painted > 0, 'Canvas2D fallback paints the target phase');
      assert.equal(fallbackVisible, false, 'Canvas2D fallback keeps the rendered canvas visible');
      const previousPaints = painted;
      moon.show({phase: .8, tilt: 21, seed: 'fallback-third', colors: []}, 'lunation');
      assert.deepEqual(callbacks.at(-1), {phase: 1.2, tilt: -13}, 'readout keeps previous phase and tilt until the canvas paints');
      frame();
      assert.deepEqual(callbacks.at(-1), {phase: .8, tilt: 21});
      assert.equal(painted, previousPaints + 1, 'later rolls settle with a single Canvas2D frame');
    } else {
      assert.equal(callbacks.length, phaseBefore + 1, 'phase SVG updates once when neither canvas context works');
      assert.deepEqual(callbacks.at(-1), {phase: 1.2, tilt: -13}, 'phase SVG lands on target without per-frame rewrites');
      assert.equal(fallbackVisible, true, 'CSS phase SVG is exposed when neither canvas context works');
    }
  }
});

test('a lunation runs forward through the next new moon to the new phase', () => {
  for (const [from, target] of [[.4 * Math.PI, 1.2 * Math.PI], [1.6 * Math.PI, .5 * Math.PI], [TAU + Math.PI, Math.PI], [3 * TAU + .9 * Math.PI, .32 * Math.PI]]) {
    const {dark, to} = lunation(from, target);
    assert.ok(dark > from, 'the dark moment lies ahead');
    assert.ok(Math.abs(dark / TAU - Math.round(dark / TAU)) < 1e-9, 'the swap happens at new moon');
    assert.ok(to > dark && to - dark < TAU);
    assert.ok(Math.abs(((to - target) % TAU + TAU) % TAU) < 1e-9 || Math.abs(((to - target) % TAU + TAU) % TAU - TAU) < 1e-9);
  }
  // Just after a new moon the disc is still dark: the ink swaps at once and the moon waxes on.
  const young = lunation(TAU + .1, .8 * Math.PI);
  assert.equal(young.dark, TAU);
  assert.ok(Math.abs(young.to - (TAU + .8 * Math.PI)) < 1e-9);

  const lit = lunation(TAU + .78, .8 * Math.PI);
  assert.equal(lit.dark, TAU * 2, 'a visibly lit crescent waits for the next dark crossing');
  const nearlyDark = lunation(TAU + .1, .8 * Math.PI);
  assert.equal(nearlyDark.dark, TAU, 'a moon within 1% illumination swaps at the current dark crossing');
});

test('JS easing matches the CSS cubic-bezier tokens', () => {
  const mech = bezier(.62, 0, .22, 1);
  const out = bezier(.2, .7, .1, 1);
  for (const ease of [mech, out]) {
    assert.equal(ease(0), 0);
    assert.equal(ease(1), 1);
    assert.equal(ease(-1), 0);
    assert.equal(ease(2), 1);
    let previous = 0;
    for (let step = 1; step <= 50; step++) {
      const value = ease(step / 50);
      assert.ok(value >= previous - 1e-9, 'monotonic');
      previous = value;
    }
  }
  // The instrument starts slowly; responses start fast.
  assert.ok(mech(.2) < .1);
  assert.ok(out(.2) > .5);
});
