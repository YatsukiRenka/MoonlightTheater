import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {
  G, LATITUDE, RETE_TICK_DEGREES, RETE_TICK_DURATION,
  almucantar, catalogue, forwardTurn, instrumentReadingText, nearestTurn, phaseLitPath, phaseOf, restOf,
  mountSiderealMotion, reteOf, seedUnit, starAngle, starRadius, tiltOf
} from './instrument.mjs';
import {t} from './i18n.mjs';

const close = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
const congruent = (first, second) => close(((first - second) % 360 + 360) % 360 % 360, 0, 1e-9);

test('the plate is a stereographic projection whose zenith is the eyepiece', () => {
  // Altitude 90° shrinks to a point at the zenith, where the moon sits.
  const zenith = almucantar(90);
  close(zenith.r, 0);
  close(zenith.cy, -G.zenith);
  // Circles of equal altitude nest toward the zenith; the horizon is the widest.
  const radii = [0, 10, 30, 50, 70, 89].map(altitude => almucantar(altitude).r);
  for (let index = 1; index < radii.length; index++) assert.ok(radii[index] < radii[index - 1]);
  // A low latitude, so the horizon reaches across most of the plate.
  assert.ok(LATITUDE > 0 && LATITUDE < 45, `latitude ${LATITUDE}`);
  assert.ok(almucantar(0).r > G.limbIn / 2);
});

test('the catalogue is a fixed field of about 150 stars inside the rete', () => {
  const stars = catalogue();
  assert.equal(stars.length, 150);
  assert.deepEqual(catalogue(), stars);
  for (const {x, y, size} of stars) {
    const r = Math.hypot(x, y);
    assert.ok(r >= 120 - 1e-9 && r <= 432 + 1e-9, `radius ${r}`);
    assert.ok(size > 0 && size < 3);
  }
});

test('the seventeen attribute stars are evenly spaced and alternate between two radii', () => {
  const angles = Array.from({length: 17}, (_, index) => starAngle(index, 17));
  assert.equal(new Set(angles).size, 17);
  for (let index = 1; index < angles.length; index++) close(angles[index] - angles[index - 1], 360 / 17);
  assert.ok(angles.every(angle => angle >= 0 && angle < 360));
  assert.notEqual(starRadius(0), starRadius(1));
  assert.equal(starRadius(0), starRadius(2));
  assert.ok(starRadius(0) < G.limbIn && starRadius(1) < G.limbIn);
});

test('a seed fixes its own sky: phase, rete and rule at rest', () => {
  for (const seed of ['3F2A9C21', 'TESTSEED', '', '月🌙', 'x'.repeat(128)]) {
    assert.equal(seedUnit(seed, 1), seedUnit(seed, 1));
    for (const salt of [1, 2, 3]) {
      const unit = seedUnit(seed, salt);
      assert.ok(unit >= 0 && unit < 1);
    }
    assert.equal(phaseOf(seed), phaseOf(seed));
  }
  const seeds = Array.from({length: 200}, (_, index) => `seed-${index}`);
  // The moon at rest is never new nor hidden: between a young and an old crescent.
  for (const seed of seeds) {
    assert.ok(phaseOf(seed) >= Math.PI * .32 && phaseOf(seed) <= Math.PI * 1.68);
    assert.ok(reteOf(seed) >= 0 && reteOf(seed) < 360);
    assert.ok(restOf(seed) >= 140 && restOf(seed) <= 220);
  }
  assert.ok(new Set(seeds.map(phaseOf)).size > 150);
  assert.ok(new Set(seeds.map(reteOf)).size > 150);
});

test('seeded terminator tilt stays in range and spreads across both signs', () => {
  const seeds = Array.from({length: 1000}, (_, index) => `seed-${index}`);
  const tilts = seeds.map(tiltOf);
  assert.deepEqual(seeds.map(tiltOf), tilts);
  assert.ok(tilts.every(tilt => tilt >= -40 && tilt <= 40));
  assert.ok(tilts.filter(tilt => tilt < 0).length > 400);
  assert.ok(tilts.filter(tilt => tilt > 0).length > 400);
  assert.ok(tilts.filter(tilt => Math.abs(tilt) < 5).length < 180, 'tilt is not clustered near zero');
  assert.ok(tilts.filter(tilt => tilt < -30).length > 70);
  assert.ok(tilts.filter(tilt => tilt > 30).length > 70);
});

test('the forced-colours moon path distinguishes dark, quarter and full phases', () => {
  const newMoon = phaseLitPath(0);
  const firstQuarter = phaseLitPath(Math.PI / 2);
  const fullMoon = phaseLitPath(Math.PI);
  const lastQuarter = phaseLitPath(Math.PI * 1.5);
  assert.equal(phaseLitPath(Math.PI * 2), newMoon);
  assert.notEqual(fullMoon, newMoon);
  assert.notEqual(firstQuarter, lastQuarter);
  assert.match(firstQuarter, /A48 48 0 0 1 50 98A0 48 0 0 0 50 2Z$/);
  assert.match(lastQuarter, /A48 48 0 0 0 50 98A0 48 0 0 0 50 2Z$/);
});

test('settled instrument text exposes phase, illumination and sighting without a live region', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const settled = html.match(/<p\b[^>]*\bid="settledReading"[^>]*>/)?.[0];
  assert.ok(settled);
  assert.doesNotMatch(settled, /aria-hidden|aria-live|role=/);
  assert.match(html, /id="reading" aria-hidden="true"/);

  const translate = (key, params) => t(key, params, 'en');
  const sighting = translate('{label} · {deg}°', {label: translate('发型'), deg: '42.5'});
  assert.equal(instrumentReadingText(Math.PI, translate), 'Full moon · 100% lit · tilt 0°');
  assert.equal(instrumentReadingText(Math.PI, translate, sighting, 7), 'Full moon · 100% lit · tilt 7° · Hairstyle · 42.5 deg');
});

test('moon readout localizes signed tilt in Chinese, English and Japanese', () => {
  const textIn = language => (key, params) => t(key, params, language);
  const expected = {
    zh: ['满月 · 照明 100% · 倾角 7°', '满月 · 照明 100% · 倾角 −7°', '满月 · 照明 100% · 倾角 0°'],
    en: ['Full moon · 100% lit · tilt 7°', 'Full moon · 100% lit · tilt −7°', 'Full moon · 100% lit · tilt 0°'],
    ja: ['満月 · 輝面比 100% · 傾斜 7°', '満月 · 輝面比 100% · 傾斜 −7°', '満月 · 輝面比 100% · 傾斜 0°'],
  };
  for (const [language, readings] of Object.entries(expected)) {
    assert.deepEqual([7.4, -7.4, 0].map(tilt => instrumentReadingText(Math.PI, textIn(language), undefined, tilt)), readings);
  }
});

test('the rete holds between mechanical ticks and pauses outside active conditions', t => {
  let now = 0;
  let intersect;
  const animations = [];
  const scheduled = [];
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: {},
  });
  const reduced = Object.assign(new EventTarget(), {matches: false});
  class Observer {
    constructor(callback) { intersect = callback; }
    observe() {}
    disconnect() {}
  }
  const keyframeEffect = Object.getOwnPropertyDescriptor(globalThis, 'KeyframeEffect');
  const computedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  Object.defineProperty(globalThis, 'KeyframeEffect', {
    value: class { }, configurable: true,
  });
  Object.defineProperty(globalThis.KeyframeEffect.prototype, 'iterationComposite', {
    value: 'replace', configurable: true,
  });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    value: () => ({getPropertyValue: () => 'cubic-bezier(.62, 0, .22, 1)'}), configurable: true,
  });
  t.after(() => {
    if (keyframeEffect) Object.defineProperty(globalThis, 'KeyframeEffect', keyframeEffect);
    else Reflect.deleteProperty(globalThis, 'KeyframeEffect');
    if (computedStyle) Object.defineProperty(globalThis, 'getComputedStyle', computedStyle);
    else Reflect.deleteProperty(globalThis, 'getComputedStyle');
  });

  const drift = {
    style: {},
    animate(keyframes, options) {
      let elapsed = 0;
      let started = now;
      let playing = true;
      const animation = {
        effect: {iterationComposite: options.iterationComposite},
        keyframes,
        options,
        play() {
          if (playing) return;
          started = now;
          playing = true;
        },
        pause() {
          if (!playing) return;
          elapsed += now - started;
          playing = false;
        },
        cancel() { playing = false; },
        get playState() { return playing ? 'running' : 'paused'; },
        get currentTime() { return playing ? elapsed + now - started : elapsed; },
      };
      animations.push(animation);
      return animation;
    },
  };
  const motion = mountSiderealMotion(drift, {
    documentRef: document,
    reduced,
    IntersectionObserverRef: Observer,
    now: () => now,
    setTimer(callback) { scheduled.push(callback); return scheduled.length; },
    clearTimer() {},
  });
  t.after(() => motion.destroy());

  assert.equal(animations.length, 0, 'offscreen instrument starts no animation');
  intersect([{isIntersecting: true, intersectionRatio: 1}]);
  assert.equal(animations.length, 1, 'visible instrument starts one compositor animation');
  assert.equal(animations[0].effect.iterationComposite, 'accumulate');
  assert.equal(scheduled.length, 0, 'compositor path schedules no recurring timers');
  const [moving, held, final] = animations[0].keyframes;
  assert.equal(moving.offset, 0);
  assert.ok(held.offset > 0 && held.offset < 1);
  assert.equal(held.rotate, final.rotate, 'end of each movement holds until next tick');

  now = animations[0].options.duration * .8;
  close(motion.angle(), RETE_TICK_DEGREES);
  assert.equal(animations.length, 1, 'drift stays idle between ticks');

  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  const hiddenAngle = motion.angle();
  now += animations[0].options.duration * 2;
  close(motion.angle(), hiddenAngle);
  assert.equal(animations[0].playState, 'paused', 'hidden tab pauses compositor animation');

  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(animations[0].playState, 'running');
  intersect([{isIntersecting: false, intersectionRatio: 0}]);
  assert.equal(animations[0].playState, 'paused', 'offscreen instrument pauses compositor animation');
  intersect([{isIntersecting: true, intersectionRatio: 1}]);
  reduced.matches = true;
  reduced.dispatchEvent(new Event('change'));
  assert.equal(animations[0].playState, 'paused', 'reduced motion pauses compositor animation');
  reduced.matches = false;
  reduced.dispatchEvent(new Event('change'));
  assert.equal(animations[0].playState, 'running');
});

test('the rete keeps a timed tick fallback when accumulated iterations are unavailable', t => {
  let intersect;
  const scheduled = [];
  const document = Object.assign(new EventTarget(), {hidden: false, documentElement: {}});
  const reduced = Object.assign(new EventTarget(), {matches: false});
  class Observer {
    constructor(callback) { intersect = callback; }
    observe() {}
    disconnect() {}
  }
  const keyframeEffect = Object.getOwnPropertyDescriptor(globalThis, 'KeyframeEffect');
  const computedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  Object.defineProperty(globalThis, 'KeyframeEffect', {value: undefined, configurable: true});
  Object.defineProperty(globalThis, 'getComputedStyle', {
    value: () => ({getPropertyValue: () => ''}), configurable: true,
  });
  t.after(() => {
    if (keyframeEffect) Object.defineProperty(globalThis, 'KeyframeEffect', keyframeEffect);
    else Reflect.deleteProperty(globalThis, 'KeyframeEffect');
    if (computedStyle) Object.defineProperty(globalThis, 'getComputedStyle', computedStyle);
    else Reflect.deleteProperty(globalThis, 'getComputedStyle');
  });
  const drift = {style: {}, animate: () => { throw new Error('timer waits for its tick'); }};
  const motion = mountSiderealMotion(drift, {
    documentRef: document,
    reduced,
    IntersectionObserverRef: Observer,
    now: () => 0,
    setTimer(callback, delay) { scheduled.push({callback, delay}); return scheduled.length; },
    clearTimer() {},
  });
  t.after(() => motion.destroy());

  intersect([{isIntersecting: true, intersectionRatio: 1}]);
  assert.equal(scheduled.length, 1, 'timer fallback waits for its next visible tick');
  assert.ok(scheduled[0].delay > 0);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(motion.angle(), 0, 'hidden state remains still');
});

test('a new cast turns the rete forward by more than 100°, landing on the target', () => {
  const cases = [[0, 50], [10, 200], [355, 5], [720, 720], [123.4, 223.4], [0, 99.9]];
  for (const [current, target] of cases) {
    const next = forwardTurn(current, target);
    assert.ok(next - current >= 100, `${current} → ${next}`);
    assert.ok(next - current < 460);
    congruent(next, target);
  }
  // The same cast replayed still turns a full revolution.
  assert.equal(forwardTurn(30, 30), 390);
});

test('the rule takes the short way to a star', () => {
  for (const [current, target] of [[0, 350], [350, 10], [180, 0], [-720, 45], [1000, 3]]) {
    const next = nearestTurn(current, target);
    assert.ok(Math.abs(next - current) <= 180, `${current} → ${next}`);
    congruent(next, target);
  }
  assert.equal(nearestTurn(0, 350), -10);
  assert.equal(nearestTurn(350, 10), 370);
});
