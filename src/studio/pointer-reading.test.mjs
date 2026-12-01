import test from 'node:test';
import assert from 'node:assert/strict';
import {createPointerReadingState} from './pointer-reading.mjs';

const phaseLine = '满月 · 照明 86% · 倾角 −7°';
const sightings = {
  hair: '发型 · 35.0°',
  voice: '声音 · 118.0°',
};

function readout(state) {
  return state.readingKey === null ? phaseLine : sightings[state.readingKey];
}

test('pointer starts at light direction with phase readout', () => {
  const pointer = createPointerReadingState();

  assert.deepEqual(pointer.current(), {targetKey: null, readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
});

test('hover leaves aim on last row and readout returns to phase line', () => {
  const pointer = createPointerReadingState();

  assert.deepEqual(pointer.hover('hair'), {targetKey: 'hair', readingKey: 'hair'});
  assert.equal(readout(pointer.current()), sightings.hair);
  assert.deepEqual(pointer.leave(), {targetKey: 'hair', readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
});

test('focus blur leaves aim on last row and readout returns to phase line', () => {
  const pointer = createPointerReadingState();

  assert.deepEqual(pointer.focus('voice'), {targetKey: 'voice', readingKey: 'voice'});
  assert.equal(readout(pointer.current()), sightings.voice);
  assert.deepEqual(pointer.blur(), {targetKey: 'voice', readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
});

test('a still-hovered row resumes control after focus leaves another row', () => {
  const pointer = createPointerReadingState();

  pointer.hover('hair');
  assert.deepEqual(pointer.focus('voice'), {targetKey: 'voice', readingKey: 'voice'});
  assert.deepEqual(pointer.blur(), {targetKey: 'hair', readingKey: 'hair'});
  assert.equal(readout(pointer.current()), sightings.hair);
});

test('latest hover or focus controls aim while both sources remain active', () => {
  const pointer = createPointerReadingState();

  pointer.focus('hair');
  assert.deepEqual(pointer.hover('voice'), {targetKey: 'voice', readingKey: 'voice'});
  assert.equal(readout(pointer.current()), sightings.voice);
  assert.deepEqual(pointer.leave(), {targetKey: 'hair', readingKey: 'hair'});
  assert.equal(readout(pointer.current()), sightings.hair);
});

test('page changes preserve aim but clear transient row readout', () => {
  const pointer = createPointerReadingState();

  pointer.hover('hair');
  assert.deepEqual(pointer.pageChanged(), {targetKey: 'hair', readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
  assert.deepEqual(pointer.pageChanged(), {targetKey: 'hair', readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
});

test('sighting another row moves aim and updates readout', () => {
  const pointer = createPointerReadingState();

  pointer.hover('hair');
  assert.deepEqual(pointer.focus('voice'), {targetKey: 'voice', readingKey: 'voice'});
  assert.equal(readout(pointer.current()), sightings.voice);
});

test('roll resets aim and readout to light direction and phase line', () => {
  const pointer = createPointerReadingState();

  pointer.focus('voice');
  assert.deepEqual(pointer.reset(), {targetKey: null, readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
});

test('keyboard roll stays at light direction while focus remains on old row', () => {
  const pointer = createPointerReadingState();

  pointer.focus('hair');
  pointer.reset();
  assert.deepEqual(pointer.current(), {targetKey: null, readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
  pointer.leave();
  pointer.blur();
  assert.deepEqual(pointer.current(), {targetKey: null, readingKey: null});
  assert.equal(readout(pointer.current()), phaseLine);
});
