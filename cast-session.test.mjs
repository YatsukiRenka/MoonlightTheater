import assert from 'node:assert/strict';
import {test} from 'node:test';
import {canRollCast, captureCast, castLocksChanged, castUndoLimit, createCastSession, restoreCapturedCast, setCastLock, undoShortcut} from './cast-session.mjs';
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
