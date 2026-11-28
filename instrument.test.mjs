import assert from 'node:assert/strict';
import test from 'node:test';
import {
  catalogue, instrumentReadingText, nearestTurn, phaseLitPath, phaseOf, seedUnit, starAngle, starRadius,
  terminatorLightDirection, tiltOf
} from './instrument.mjs';
import {t} from './i18n.mjs';

const close = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
const congruent = (first, second) => close(((first - second) % 360 + 360) % 360, 0, 1e-9);

test('the deterministic 150-star catalogue covers each desktop viewport', () => {
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]]) {
    const stars = catalogue(undefined, width, height);
    assert.equal(stars.length, 150);
    assert.deepEqual(catalogue(undefined, width, height), stars);
    for (const {x, y, size, delay} of stars) {
      assert.ok(x >= 0 && x < width, `x ${x}`);
      assert.ok(y >= 0 && y < height, `y ${y}`);
      assert.ok(size > 0);
      assert.ok(delay >= 0 && delay < 8);
    }
  }
});

test('the seventeen setting stars fill one moon-concentric orbit clockwise from the top', () => {
  const angles = Array.from({length: 17}, (_, index) => starAngle(index, 17));
  assert.equal(new Set(angles).size, 17);
  for (let index = 1; index < angles.length; index++) close(angles[index] - angles[index - 1], 360 / 17);
  assert.equal(angles[0], 0);
  assert.ok(angles.at(-1) < 360);
  assert.ok(angles.every(angle => angle >= 0 && angle < 360));
  assert.equal(starRadius(), 165);
});

test('a seed fixes a phase between a young and an old crescent', () => {
  for (const seed of ['3F2A9C21', 'TESTSEED', '', '月🌙', 'x'.repeat(128)]) {
    const unit = seedUnit(seed, 1);
    assert.equal(seedUnit(seed, 1), unit);
    assert.ok(unit >= 0 && unit < 1);
    assert.equal(phaseOf(seed), phaseOf(seed));
  }
  const phases = Array.from({length: 200}, (_, index) => phaseOf(`seed-${index}`));
  assert.ok(phases.every(phase => phase >= Math.PI * .32 && phase <= Math.PI * 1.68));
  assert.ok(new Set(phases).size > 150);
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

test('the resting pointer follows the lit normal and rotates with the tilt', () => {
  const firstQuarter = Math.PI / 2;
  const lastQuarter = Math.PI * 1.5;
  assert.equal(terminatorLightDirection(firstQuarter), 90);
  assert.equal(terminatorLightDirection(firstQuarter, 40), 50);
  assert.equal(terminatorLightDirection(firstQuarter, -40), 130);
  assert.equal(terminatorLightDirection(lastQuarter), 270);
  assert.equal(terminatorLightDirection(lastQuarter, 40), 230);
  assert.equal(terminatorLightDirection(lastQuarter, -40), 310);
  assert.equal(terminatorLightDirection(firstQuarter + Math.PI * 2, 12), 78);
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
