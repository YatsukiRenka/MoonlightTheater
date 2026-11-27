import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {archiveLockedLibraryValues, canRollCast, captureCast, castLocksChanged, castUndoLimit, createCastSession,
  isArchivedLockedValue, missingLockedValues, restoreCapturedCast, setCastLock, undoShortcut, withArchivedManualMaterials} from './cast-session.mjs';
import {availableSelection, generate} from './engine.mjs';
import {resolveManualMaterial} from './manual-materials.mjs';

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

test('roll, reroll, edit, unlock-all and History restore leave undo points, and undo never adds one', () => {
  const session = createCastSession();
  session.remember('roll', null);
  ['roll', 'reroll', 'edit', 'unlock-all', 'history-restore'].forEach((operation, index) => {
    session.remember(operation, entry(index + 1));
  });
  for (let n = 5; n >= 1; n--) assert.deepEqual(session.restore().record, cast(n));
  assert.equal(session.restore(), null);
});

test('a deleted locked library value stays archived, locked, selectable and marked for display', () => {
  const state = model({...cast(1), selection: {...cast(1).selection, hair: 'shared-id', expression: 'shared-id'}});
  state.locks = ['hair', 'expression'];
  const oldProfile = {pools: {hair: [{id: 'shared-id', zh: '旧发型', en: 'Old hairstyle'}]}};
  const nextProfile = {pools: {
    hair: [{id: 'new-hair', zh: '新发型', en: 'New hairstyle'}],
    expression: [{id: 'shared-id', zh: '明亮', en: 'Bright'}],
  }};

  archiveLockedLibraryValues(state, nextProfile, [oldProfile], ['hair']);

  const manual = withArchivedManualMaterials({}, state.archivedManualMaterials,
    {hair: 'shared-id', expression: 'shared-id'}, ['hair', 'expression']);
  const fixed = availableSelection(nextProfile, {hair: 'shared-id'}, manual);
  assert.deepEqual(fixed, {hair: 'shared-id'});
  assert.deepEqual(manual.hair.map(entry => entry.en), ['Old hairstyle']);
  assert.equal(manual.expression, undefined);
  assert.equal(isArchivedLockedValue(state, 'hair'), true);
  assert.equal(isArchivedLockedValue(state, 'expression'), false);
  assert.equal(state.locks.includes('hair'), true);
  nextProfile.pools.hair.push(oldProfile.pools.hair[0]);
  archiveLockedLibraryValues(state, nextProfile, [oldProfile], ['hair']);
  assert.equal(isArchivedLockedValue(state, 'hair'), false);
  setCastLock(state, 'hair', false);
  assert.equal(isArchivedLockedValue(state, 'hair'), false);
});

test('a locked value with no recoverable library entry blocks a roll without releasing its lock', () => {
  const state = model({...cast(1), selection: {...cast(1).selection, hair: 'missing-hair'}});
  state.locks = ['hair'];

  assert.deepEqual(missingLockedValues(state, {hair: 'missing-hair'}, {}), ['hair']);
  assert.deepEqual(state.locks, ['hair']);
});

test('a roll keeps an archived locked value and retains its lock', () => {
  const state = model();
  const previousProfile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
  const removed = previousProfile.pools.hair[0];
  state.current.selection.hair = removed.id;
  state.locks = ['hair'];

  const nextProfile = structuredClone(previousProfile);
  nextProfile.pools.hair = nextProfile.pools.hair.filter(entry => entry.id !== removed.id);
  archiveLockedLibraryValues(state, nextProfile, [previousProfile], ['hair']);

  const manual = withArchivedManualMaterials({}, state.archivedManualMaterials, {hair: removed.id}, ['hair']);
  for (const seed of ['locked-archive-test-1', 'locked-archive-test-2']) {
    const fixed = availableSelection(nextProfile, {hair: removed.id}, manual);
    const result = generate(nextProfile, seed, {fixed, manual});
    state.locks = state.locks.filter(key => Object.hasOwn(fixed, key));

    assert.equal(result.selection.hair, removed.id);
    assert.deepEqual(state.locks, ['hair']);
  }
});

test('a deleted locked palette keeps its locked hair color during generation', () => {
  const previousProfile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
  const palette = previousProfile.palettes[0];
  const hairColor = palette.hairColors[0].zh;
  const state = model({...cast(1), selection: {...cast(1).selection, palette: palette.id, hairColor}});
  state.locks = ['palette', 'hairColor'];
  const nextProfile = structuredClone(previousProfile);
  nextProfile.palettes = nextProfile.palettes.filter(entry => entry.id !== palette.id);

  archiveLockedLibraryValues(state, nextProfile, [previousProfile], ['palette', 'hairColor']);
  const manual = withArchivedManualMaterials({}, state.archivedManualMaterials, state.current.selection, ['palette', 'hairColor']);
  const fixed = availableSelection(nextProfile, state.current.selection, manual);
  const result = generate(nextProfile, 'locked-palette-test', {fixed, manual});

  assert.equal(result.selection.palette, palette.id);
  assert.equal(result.selection.hairColor, hairColor);
  assert.equal(isArchivedLockedValue(state, 'palette'), true);
  assert.equal(isArchivedLockedValue(state, 'hairColor'), true);
});

test('History restore captures the replaced cast for Undo and the recent-cast strip', () => {
  const state = model(cast(2));
  const session = createCastSession();
  const replaced = captureCast(state);

  session.remember('history-restore', replaced);
  state.current = cast(1);

  assert.deepEqual(session.recent(state.current).map(({record}) => record.id), ['cast-2', 'cast-1']);
  restoreCapturedCast(state, session.restore());
  assert.equal(state.current.id, 'cast-2');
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

    const {entry, replaced} = resolveManualMaterial(state.manualMaterials.hair, '短发', 'Short cropped hair');
    state.manualMaterials.hair = [entry];
    state.archivedManualMaterials = {[replaced.id]: replaced};
    state.current = {...cast(2), selection: {...state.current.selection, hair: entry.id}};
    setCastLock(state, 'hair', true);
    assert.ok(state.locks.includes('hair'));
    const restored = restoreCapturedCast(state, session.restore());
    assert.deepEqual(restored, {...cast(1), selection: {...cast(1).selection, hair: 'manual-hair'}});
    assert.equal(state.locks.includes('hair'), beforeLocked);
    assert.notEqual(entry.id, replaced.id);
    assert.equal(state.archivedManualMaterials[restored.selection.hair].en, 'Short hair');
    assert.deepEqual(state.manualMaterials.hair, [entry]);
  }
});

test('external locks invalidate the controls even when current cast and library are unchanged', () => {
  const previous = model();
  const next = structuredClone(previous);
  const slots = ['hair', 'prop', 'branch', 'style'];
  next.locks.push('hair');
  assert.equal(castLocksChanged(slots, previous, next), true);
  next.locks = previous.locks.slice();
  next.prefs.exploration = .9;
  assert.equal(castLocksChanged(slots, previous, next), false);
  setCastLock(next, 'style', true);
  assert.equal(castLocksChanged(slots, previous, next), true);
});

test('undo restores cast state while preserving current design and per-image feedback', () => {
  const state = model();
  const original = state.current;
  original.feedback = {rating: '喜欢', target: 'design', note: 'Design note', time: 10};
  original.feedbackByTarget = {design: original.feedback};
  original.imageFeedbackByResult = {
    'image-before-roll': {'0': {rating: '一般', target: 'image', note: 'First image', time: 11}},
  };
  const session = createCastSession();
  session.remember('roll', captureCast(state));

  state.current = cast(2);
  state.history = [state.current, {...original, imageFeedbackByResult: {
    ...original.imageFeedbackByResult,
    'image-after-roll': {'1': {rating: '不喜欢', target: 'image', note: 'Second image', time: 12}},
  }}];
  state.current.feedback = {rating: '一般', target: 'design', note: 'Updated note', time: 13};
  state.history[1].feedback = state.current.feedback;
  state.current.feedbackByTarget = {design: state.current.feedback};
  state.history[1].feedbackByTarget = state.current.feedbackByTarget;

  const restored = restoreCapturedCast(state, session.restore());
  assert.equal(restored.id, original.id);
  assert.equal(restored.selection.hair, original.selection.hair);
  assert.equal(restored.feedback.note, 'Updated note');
  assert.deepEqual(Object.keys(restored.imageFeedbackByResult).sort(), ['image-after-roll', 'image-before-roll']);
  assert.equal(restored.imageFeedbackByResult['image-after-roll']['1'].note, 'Second image');
  assert.equal(state.history[1].imageFeedbackByResult['image-after-roll']['1'].note, 'Second image');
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

test('Undo retains the latest image notes even when retention has archived that cast', () => {
  const state = model();
  const first = state.current;
  const old = {rating: '一般', target: 'image', note: 'Cleared after the roll'};
  first.imageFeedbackByResult = {'old-batch': {0: old}};
  const snapshot = captureCast(state);
  state.current = cast(2);
  state.history = [state.current];
  const latest = {rating: '喜欢', target: 'image', note: 'Rated after the cast was archived'};
  state.imageRatingOwners = {[first.id]: {imageFeedbackByResult: {'new-batch': {0: latest}}}};

  const restored = restoreCapturedCast(state, snapshot);

  assert.equal(restored.id, first.id);
  assert.deepEqual(restored.imageFeedbackByResult, {'new-batch': {0: latest}});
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
