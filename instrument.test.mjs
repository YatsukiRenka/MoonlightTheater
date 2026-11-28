import assert from 'node:assert/strict';
import test from 'node:test';
import {
  catalogue, forwardTurn, instrumentReadingText, nearestTurn, phaseLitPath, phaseOf, plateGeometry, restOf,
  reteOf, seedUnit, settingOrbitGeometry, starAngle, starRadius, tiltOf
} from './instrument.mjs';
import {t} from './i18n.mjs';

const close = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
const congruent = (first, second) => close(((first - second) % 360 + 360) % 360 % 360, 0, 1e-9);

test('the plate starts at the three-zone reference composition and scales from its moon anchor', () => {
  const reference = plateGeometry(1440, 900);
  assert.deepEqual(reference.ringA, {x: 755, y: 737, radius: 707});
  assert.deepEqual(reference.ringB, {x: 484, y: 848, radius: 402});
  assert.deepEqual(reference.arcC, {x: 749, y: -636, radius: 1310});
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const geometry = plateGeometry(width, height);
    const unit = Math.min(width / 1440, height / 900);
    close(geometry.ringA.radius, 707 * unit);
    close(geometry.ringB.radius, 402 * unit);
    close(geometry.arcC.radius, 1310 * unit);
    close(geometry.ringA.x - geometry.moon.x, 467 * unit);
    close(geometry.ringA.y - geometry.moon.y, 377 * unit);
  }
});

test('the sparse background catalogue is deterministic and fills the viewport', () => {
  const width = 1280;
  const height = 720;
  const stars = catalogue(72, width, height);
  assert.equal(stars.length, 72);
  assert.deepEqual(catalogue(72, width, height), stars);
  for (const {x, y, size, delay} of stars) {
    assert.ok(x >= 0 && x < width, `x ${x}`);
    assert.ok(y >= 0 && y < height, `y ${y}`);
    assert.ok(size >= .45 && size < 1.8);
    assert.ok(delay >= 0 && delay < 8);
  }
});

test('the seventeen setting stars fill one moon-concentric orbit clockwise from the top', () => {
  const angles = Array.from({length: 17}, (_, index) => starAngle(index, 17));
  assert.equal(new Set(angles).size, 17);
  for (let index = 1; index < angles.length; index++) close(angles[index] - angles[index - 1], 360 / 17);
  assert.equal(angles[0], 0);
  assert.ok(angles.at(-1) < 360);
  assert.ok(angles.every(angle => angle >= 0 && angle < 360));
  assert.ok(angles.every((_, index) => starRadius(index) === 165));

  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]]) {
    const orbit = settingOrbitGeometry(width, height);
    close(orbit.radius / orbit.moonRadius, 1.5);
    close(orbit.pointerStartRadius / orbit.moonRadius, 1.12);
    close(orbit.pointerEndRadius / orbit.moonRadius, 1.42);
    close(orbit.center.x, orbit.width / 2);
    close(orbit.center.y, orbit.height / 2);
  }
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
    assert.ok(restOf(seed) >= 0 && restOf(seed) < 360);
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

test('settled instrument text combines phase, illumination and optional sighting', () => {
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

test('a seeded pointer rest angle covers the full orbit', () => {
  const angles = Array.from({length: 1000}, (_, index) => restOf(`seed-${index}`));
  assert.ok(angles.every(angle => angle >= 0 && angle < 360));
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    const start = quadrant * 90;
    assert.ok(angles.filter(angle => angle >= start && angle < start + 90).length > 220);
  }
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
