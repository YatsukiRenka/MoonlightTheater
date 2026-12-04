import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {releaseCastLocks, replaySavedCast, weightShare} from '../engine/ephemeris.mjs';
import {validate} from '../engine/engine.mjs';
import {canRollCast, isCastSlotLocked, restoreHistoryCast, setCastLock, studioCastSelection} from './cast-session.mjs';

const readProfile = path => validate(JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')));
const official = readProfile('../../library/official.json');
const previous = readProfile('../../library/releases/0.2.2.json');

test('proportions remain fixed after unlocking other studio settings', () => {
  const state = {
    current: {profileId: 'official', selection: {silhouette: 'petite'}},
    profiles: {official}, library: 'official', manualMaterials: {}, prefs: {},
    locks: ['silhouette'],
  };

  assert.equal(studioCastSelection(state, official).proportion, 'normal');
  assert.equal(Object.hasOwn(state.current.selection, 'proportion'), false);
  setCastLock(state, 'proportion', true, {...state.current.selection, proportion: 'chibi_3'});
  setCastLock(state, 'proportion', false);
  releaseCastLocks(state);

  assert.equal(state.prefs.proportion, 'chibi_3');
  assert.equal(studioCastSelection(state, official).proportion, 'chibi_3');
  assert.equal(isCastSlotLocked(state, 'silhouette'), false);
  assert.equal(isCastSlotLocked(state, 'proportion'), true);
  assert.equal(canRollCast(['proportion'], key => isCastSlotLocked(state, key)), false);
  assert.equal(weightShare(official, 'proportion', studioCastSelection(state, official)), null);
});

test('a saved seed without proportions replays under standard proportions', () => {
  const record = {
    id: 'saved', seed: 'R31c', generated: true, profileId: 'previous',
    selection: {style: 'clean_cel'}, prompt: {en: 'Saved prompt'},
  };
  const current = {profileId: 'latest'};
  const profiles = {previous, latest: official};
  const replay = fixed => replaySavedCast(record.seed, current, [record], profiles, fixed);

  assert.equal(replay({proportion: 'normal'})?.id, 'saved');
  assert.equal(Object.hasOwn(replay({proportion: 'normal'}).selection, 'proportion'), false);
  assert.equal(replay({proportion: 'chibi_2'}), null);
});

test('restoring and replaying old chibi keep its saved profile with migrated sticky choices', () => {
  const historical = {
    id: 'historical', seed: 'old-chibi', profileId: 'previous', generated: true,
    selection: {style: 'chibi'}, prompt: {en: 'Saved chibi prompt'},
  };
  const state = {
    profiles: {previous, latest: official}, library: 'latest',
    manualMaterials: {}, prefs: {style: 'pixel', proportion: 'chibi_3'}, locks: [],
  };

  assert.equal(restoreHistoryCast(state, historical, official), true);
  assert.equal(state.active, historical.profileId);
  assert.deepEqual(state.current, historical);
  assert.equal(state.prefs.style, official.settings.defaultStyle);
  assert.equal(state.prefs.proportion, 'chibi_2');

  const fixed = {style: state.prefs.style, proportion: state.prefs.proportion};
  const replay = choices => replaySavedCast(historical.seed, state.current, [historical], state.profiles,
    choices, undefined, official);
  assert.deepEqual(replay(fixed), historical);
  assert.equal(replay({...fixed, proportion: 'chibi_3'}), null);
});
