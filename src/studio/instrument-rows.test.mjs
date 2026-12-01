import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {mountInstrument, moonMechanismMarkup} from './instrument.mjs';
import {rowsFor, validate} from '../engine/engine.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8')));

function fakeElement(dataset = {}) {
  const attributes = new Map();
  const classes = new Set();
  let children = [];
  const element = {
    dataset,
    style: {rotate: ''},
    textContent: '',
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name) ?? null; },
    replaceChildren(...nodes) { children = nodes; },
    insertAdjacentHTML(_position, markup) {
      children = [...markup.matchAll(/<g class="star" data-key="([^"]+)"/gu)]
        .map((match, index) => fakeElement({key: match[1], index}));
    },
    querySelectorAll(selector) { return selector === '.star' ? children : []; },
    querySelector() { return null; },
    closest() { return null; },
    get children() { return children; },
  };
  return element;
}

function createInstrumentStub() {
  const settingStars = fakeElement();
  const rule = fakeElement();
  const orbit = fakeElement();
  orbit.querySelector = selector => selector === '.rule' ? rule : selector === '.setting-stars' ? settingStars : null;
  orbit.querySelectorAll = selector => selector === '.star' ? settingStars.children : [];

  let currentOrbit = orbit;
  let currentBezel = fakeElement();
  const phaseNodes = new Map([
    ['.moon-phase-lit', fakeElement()],
    ['#moon-phase-shape', fakeElement()],
    ['.moon-phase-wash', fakeElement()],
    ['.moon-phase-ground', fakeElement()],
  ]);
  const aperture = fakeElement();
  aperture.querySelector = selector => phaseNodes.get(selector) ?? null;
  aperture.querySelectorAll = () => [];
  const dial = fakeElement();
  dial.querySelector = selector => selector === '.aperture' ? aperture
    : selector === '.moon-orbit' ? currentOrbit
      : selector === '.setting-stars' ? settingStars
      : selector === '.moon-bezel-spin' ? currentBezel : null;
  dial.querySelectorAll = () => [];
  dial.insertAdjacentHTML = (_position, markup) => {
    if (!markup.includes('class="moon-mechanism"')) return;
    currentOrbit = orbit;
    currentBezel = fakeElement();
    const stars = [...markup.matchAll(/<g class="star" data-key="([^"]+)"/gu)]
      .map((match, index) => fakeElement({key: match[1], index}));
    settingStars.replaceChildren(...stars);
  };

  const plate = fakeElement();
  let plateRenders = 0;
  plate.insertAdjacentHTML = () => { plateRenders++; };
  const reading = fakeElement();
  const settledReading = fakeElement();
  return {dial, plate, reading, settledReading, getPlateRenders: () => plateRenders};
}

test('setting star orbit follows profile rows and rebuilds without replacing the plate', t => {
  const previousMatchMedia = globalThis.matchMedia;
  const previousGetComputedStyle = globalThis.getComputedStyle;
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: query => ({matches: query === '(forced-colors: active)', addEventListener() {}}),
  });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: element => ({rotate: element.style.rotate}),
  });
  t.after(() => {
    if (previousMatchMedia === undefined) delete globalThis.matchMedia;
    else Object.defineProperty(globalThis, 'matchMedia', {configurable: true, value: previousMatchMedia});
    if (previousGetComputedStyle === undefined) delete globalThis.getComputedStyle;
    else Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: previousGetComputedStyle});
  });

  const fixture = createInstrumentStub();
  const originalKeys = rowsFor(profile, 'studio').map(row => row.id);
  const changedKeys = ['branch', 'hair', 'hair-back', 'pose-standing', 'pose-seated', 'presentation'];
  const instrument = mountInstrument(fixture.dial, {
    keys: originalKeys,
    plate: fixture.plate,
    reading: fixture.reading,
    settledReading: fixture.settledReading,
    text: (template, values = {}) => template.replace(/\{(\w+)\}/gu, (_, key) => String(values[key] ?? '')),
    label: key => key,
  });
  const orbit = fixture.dial.querySelector('.moon-orbit');
  const bezel = fixture.dial.querySelector('.moon-bezel-spin');
  const plateRenders = fixture.getPlateRenders();

  instrument.locks(['hair']);
  instrument.focus('hair');
  assert.equal(instrument.setKeys(changedKeys), true);
  assert.equal(instrument.setKeys(changedKeys), false);
  assert.deepEqual(fixture.dial.querySelector('.moon-orbit').querySelectorAll('.star').map(star => star.dataset.key), changedKeys);
  assert.ok(fixture.dial.querySelector('.moon-orbit') === orbit, 'updating the stars keeps the orbit element');
  assert.ok(fixture.dial.querySelector('.moon-bezel-spin') === bezel, 'updating the stars keeps the bezel element');
  assert.equal(fixture.getPlateRenders(), plateRenders);
  assert(fixture.dial.querySelector('.moon-orbit').querySelectorAll('.star').find(star => star.dataset.key === 'hair').classList.contains('is-active'));
  assert(fixture.dial.querySelector('.moon-orbit').querySelectorAll('.star').find(star => star.dataset.key === 'hair').classList.contains('is-fixed'));

  instrument.setKeys(['branch', 'pose-standing']);
  assert.doesNotMatch(fixture.reading.textContent, /hair/u);
  assert.equal(fixture.dial.querySelector('.moon-orbit').querySelectorAll('.star').length, 2);
  assert(moonMechanismMarkup(changedKeys).includes('data-key="pose-seated"'));
});
