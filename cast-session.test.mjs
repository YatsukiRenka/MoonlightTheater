import assert from 'node:assert/strict';
import {test} from 'node:test';
import {canRollCast, captureCast, castUndoLimit, createCastSession, restoreCapturedCast, setCastLock, undoShortcut} from './cast-session.mjs';

test('the legend shows just the current platform’s undo shortcut', () => {
  assert.equal(undoShortcut('MacIntel'), 'Command+Z');
  assert.equal(undoShortcut('Win32'), 'Ctrl+Z');
  assert.equal(undoShortcut('Linux x86_64'), 'Ctrl+Z');
});

function cast(n) {
  return {id: `cast-${n}`, profileId: 'library', seed: `seed-${n}`, variant: n,
    selection: {hair: `hair-${n}`, style: 'ink', branch: 'dream', prop: null},
    prompt: {zh: `提示词 ${n}`, en: `Prompt ${n}`}, edits: {en: `Edited prompt ${n}`}};
}

function model(record = cast(1)) {
  return {current: record, active: 'library', library: 'library', history: [record], locks: ['prop'],
    prefs: {branch: '', style: 'ink', styleAuto: true, exploration: .5}, profiles: {library: {}}, manualMaterials: {}};
}

const entry = n => captureCast(model(cast(n)));

test('roll, reroll, edit and unlock-all each leave an undo point, and undo never adds one', () => {
  const session = createCastSession();
  session.remember('roll', null);
  ['roll', 'reroll', 'edit', 'unlock-all', 'restore'].forEach((operation, index) => {
    session.remember(operation, entry(index + 1));
  });
  for (let n = 4; n >= 1; n--) assert.deepEqual(session.restore().record, cast(n));
  assert.equal(session.restore(), null);
});

test('undo keeps only the most recent bounded entries', () => {
  const session = createCastSession();
  for (let n = 1; n <= castUndoLimit + 2; n++) session.remember('roll', entry(n));
  for (let n = castUndoLimit + 2; n >= 3; n--) assert.equal(session.restore().record.seed, `seed-${n}`);
  assert.equal(session.restore(), null);
});

test('manual edit auto-lock and undo restore the exact value, variant, prompt edit and previous lock state', () => {
  for (const beforeLocked of [false, true]) {
    const state = model();
    state.current.selection.hair = 'manual-hair';
    state.manualMaterials.hair = [{id: 'manual-hair', zh: '短发', en: 'Short hair', manual: true}];
    setCastLock(state, 'hair', beforeLocked);
    const session = createCastSession();
    session.remember('edit', captureCast(state));

    state.manualMaterials.hair[0] = {...state.manualMaterials.hair[0], en: 'Long hair'};
    state.current = {...cast(2), selection: {...state.current.selection}};
    setCastLock(state, 'hair', true);
    assert.ok(state.locks.includes('hair'));
    const restored = restoreCapturedCast(state, session.restore());
    assert.deepEqual(restored, {...cast(1), selection: {...cast(1).selection, hair: 'manual-hair'}});
    assert.equal(state.locks.includes('hair'), beforeLocked);
    assert.equal(state.manualMaterials.hair[0].en, 'Short hair');
  }
});

test('branch Auto and style use their existing lock preferences and restore with other locks', () => {
  const state = model();
  setCastLock(state, 'branch', true);
  const before = captureCast(state);
  setCastLock(state, 'branch', false);
  setCastLock(state, 'style', true);
  setCastLock(state, 'prop', false);
  state.prefs.exploration = .8;
  assert.deepEqual(state.prefs, {branch: '', style: 'ink', exploration: .8});
  restoreCapturedCast(state, before);
  assert.deepEqual(state.prefs, {branch: 'dream', style: 'ink', styleAuto: true, exploration: .8});
  assert.deepEqual(state.locks, ['prop']);
});

test('restoring a pruned cast recovers its profile and archived materials without altering the active library', () => {
  const state = model({...cast(1), profileId: 'old-profile', selection: {hair: 'manual-hair'}});
  state.profiles['old-profile'] = {profileVersion: 'old'};
  state.archivedManualMaterials = {'manual-hair': {id: 'manual-hair', zh: '短发', en: 'Short hair', manual: true}};
  const snapshot = captureCast(state);
  state.current = cast(2);
  state.history = [state.current];
  delete state.profiles['old-profile'];
  delete state.archivedManualMaterials['manual-hair'];
  restoreCapturedCast(state, snapshot);
  assert.equal(state.active, 'old-profile');
  assert.equal(state.library, 'library');
  assert.deepEqual(state.profiles['old-profile'], {profileVersion: 'old'});
  assert.equal(state.archivedManualMaterials['manual-hair'].en, 'Short hair');
});

test('Roll is disabled only when every slot including style is locked', () => {
  const keys = ['branch', 'hair', 'style'];
  const locked = new Set(keys);
  assert.equal(canRollCast(keys, key => locked.has(key)), false);
  for (const key of keys) {
    locked.delete(key);
    assert.equal(canRollCast(keys, slot => locked.has(slot)), true);
    locked.add(key);
  }
});

test('recent casts show at most seven distinct casts including current and restore to the selected point', () => {
  const session = createCastSession();
  session.remember('unlock-all', entry(1));
  assert.deepEqual(session.recent(cast(1)), []);
  for (let n = 1; n <= 9; n++) session.remember('roll', entry(n));
  session.remember('unlock-all', entry(10));
  const entries = session.recent(cast(10));
  assert.deepEqual(entries.map(({record}) => record.id), [4, 5, 6, 7, 8, 9, 10].map(n => `cast-${n}`));
  assert.equal(entries.at(-1).current, true);
  const restored = session.restore(entries.find(({record}) => record.id === 'cast-6').index);
  assert.equal(restored.record.id, 'cast-6');
  assert.equal(session.recent(restored.record).at(-1).record.id, 'cast-6');
  assert.equal(session.restore().record.id, 'cast-5');
});
