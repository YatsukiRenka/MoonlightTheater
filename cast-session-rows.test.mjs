import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {captureCast, missingLockedValues} from './cast-session.mjs';

const profile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));

test('locked-value warnings use profile rows and preserve selection order', () => {
  const state = {
    current: {profileId: 'stored'},
    profiles: {stored: profile},
    locks: ['ghost', 'hair', 'prop'],
    prefs: {branch: '', style: 'ink', styleAuto: false},
  };

  assert.deepEqual(missingLockedValues(state,
    {ghost: 'stale', hair: 'saved-hair', prop: 'saved-prop', style: 'ink'}, {}, profile),
  ['hair', 'prop', 'style']);
});

test('cast capture stores manual values only for rows in each record profile', () => {
  const parentCast = {id: 'parent', profileId: 'parent-profile', selection: {pose: 'saved-pose', removed: 'stale'}};
  const record = {id: 'cast', profileId: 'cast-profile', selection: {hair: 'saved-hair', removed: 'stale'}, parentCast};
  const state = {
    current: record,
    library: 'library',
    profiles: {library: profile, 'cast-profile': profile, 'parent-profile': profile},
    locks: [],
    prefs: {},
    manualMaterials: {
      hair: [{id: 'saved-hair', zh: '手作发型'}],
      pose: [{id: 'saved-pose', zh: '手作姿势'}],
      removed: [{id: 'stale', zh: '过期素材'}],
    },
  };

  const snapshot = captureCast(state);

  assert.deepEqual(snapshot.record, record);
  assert.deepEqual(Object.keys(snapshot.materials), ['hair', 'pose']);
  assert.deepEqual(snapshot.materials.hair.get('saved-hair'), {id: 'saved-hair', zh: '手作发型'});
  assert.deepEqual(snapshot.materials.pose.get('saved-pose'), {id: 'saved-pose', zh: '手作姿势'});
});
