import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {releaseCastLocks, replaySavedCast, weightShare} from '../engine/ephemeris.mjs';
import {availableSelection, generate, validate} from '../engine/engine.mjs';
import {normalizeLibraryModel} from '../engine/library-session.mjs';
import {canRollCast, captureCast, carryCastSlots, isCastSlotLocked, migrateCurrentCast, missingLockedValues, prepareCastRowEdit,
  restoreCapturedCast, restoreHistoryCast, setCastLock, studioCastSelection} from './cast-session.mjs';

const readProfile = path => validate(JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')));
const official = readProfile('../../library/official.json');
const previous = readProfile('../../library/releases/0.2.2.json');

test('proportions remain fixed after unlocking other studio settings', () => {
  const state = {
    current: {profileId: 'official', selection: {silhouette: 'petite', proportion: 'normal'}},
    profiles: {official}, library: 'official', manualMaterials: {}, prefs: {},
    locks: ['silhouette'],
  };

  assert.equal(studioCastSelection(state, official).proportion, 'normal');
  state.current.selection.proportion = 'chibi_3';
  setCastLock(state, 'proportion', true);
  setCastLock(state, 'proportion', false);
  releaseCastLocks(state);

  assert.equal(state.prefs.proportion, 'chibi_3');
  assert.equal(studioCastSelection(state, official).proportion, 'chibi_3');
  assert.equal(isCastSlotLocked(state, 'silhouette'), false);
  assert.equal(isCastSlotLocked(state, 'proportion'), true);
  assert.equal(canRollCast(['proportion'], key => isCastSlotLocked(state, key)), false);
  assert.equal(weightShare(official, 'proportion', studioCastSelection(state, official)), null);
});

function historicalCast(style, silhouette) {
  const seed = `${style}-snapshot`;
  const selection = generate(previous, seed, {fixed: {style, silhouette}}).selection;
  return {id: seed, seed, profileId: 'previous', generated: true, selection, prompt: {en: 'Saved prompt'}};
}

function castState(current, prefs, target = official) {
  return {current, prefs, active: 'previous', library: 'latest', profiles: {previous, latest: target},
    manualMaterials: {}, locks: [], history: []};
}

test('roll refuses to replace a locked build that conflicts with migrated chibi proportions', () => {
  const current = historicalCast('chibi', 'slender');
  const state = castState(current, {style: 'chibi'});
  state.locks = ['silhouette'];
  const before = structuredClone({current: state.current, prefs: state.prefs, locks: state.locks});
  const roll = () => {
    const carried = carryCastSlots(state, previous, official);
    const fixed = Object.fromEntries(carried.locks.map(id => [id, carried.selection[id]]));
    const available = availableSelection(official, fixed, carried.manual);
    return missingLockedValues(state, fixed, available, previous, carried);
  };

  assert.deepEqual(roll(), ['silhouette']);
  assert.deepEqual({current: state.current, prefs: state.prefs, locks: state.locks}, before);

  const resolved = carryCastSlots(state, previous, official, {}, current.selection, {proportion: 'normal'});
  assert.deepEqual(resolved.conflictingLocks, []);
  assert.equal(resolved.selection.silhouette, 'slender');
  assert.ok(resolved.locks.includes('silhouette'));
  setCastLock(state, 'silhouette', false);
  assert.deepEqual(roll(), []);
  assert.equal(carryCastSlots(state, previous, official).selection.proportion, 'chibi_2');
});

test('replacing a library preserves a saved chibi cast while a lock conflicts with its migration', () => {
  const current = historicalCast('chibi', 'slender');
  const target = structuredClone(official);
  target.settings.defaultProportion = 'chibi_3';
  validate(target);
  const state = castState(current, {style: 'chibi'}, target);
  state.locks = ['silhouette'];
  const replace = () => migrateCurrentCast(state, previous, target, 'latest', {}, {
    id: 'replacement', language: 'en', time: 1, preserveChibiLocks: true,
  });

  assert.equal(replace(), null);
  assert.equal(state.active, 'previous');
  assert.equal(state.current.selection.silhouette, 'slender');
  assert.deepEqual(state.locks, ['silhouette']);
  setCastLock(state, 'silhouette', false);
  assert.equal(replace().current.selection.proportion, 'chibi_2');
});

test('chibi migration uses the target default when two-head proportions are unavailable', () => {
  const target = structuredClone(official);
  target.settings.defaultProportion = 'chibi_3';
  target.pools.proportion = target.pools.proportion.filter(entry => entry.id !== 'chibi_2');
  for (const rule of target.rules.compatibility) {
    if (rule.when.row === 'proportion') rule.when.ids = rule.when.ids.filter(id => id !== 'chibi_2');
  }
  validate(target);
  const current = historicalCast('chibi', 'petite');
  const state = castState(current, {style: 'chibi'}, target);

  normalizeLibraryModel(state);
  assert.equal(state.prefs.proportion, 'chibi_3');
  assert.equal(restoreHistoryCast(state, current, target), true);
  assert.equal(state.prefs.proportion, 'chibi_3');
  assert.equal(studioCastSelection(state, target).proportion, 'chibi_3');
  const carried = carryCastSlots(state, previous, target);
  assert.equal(carried.selection.proportion, 'chibi_3');
  assert.ok(carried.locks.includes('proportion'));
  assert.deepEqual(state.current, current);
});

test('standard historical casts restore and edit with standard proportions regardless of the preference', () => {
  const current = historicalCast('clean_cel', 'slender');
  const state = castState(current, {style: 'clean_cel', proportion: 'chibi_3'});

  assert.equal(studioCastSelection(state, official).proportion, 'normal');
  const carried = carryCastSlots(state, previous, official);
  assert.equal(carried.selection.proportion, 'normal');
  const edit = prepareCastRowEdit(official, carried.selection, {
    rowId: 'background', value: 'white', lockedRows: carried.locks, manual: {}, seed: current.seed,
  });
  assert.equal(edit.selection.proportion, 'normal');
  assert.equal(edit.selection.silhouette, 'slender');

  assert.equal(restoreHistoryCast(state, current, official), true);
  assert.equal(state.prefs.proportion, 'normal');
  assert.deepEqual(state.current, current);
  assert.equal(Object.hasOwn(state.current.selection, 'proportion'), false);
});

test('restoring standard historical proportions stays normal when a custom library has no normal entry', () => {
  const target = structuredClone(official);
  target.settings.defaultProportion = 'chibi_3';
  target.pools.proportion = target.pools.proportion.filter(entry => entry.id !== 'normal');
  validate(target);
  const current = historicalCast('clean_cel', 'petite');
  const state = castState(current, {style: 'clean_cel', proportion: 'chibi_2'}, target);
  delete state.profiles.previous;

  assert.equal(restoreHistoryCast(state, current, target), true);
  assert.equal(state.prefs.proportion, 'normal');
  assert.equal(studioCastSelection(state, target).proportion, 'normal');
  assert.equal(carryCastSlots(state, target, target).selection.proportion, 'chibi_3');
  assert.deepEqual(state.current, current);
});

for (const prior of [{}, {proportion: 'normal'}]) {
  test(`undo a historical restore recovers ${prior.proportion ?? 'an absent'} sticky proportion`, () => {
    const current = historicalCast('clean_cel', 'slender');
    const historical = historicalCast('chibi', 'petite');
    const preferences = {style: 'clean_cel', styleAuto: true, ...prior};
    const state = castState(current, {...preferences});
    const snapshot = captureCast(state);

    assert.equal(restoreHistoryCast(state, historical, official), true);
    assert.equal(state.prefs.proportion, 'chibi_2');
    restoreCapturedCast(state, snapshot);

    assert.deepEqual(state.current, current);
    assert.equal(Object.hasOwn(state.prefs, 'proportion'), Object.hasOwn(prior, 'proportion'));
    assert.deepEqual(state.prefs, {...preferences});
  });
}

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
