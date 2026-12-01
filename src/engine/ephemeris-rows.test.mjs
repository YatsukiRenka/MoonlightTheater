import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {compatible, hasCastRowReroll, rerollCastRow, validate} from './engine.mjs';
import {weightShare} from './ephemeris.mjs';

const profile = validate(JSON.parse(readFileSync(new URL('../../profile.json', import.meta.url), 'utf8')));

test('rows without a native pool have no weight share or reroll candidate', () => {
  assert.equal(weightShare(profile, 'unlisted', {unlisted: 'value'}), null);
  assert.equal(hasCastRowReroll(profile, {unlisted: 'value'}, {rowId: 'unlisted'}), false);

  const missingHairPool = {...profile, pools: {...profile.pools}};
  delete missingHairPool.pools.hair;
  assert.equal(weightShare(missingHairPool, 'hair', {hair: 'value'}), null);
  assert.equal(hasCastRowReroll(missingHairPool, {hair: 'value'}, {rowId: 'hair'}), false);
});

test('color rerolls stop when their source row has no pool', () => {
  const missingSource = {...profile, palettes: undefined};
  assert.equal(hasCastRowReroll(missingSource, {hairColor: '黑色'}, {rowId: 'hairColor'}), false);
});

test('a color can reroll after a saved selection loses its palette', () => {
  const [palette] = profile.palettes;
  const selection = {hairColor: palette.hairColors[0].zh, eyeColor: palette.eyeColors[0].zh};
  const options = {rowId: 'hairColor', lockedRows: ['eyeColor'], seed: 'missing-palette'};
  assert.ok(hasCastRowReroll(profile, selection, options));

  const {selection: result} = rerollCastRow(profile, selection, options);
  assert.notEqual(result.hairColor, selection.hairColor);
  assert.equal(result.eyeColor, selection.eyeColor);
  assert.ok(profile.palettes.some(entry => entry.id === result.palette));
  assert.equal(compatible(profile, result), '');
});
