import assert from 'node:assert/strict';
import test from 'node:test';
import {mountMoon} from './moon-gl.mjs';
import {
  CRATERS, DISC, MARIA, RAYS, bandReflectance, bezier, celBandIndex, craterRelief, createCanvasMoon,
  illumination, lunation, mareBoundaryDistance, phaseIndex, phaseNames, printFor, tritone,
  softenMareChroma, washBandDistances, washPaperTone, washValue,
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

test('Mare Crisium has an irregular shoreline around its fixed centre', () => {
  const index = 7;
  const centre = MARIA[index].slice(0, 3);
  const [cx, cy, cz, reach] = MARIA[index];
  const horizontal = Math.hypot(cx, cz);
  const east = [cz / horizontal, 0, -cx / horizontal];
  const north = [-cx * cy / horizontal, horizontal, -cz * cy / horizontal];
  // Find each edge along a great-circle ray so limb projection cannot fake an irregular outline.
  const radii = Array.from({length: 16}, (_, sample) => {
    const angle = sample * TAU / 16;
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
  });
  const mean = radii.reduce((sum, radius) => sum + radius, 0) / radii.length;
  const variance = radii.reduce((sum, radius) => sum + (radius - mean) ** 2, 0) / radii.length;
  assert.ok(Math.sqrt(variance) / mean > .06, 'shoreline radius varies by direction');
  assert.ok(Math.abs(mean / reach - 1) < .1, 'average radius stays close to its nominal reach');
});

test('the palette becomes a tritone sorted by luminance', () => {
  const tones = tritone(['#fff3e0', '#f2a9c6', '#9b3557']);
  assert.deepEqual(tones.dark, [0x9b, 0x35, 0x57]);
  assert.deepEqual(tones.mid, [0xf2, 0xa9, 0xc6]);
  assert.deepEqual(tones.light, [0xff, 0xf3, 0xe0]);
  // Order of the swatches does not matter.
  assert.deepEqual(tritone(['#9b3557', '#fff3e0', '#f2a9c6']), tones);
});

test('palettes without swatches print in silver ink', () => {
  const silver = tritone([]);
  for (const colors of [undefined, null, ['#fff'], ['red', 'blue', 'green'], ['#123456', '#abcdef']]) {
    assert.deepEqual(tritone(colors), silver);
  }
  const lum = ([r, g, b]) => .2126 * r + .7152 * g + .0722 * b;
  assert.ok(lum(silver.dark) < lum(silver.mid) && lum(silver.mid) < lum(silver.light));
});

test('saturated maria ink keeps its luminance and caps chroma at half the mid ink', () => {
  const tones = tritone(['#fff3e0', '#f2a9c6', '#9b3557']);
  const maria = softenMareChroma(tones.mid, tones.mid);
  const luminance = color => .2126 * color[0] + .7152 * color[1] + .0722 * color[2];
  const chroma = color => Math.hypot(...color.map(value => value - luminance(color)));

  assert.ok(chroma(tones.mid) > 0, 'fixture palette has saturated mid ink');
  assert.ok(chroma(maria) <= .55 * chroma(tones.mid), 'maria chroma stays below 55% of mid ink');
  assert.ok(Math.abs(luminance(maria) - luminance(tones.mid)) < 1e-9, 'maria keeps its previous shade');
});

test('the drawing style picks the print process', () => {
  assert.equal(printFor('clean_cel'), 'cel');
  assert.equal(printFor('soft_pastel'), 'wash');
  assert.equal(printFor('graphic_cel'), 'halftone');
  assert.equal(printFor('a-manual-style'), 'cel');
  assert.equal(printFor(undefined), 'cel');
});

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

function reflectanceAt(x, y, phase) {
  const emission = Math.sqrt(1 - x * x - y * y);
  return bandReflectance(x * Math.sin(phase) - emission * Math.cos(phase), emission);
}

function neutralWashBand(x, phase) {
  const emission = Math.sqrt(1 - x * x);
  const lightX = Math.sin(phase);
  const lightZ = -Math.cos(phase);
  const incidence = x * lightX + emission * lightZ;
  if (incidence <= 0) return 0;
  const pigment = washValue(washBandDistances(incidence, emission, lightX, lightZ), .5);
  return 1 + Number(pigment >= .375) + Number(pigment >= .625) + Number(pigment >= .875);
}

test('the full moon is one light band in cel and wash, including near the limb', () => {
  for (const radius of [0, .4, .8, .98, .99999]) {
    for (let part = 0; part < 8; part++) {
      const angle = part * TAU / 8;
      const reflectance = reflectanceAt(radius * Math.cos(angle), radius * Math.sin(angle), Math.PI);
      assert.ok(Math.abs(reflectance - .5) < 1e-12);
      assert.equal(celBandIndex(reflectance), 3);
      const emission = Math.sqrt(1 - radius * radius);
      assert.equal(washValue(washBandDistances(emission, emission, 0, 1), .5), 1);
    }
  }
});

test('band indices never decrease from equatorial terminator to sunward limb', () => {
  const celAt = (x, phase) => celBandIndex(reflectanceAt(x, 0, phase));
  for (let step = 0; step <= 44; step++) {
    const phase = .6 + step * .05;
    const terminator = Math.cos(phase);
    const sunward = Array.from({length: 500}, (_, i) => terminator + (1 - terminator) * (i + 1) / 500);
    for (const [indexOf, lightBand] of [[celAt, 3], [neutralWashBand, 4]]) {
      const bands = sunward.map(x => indexOf(x, phase));
      const label = `${indexOf.name} at ${phase} radians`;
      assert.equal(indexOf((terminator - 1) / 2, phase), 0, `${label}: night side`);
      assert.ok(bands.every((band, i) => band > 0 && (i === 0 || band >= bands[i - 1])), `${label}: ordered daylight bands`);
      assert.equal(bands.at(-1), lightBand, `${label}: sunward limb`);
      assert.deepEqual(sunward.map(x => indexOf(-x, TAU - phase)), bands, `${label}: mirrored waning bands`);
    }
  }
});

test('at quarter moon the darker bands occupy 10–30% of the lit equator', () => {
  const phase = Math.PI / 2;
  const lit = Array.from({length: 1000}, (_, index) => (index + .5) / 1000);
  const cel = lit.filter(x => celBandIndex(reflectanceAt(x, 0, phase)) < 3).length / lit.length;
  const wash = lit.filter(x => neutralWashBand(x, phase) < 4).length / lit.length;
  assert.ok(cel >= .10 && cel <= .30, `cel darker band share: ${cel}`);
  assert.ok(wash >= .10 && wash <= .30, `wash darker band share: ${wash}`);
});

function paintedMoon() {
  let image;
  const canvas = {width: 160, height: 160, getContext: () => ({
    createImageData: (width, height) => ({data: new Uint8ClampedArray(width * height * 4)}),
    putImageData: frame => { image = frame; },
  })};
  const moon = createCanvasMoon(canvas);
  const tones = tritone(['#fff3e0', '#f2a9c6', '#9b3557']);
  moon.build(160);
  const at = (x, y) => {
    const column = Math.floor(canvas.width * (1 + x * DISC) / 2);
    const row = Math.floor(canvas.height * (1 - y * DISC) / 2);
    const offset = (row * canvas.width + column) * 4;
    return [...image.data.slice(offset, offset + 4)];
  };
  return {moon, tones, at, canvas};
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
  moon.render({phase: Math.PI, tones: tritone(), print: 'cel'});
  assert.equal(createdImage.width, 448, 'the print scales to the device-pixel canvas');
  assert.equal(createdImage.height, 448);
  assert.equal(imageAllocations, 1, 'render cache allocates one output frame per size');
  canvas.width = canvas.height = 512;
  moon.render({phase: Math.PI, tones: tritone(), print: 'cel'});
  assert.equal(createdImage.width, 512);
  assert.equal(imageAllocations, 2, 'only resized output frame reallocates');
  assert.equal(moon.size, terrainSize, 'output resize reuses the cached terrain map');
});

test('light-theme earthshine stays close to paper on the unlit side', () => {
  const {moon, tones, at} = paintedMoon();
  const paper = [239, 234, 245];
  moon.render({phase: 0, tones, print: 'cel', night: paper, paperNight: true});
  const [red, green, blue, alpha] = at(0, 0);
  assert.equal(alpha, 255);
  assert.ok(red >= paper[0] * .94 && green >= paper[1] * .94 && blue >= paper[2] * .94,
    `night side remains within 6% of paper: ${red}, ${green}, ${blue}`);
  assert.ok(red > 220 && green > 220 && blue > 220, 'the unlit hemisphere keeps paper tone');
});

test('full-moon prints keep the highland limb light and soften maria contrast', () => {
  const {moon, tones, at} = paintedMoon();
  const [mareX, mareY] = MARIA[4];
  const luminance = color => .2126 * color[0] + .7152 * color[1] + .0722 * color[2];
  for (const print of ['cel', 'wash', 'halftone']) {
    moon.render({phase: Math.PI, tones, print, halftone: false});
    const mareLuminance = luminance(at(mareX, mareY));
    const highlandLuminance = luminance(at(.65, -.5));
    const ink = (highlandLuminance - mareLuminance) / (highlandLuminance - luminance(tones.mid));
    const range = print === 'halftone' ? [.50, .57] : [.35, .45];
    assert.ok(ink >= range[0] && ink <= range[1], `${print}: mare uses ${ink} of the light-to-mid ink gap`);
    assert.ok(Math.abs(highlandLuminance - luminance(tones.light)) <= 3, `${print}: highlands use light ink`);
    const [, green, , alpha] = at(.97, -.25);
    assert.ok(alpha > 0 && alpha < 255 && green >= tones.light[1] - 3, `${print}: antialiased limb stays lit`);
  }
});

test('all Canvas2D prints mute maria chroma for both theme fields', () => {
  const {moon, tones, at} = paintedMoon();
  const [mareX, mareY] = MARIA[4];
  const luminance = color => .2126 * color[0] + .7152 * color[1] + .0722 * color[2];
  const chroma = color => Math.hypot(...color.map(value => value - luminance(color)));
  const themeFields = [
    {night: [11, 9, 18], paperNight: false},
    {night: [239, 234, 245], paperNight: true},
  ];

  for (const theme of themeFields) {
    for (const [print, halftone] of [['cel', true], ['wash', true], ['halftone', false], ['halftone', true]]) {
      moon.render({phase: Math.PI, tones, print, halftone, ...theme});
      const maria = at(mareX, mareY).slice(0, 3);
      assert.ok(chroma(maria) <= .55 * chroma(tones.mid),
        `${print} ${halftone ? 'screened' : 'small'} maria chroma stays below 55% in both theme fields`);
    }
  }
});

test('small graphic prints soften maria edges and keep the dark ink on the night side', () => {
  const {moon, tones, at} = paintedMoon();
  const [mareX, mareY] = MARIA[4];
  const luminance = color => .2126 * color[0] + .7152 * color[1] + .0722 * color[2];
  moon.render({phase: Math.acos(-.34), tones, print: 'halftone', halftone: false});
  const mareLuminance = luminance(at(mareX, mareY));
  assert.ok(mareLuminance > luminance(tones.mid) && mareLuminance < luminance(tones.light));
  assert.deepEqual(at(.65, -.5).slice(0, 3), tones.light);
  const [fecunditatisX, fecunditatisY] = MARIA[8];
  const edgeLuminances = Array.from({length: 28}, (_, index) =>
    luminance(at(fecunditatisX, fecunditatisY - index * .01)),
  );
  const transition = new Set(edgeLuminances.filter(value => value > mareLuminance && value < luminance(tones.light)));
  assert.ok(transition.size >= 3);
  assert.ok(at(-.63, -.5)[0] < tones.dark[0] / 2);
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

test('watercolour bands bleed, pool inside the edges and show quiet paper texture', () => {
  const plateaus = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [1, 1, 1]];
  assert.deepEqual(plateaus.map(distances => washValue(distances, .5)), [.25, .5, .75, 1]);
  const blend = distance => washValue([1, distance, -1], .5);
  assert.equal(blend(-.02), .5);
  assert.equal(blend(.03), .75);
  assert.ok(blend(-.01) > .5 && blend(.01) < .75, 'edge blends across a few percent of the radius');
  const pooling = 2 * blend(0) - blend(-.007) - blend(.007);
  assert.ok(pooling > 0 && pooling < .05, 'pooling subtly darkens the inside of the edge');
  assert.ok(washValue([1, 0, -1], .7) > washValue([1, 0, -1], .3), 'surface irregularity shifts the edge');
  const variation = washPaperTone(1, .5) - washPaperTone(0, .5);
  const granulation = washPaperTone(.5, 1) - washPaperTone(.5, 0);
  assert.ok(variation >= .025 && variation <= .035, 'broad wash varies by about 3%');
  assert.ok(granulation > 0 && granulation < variation, 'paper grain stays quieter than the wash');
});

test('moon draws at most 60 fps and only while visible or in need of a frame', t => {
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
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'hidden', documentElement: {classList: {add() {}, remove() {}}, dataset: {}},
  });
  const gl = new Proxy({
    createFramebuffer: () => ({}),
    bindFramebuffer: (_, current) => { framebuffer = current; },
    getShaderParameter: () => true,
    getProgramParameter: (_, name) => name === 'ACTIVE_UNIFORMS' ? 0 : true,
    uniform3f: (_, x, y, z) => { light = [x, y, z]; },
    drawArrays: () => { if (!framebuffer) paints.push({now, light}); },
  }, {get: (target, key) => target[key] ?? (/^[A-Z0-9_]+$/.test(key) ? key : () => {})});
  const canvas = Object.assign(new EventTarget(), {getContext: () => { contextRequests++; return gl; }});
  const box = {left: 0, top: 0, width: 24, height: 24};
  const aperture = {clientWidth: 24, querySelector: () => canvas, getBoundingClientRect: () => box};
  const pointer = Object.assign(new EventTarget(), {getBoundingClientRect: () => box});
  const globals = {
    document, devicePixelRatio: 1,
    matchMedia: query => query === '(forced-colors: active)' ? forced : {matches: query.includes('pointer: fine')},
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
  const intersect = visible => observer([{isIntersecting: visible, intersectionRatio: Number(visible)}]);
  const tab = visible => {
    document.visibilityState = visible ? 'visible' : 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const force = active => {
    forced.matches = active;
    forced.dispatchEvent(new Event('change'));
  };

  const moon = mountMoon(aperture, {pointer, onPhase: phase => phases.push({now, phase, paints: paints.length})});
  moon.show({phase: Math.PI});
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

  for (const [rate, target, hide, reveal] of [[120, .6, () => force(true), () => force(false)],
    [144, 2.2, () => intersect(false), () => intersect(true)], [144, .9, () => tab(false), () => tab(true)]]) {
    const before = paints.length;
    const readoutsBefore = phases.length;
    moon.show({phase: target}, 'lunation');
    advance(rate, 380);
    assert.ok(paints.length > before, 'transition draws while visible');
    assert.equal(phases.length, readoutsBefore, 'phase readout stays still during lunation');
    hide();
    const hidden = paints.length;
    resize();
    advance(rate, 1800);
    assert.equal(paints.length, hidden, 'transition and resize draw nothing while hidden');
    assert.equal(frames.size, 0, 'hidden canvas schedules no frame');
    reveal();
    advance(rate, 20);
    assert.ok(Math.abs(paints.at(-1).light[0] - paints[hidden - 1].light[0]) < .15, 'resumes from suspended phase');
    advance(rate, 1500);
    assert.ok(Math.abs(paints.at(-1).light[0] - Math.sin(target)) < 1e-6, 'paints the final phase');
    assert.equal(phases.length, readoutsBefore + 1, 'readout updates once after lunation settles');
    assert.equal(phases.at(-1).phase, target);
    assert.equal(phases.at(-1).paints, paints.length, 'final readout follows the final transition paint');
    assert.ok(paints.slice(before).every((paint, i) => paint.now - paints[before + i - 1].now >= 1000 / 60 - 1e-8));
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
  moon.show({phase: 1.1});
  advance(144, 40);
  assert.equal(paints.length, resized, 'instant changes wait for visibility');
  tab(true);
  advance(144, 40);
  assert.ok(Math.abs(paints.at(-1).light[0] - Math.sin(1.1)) < 1e-6);
  assert.equal(frames.size, 0);

  const visible = paints.length;
  pointer.dispatchEvent(Object.assign(new Event('pointermove'), {pointerType: 'mouse', clientX: 24, clientY: 12}));
  advance(144, 1000);
  assert.ok(paints.length > visible, 'pointer lean draws');
  assert.equal(frames.size, 0, 'pointer lean settles');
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
    const moon = mountMoon(aperture, {onPhase: phase => callbacks.push(phase)});
    moon.show({phase: Math.PI, colors: [], style: 'clean_cel'}, 'instant');
    if (!hasCanvas2D) {
      frame();
      assert.equal(callbacks.at(-1), Math.PI, 'SVG reports the initial phase once visible');
    }
    const phaseBefore = callbacks.length;
    moon.show({phase: 1.2, colors: [], style: 'clean_cel'}, 'lunation');
    frame();

    if (hasCanvas2D) {
      assert.equal(callbacks.at(-1), 1.2, 'fallback reports target phase so the readout settles with its single frame');
      assert.ok(painted > 0, 'Canvas2D fallback paints the target phase');
      assert.equal(fallbackVisible, false, 'Canvas2D fallback keeps the rendered canvas visible');
      const previousPaints = painted;
      moon.show({phase: .8, colors: [], style: 'clean_cel'}, 'lunation');
      assert.equal(callbacks.at(-1), 1.2, 'readout keeps the previous phase until the canvas paints');
      frame();
      assert.equal(callbacks.at(-1), .8);
      assert.equal(painted, previousPaints + 1, 'later rolls settle with a single Canvas2D frame');
    } else {
      assert.equal(callbacks.length, phaseBefore + 1, 'phase SVG updates once when neither canvas context works');
      assert.equal(callbacks.at(-1), 1.2, 'phase SVG lands on target without a per-frame path rewrite');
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
