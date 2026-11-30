import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {validate} from './engine.mjs';
import {hasRerollCandidate, weightShare} from './ephemeris.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8')));

test('rows without a native pool have no weight share or reroll candidate', () => {
  assert.equal(weightShare(profile, 'unlisted', {unlisted: 'value'}), null);
  assert.equal(hasRerollCandidate(profile, 'unlisted', {}, {}, 'value'), false);

  const missingHairPool = {...profile, pools: {...profile.pools}};
  delete missingHairPool.pools.hair;
  assert.equal(weightShare(missingHairPool, 'hair', {hair: 'value'}), null);
  assert.equal(hasRerollCandidate(missingHairPool, 'hair', {}, {}, 'value'), false);
});

test('color rerolls stop when their source row has no pool', () => {
  const missingSource = {...profile, palettes: undefined};
  assert.equal(hasRerollCandidate(missingSource, 'hairColor', {}, {}, '黑色'), false);
});
