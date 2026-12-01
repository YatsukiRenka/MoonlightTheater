import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {compactModelDeletionMarkers, createModelRevisionWriter, mergeCommittedModels, mergeModelChanges,
  modelDeletionMarkerLimit, modelDeletionMarkerMaxAgeMs, mutateModelRevision, readStoredModel, sameStoredModel,
  writeModelRevision} from './model-persistence.mjs';
import {archivedManualMaterialKey} from '../engine/manual-materials.mjs';

const currentLibraryVersion = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')).profileVersion;

const cast = (id, time = 1, extra = {}) => ({id, time, seed: id, prompt: {zh: id, en: id}, selection: {hair: id}, ...extra});
const model = (history = [], extra = {}) => ({schemaVersion: 1, history, current: history.at(-1) ?? null,
  profiles: {}, prefs: {exploration: .5}, locks: [], manualMaterials: {}, imageRatingOwners: {}, ...extra});

async function writePreferenceBranch(base, prefs, writerId) {
  let serialized = JSON.stringify(base);
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { serialized = value; },
  };
  return writeModelRevision({storage, key: 'history', base,
    local: {...structuredClone(base), prefs}, writerId});
}

async function concurrentLibraryDecision() {
  const base = model([], {prefs: {exploration: .5}, storageRevision: 5, storageWriter: 'base-tab'});
  let serialized = JSON.stringify(base);
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { serialized = value; },
  };
  const {model: declined} = await mutateModelRevision({
    storage, key: 'history', knownModel: base, writerId: 'decline-tab',
    mutate(current) {
      current.prefs.declinedLibraryVersion = currentLibraryVersion;
      return {model: current, commit: true};
    },
  });
  const exploration = await writePreferenceBranch(base, {...base.prefs, exploration: .8}, 'exploration-tab');
  return {declined, exploration};
}

test('failed cast save preserves the live roll and retries it with the next queued lock', async () => {
  const first = cast('original');
  const next = cast('rolled', 2);
  const initial = model([first]);
  const rolled = model([first, next]);
  const locked = {...rolled, locks: ['hair']};
  let stored = initial;
  let rejectRoll;
  const acknowledgeRoll = new Promise((_, reject) => { rejectRoll = reject; });
  const writer = createModelRevisionWriter(initial, async (base, proposed) => {
    if (proposed.locks.length === 0) return acknowledgeRoll;
    stored = mergeModelChanges(base, proposed, {...stored, prefs: {...stored.prefs, exploration: .8}});
    return stored;
  });
  const roll = writer.write(initial, rolled);
  const failed = assert.rejects(roll, /quota/);
  const saveLock = roll.catch(() => {}).then(() => writer.write(rolled, locked));
  assert.equal(writer.committed.current.id, first.id);
  rejectRoll(new Error('quota'));
  await failed;
  const saved = await saveLock;
  assert.equal(saved.current.id, next.id);
  assert.deepEqual(saved.history.map(record => record.id), [first.id, next.id]);
  assert.deepEqual(saved.locks, ['hair']);
  assert.equal(saved.prefs.exploration, .8);
  assert.strictEqual(writer.committed, saved);
});

test('model revision writes reject invalid profiles before touching storage', async () => {
  const initial = model([], {profiles: {library: {valid: true}}});
  let serialized = JSON.stringify(initial);
  let writes = 0;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { writes++; serialized = value; },
  };
  const next = structuredClone(initial);
  next.profiles.library = {invalid: true};
  const validateProfile = profile => {
    if (profile.invalid) throw new Error('invalid profile');
    return profile;
  };

  await assert.rejects(writeModelRevision({storage, key: 'model', base: initial, local: next,
    writerId: 'tab-a', validateProfile}), /invalid profile/);

  assert.equal(writes, 0);
  assert.equal(serialized, JSON.stringify(initial));
});

test('cross-tab profile changes are validated after merge and before storage writes', async () => {
  const base = model([], {profiles: {library: {valid: true}}});
  const latest = structuredClone(base);
  latest.profiles.library = {invalid: true};
  let serialized = JSON.stringify(latest);
  let writes = 0;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { writes++; serialized = value; },
  };
  const local = structuredClone(base);
  local.prefs.exploration = 0.8;

  await assert.rejects(writeModelRevision({storage, key: 'model', base, local,
    writerId: 'tab-a', validateProfile: profile => {
      if (profile.invalid) throw new Error('invalid profile');
      return profile;
    }}), /invalid profile/);

  assert.equal(writes, 0);
  assert.equal(serialized, JSON.stringify(latest));
});

test('model mutations reject invalid profiles before touching storage', async () => {
  const initial = model([], {profiles: {library: {valid: true}}});
  let serialized = JSON.stringify(initial);
  let writes = 0;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { writes++; serialized = value; },
  };

  await assert.rejects(mutateModelRevision({storage, key: 'model', knownModel: initial,
    writerId: 'tab-a', validateProfile: profile => {
      if (profile.invalid) throw new Error('invalid profile');
      return profile;
    }, mutate(current) {
      current.profiles.library = {invalid: true};
      return {model: current, commit: true};
    }}), /invalid profile/);

  assert.equal(writes, 0);
  assert.equal(serialized, JSON.stringify(initial));
});

test('successive queued writes preserve fields learned from another tab on the first acknowledgement', async () => {
  const initial = model([cast('shared')]);
  const first = {...initial, locks: ['hair']};
  const second = {...initial, locks: ['hair', 'face']};
  const concurrent = {...initial, locks: ['pose'], prefs: {exploration: .75}};
  let latest = concurrent;
  const writer = createModelRevisionWriter(initial, async (base, desired) => {
    latest = mergeModelChanges(base, desired, latest);
    return latest;
  });
  await writer.write(initial, first);
  const saved = await writer.write(first, second);
  assert.deepEqual(saved.locks, ['pose', 'hair', 'face']);
  assert.equal(saved.prefs.exploration, .75);
});
test('stale tab mutations merge distinct history records and profile revisions per record', () => {
  const shared = model([cast('shared')], {profiles: {library: {version: 1}}});
  const tabA = structuredClone(shared);
  tabA.history.push(cast('from-a', 2));
  tabA.current = tabA.history.at(-1);
  tabA.profiles['profile-a'] = {version: 'a'};
  const tabB = structuredClone(shared);
  tabB.history.push(cast('from-b', 3));
  tabB.current = tabB.history.at(-1);
  tabB.profiles['profile-b'] = {version: 'b'};

  const afterA = mergeModelChanges(shared, tabA, shared);
  const afterB = mergeModelChanges(shared, tabB, afterA);
  assert.deepEqual(afterB.history.map(record => record.id), ['shared', 'from-a', 'from-b']);
  assert.deepEqual(Object.keys(afterB.profiles).sort(), ['library', 'profile-a', 'profile-b']);
  assert.equal(afterB.current.id, 'from-b');
});

test('prompt deletion tombstone blocks stale edits and remains effective after a reload', async () => {
  const deleted = cast('deleted-prompt');
  const deletedAt = Date.now();
  const base = model([deleted], {storageRevision: 4, storageWriter: 'old-tab'});
  const stale = structuredClone(base);
  stale.history[0].edits = {en: 'late edit from old tab'};
  stale.current.edits = {en: 'late edit from old tab'};
  const latest = model([], {current: deleted, promptHistoryDeletions: {
    [deleted.id]: {deletedAt, restoredAt: 0},
  }, storageRevision: 5, storageWriter: 'delete-tab'});
  let serialized = JSON.stringify(latest);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};

  const saved = await writeModelRevision({storage, key: 'history', base, local: stale, writerId: 'old-tab'});

  assert.deepEqual(saved.history, []);
  assert.equal(saved.current.id, deleted.id);
  assert.equal(saved.current.edits.en, 'late edit from old tab');
  assert.deepEqual(readStoredModel(storage, 'history').history, []);

  const legacyWrite = JSON.stringify({...latest, history: [deleted]});
  assert.deepEqual(readStoredModel({getItem: () => legacyWrite}, 'history').history, []);
});

test('stale prompt edits cannot reinsert a marked ID while a genuinely new ID is kept', async () => {
  const deleted = cast('deleted-prompt');
  const fresh = cast('new-prompt', 2);
  const base = model([deleted]);
  const local = structuredClone(base);
  local.history[0].edits = {en: 'late edit from old tab'};
  local.history.push(fresh);
  local.current = fresh;
  const latest = model([], {promptHistoryDeletions: {
    [deleted.id]: {deletedAt: Date.now(), restoredAt: 0},
  }});
  let serialized = JSON.stringify(latest);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};

  const merged = await writeModelRevision({storage, key: 'history', base, local, writerId: 'old-tab'});

  assert.deepEqual(merged.history.map(record => record.id), [fresh.id]);
  assert.equal(merged.current.id, fresh.id);
  assert.deepEqual(JSON.parse(serialized).history.map(record => record.id), [fresh.id]);
});

test('same-revision history collision cannot union a tombstoned prompt back in', () => {
  const deleted = cast('collision-prompt');
  const deletedAt = Date.now();
  const stale = model([deleted], {storageRevision: 8, storageWriter: 'stale-tab'});
  const removed = model([], {promptHistoryDeletions: {
    [deleted.id]: {deletedAt, restoredAt: 0},
  }, storageRevision: 8, storageWriter: 'delete-tab'});

  const merged = mergeCommittedModels(removed, stale, {combineConcurrent: true});

  assert.deepEqual(merged.history, []);
  assert.equal(merged.promptHistoryDeletions[deleted.id].deletedAt, deletedAt);
});

test('an imported prompt restoration survives a queued stale deletion marker', () => {
  const restored = cast('imported-prompt');
  const deletedAt = Date.now();
  const deleted = model([], {promptHistoryDeletions: {
    [restored.id]: {deletedAt, restoredAt: 0},
  }});
  const imported = model([restored], {promptHistoryDeletions: {
    [restored.id]: {deletedAt, restoredAt: deletedAt + 1},
  }});

  const merged = mergeModelChanges(deleted, imported, deleted);

  assert.deepEqual(merged.history.map(record => record.id), [restored.id]);
  assert.equal(merged.promptHistoryDeletions[restored.id].restoredAt, deletedAt + 1);
});

test('a storage event with an older revision cannot replace current deletion markers', () => {
  const deleted = cast('storage-event-prompt');
  const deletedAt = Date.now();
  const latest = model([], {promptHistoryDeletions: {
    [deleted.id]: {deletedAt, restoredAt: 0},
  }, storageRevision: 6, storageWriter: 'delete-tab'});
  const incoming = model([deleted], {storageRevision: 5, storageWriter: 'stale-tab'});

  const received = mergeCommittedModels(latest, incoming);

  assert.deepEqual(received.history, []);
  assert.equal(received.promptHistoryDeletions[deleted.id].deletedAt, deletedAt);
});

test('prompt deletion markers expire after 90 days', () => {
  const now = 20_000_000_000;
  const expired = now - modelDeletionMarkerMaxAgeMs - 1;
  const recent = now - modelDeletionMarkerMaxAgeMs;
  const modelWithMarkers = model([], {promptHistoryDeletions: {
    old: {deletedAt: expired, restoredAt: 0},
    restored: {deletedAt: expired, restoredAt: recent},
    active: {deletedAt: recent, restoredAt: 0},
  },
  });

  const compacted = compactModelDeletionMarkers(modelWithMarkers, now);

  assert.equal(Object.hasOwn(compacted.promptHistoryDeletions, 'old'), false);
  assert.deepEqual(compacted.promptHistoryDeletions.restored, {restoredAt: recent});
  assert.equal(compacted.promptHistoryDeletions.active.deletedAt, recent);
});

test('prompt deletion markers keep newest 2,000 entries', () => {
  const now = 20_000_000_000;
  const promptHistoryDeletions = Object.fromEntries(Array.from({length: modelDeletionMarkerLimit + 1}, (_, index) => [
    `prompt-${index}`, {deletedAt: now - 2001 + index, restoredAt: 0},
  ]));

  const compacted = compactModelDeletionMarkers(model([], {promptHistoryDeletions}), now);

  assert.equal(Object.keys(compacted.promptHistoryDeletions).length, modelDeletionMarkerLimit);
  assert.equal(Object.hasOwn(compacted.promptHistoryDeletions, 'prompt-0'), false);
  assert.equal(Object.hasOwn(compacted.promptHistoryDeletions, 'prompt-1'), true);
});

test('model revision writes persist the bounded prompt deletion marker map', async () => {
  const now = Date.now();
  const promptHistoryDeletions = Object.fromEntries(Array.from({length: modelDeletionMarkerLimit + 1}, (_, index) => [
    `prompt-${index}`, {deletedAt: now - 2001 + index, restoredAt: 0},
  ]));
  const base = model([], {promptHistoryDeletions});
  let serialized = JSON.stringify(base);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};

  const saved = await writeModelRevision({storage, key: 'history', base,
    local: {...base, prefs: {...base.prefs, exploration: .8}}, writerId: 'tab-a'});

  assert.equal(Object.keys(saved.promptHistoryDeletions).length, modelDeletionMarkerLimit);
  assert.equal(JSON.parse(serialized).promptHistoryDeletions['prompt-0'], undefined);
});

test('revision writes compact markers added after the merge before setItem', async () => {
  const now = Date.now();
  const promptHistoryDeletions = Object.fromEntries(Array.from({length: modelDeletionMarkerLimit}, (_, index) => [
    `prompt-${index}`, {deletedAt: now - modelDeletionMarkerLimit + index, restoredAt: 0},
  ]));
  const base = model([], {promptHistoryDeletions});
  let serialized = JSON.stringify(base);
  let markersAtWrite;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => {
      serialized = value;
      markersAtWrite = Object.keys(JSON.parse(value).promptHistoryDeletions ?? {}).length;
    },
  };

  await writeModelRevision({storage, key: 'history', base,
    local: {...base, prefs: {...base.prefs, exploration: .8}}, writerId: 'tab-a',
    afterMerge(merged) {
      return {promptHistoryDeletions: {...merged.promptHistoryDeletions,
        newest: {deletedAt: now, restoredAt: 0}}};
    }});

  assert.equal(markersAtWrite, modelDeletionMarkerLimit);
  assert.equal(JSON.parse(serialized).promptHistoryDeletions.newest.deletedAt, now);
  assert.equal(JSON.parse(serialized).promptHistoryDeletions['prompt-0'], undefined);
});

test('transaction writes compact markers added by the mutation before setItem', async () => {
  const now = Date.now();
  const base = model([]);
  let serialized = JSON.stringify(base);
  let markersAtWrite;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => {
      serialized = value;
      markersAtWrite = Object.keys(JSON.parse(value).promptHistoryDeletions ?? {}).length;
    },
  };

  const result = await mutateModelRevision({storage, key: 'history', knownModel: base, writerId: 'tab-a',
    mutate(current) {
      current.promptHistoryDeletions = Object.fromEntries(Array.from({length: modelDeletionMarkerLimit + 1},
        (_, index) => [`prompt-${index}`, {deletedAt: now - modelDeletionMarkerLimit + index, restoredAt: 0}]));
      return {model: current};
    }});

  assert.equal(result.committed, true);
  assert.equal(markersAtWrite, modelDeletionMarkerLimit);
  assert.equal(Object.keys(JSON.parse(serialized).promptHistoryDeletions).length, modelDeletionMarkerLimit);
  assert.equal(JSON.parse(serialized).promptHistoryDeletions['prompt-0'], undefined);
});

test('an empty deletion marker map preserves malformed history without filtering', async () => {
  const rated = cast('rated-prompt');
  const damaged = model([null, rated], {current: rated, promptHistoryDeletions: {},
    storageRevision: 4, storageWriter: 'new-tab'});
  let serialized = JSON.stringify(damaged);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};

  assert.deepEqual(readStoredModel(storage, 'history'), damaged);

  const staleBase = model([], {storageRevision: 3, storageWriter: 'old-tab'});
  const staleLocal = {...staleBase, prefs: {...staleBase.prefs, exploration: .8}};
  await assert.rejects(writeModelRevision({storage, key: 'history', base: staleBase, local: staleLocal,
    writerId: 'old-tab'}));
  assert.equal(serialized, JSON.stringify(damaged));
});

test('marker filtering retains malformed rows and removes only active tombstoned IDs', () => {
  const deleted = cast('deleted-row');
  const retained = cast('retained-row', 2);
  const now = Date.now();
  const saved = model([null, deleted, retained], {current: retained, promptHistoryDeletions: {
    [deleted.id]: {deletedAt: now, restoredAt: 0},
  }});
  const stored = {getItem: () => JSON.stringify(saved)};

  assert.deepEqual(readStoredModel(stored, 'history').history, [null, retained]);
});

test('marked merges preserve malformed rows without crashing when current is also in history', () => {
  const deleted = cast('deleted-in-merge');
  const retained = cast('retained-in-merge', 2);
  const now = Date.now();
  const base = model([null, deleted, retained], {current: retained, storageRevision: 3, storageWriter: 'old-tab'});
  const latest = model([null, deleted, retained], {current: retained, promptHistoryDeletions: {
    [deleted.id]: {deletedAt: now, restoredAt: 0},
  }, storageRevision: 4, storageWriter: 'new-tab'});
  const local = {...structuredClone(base), prefs: {...base.prefs, exploration: .8}};

  const mergedWrite = mergeModelChanges(base, local, latest);
  const mergedEvent = mergeCommittedModels(latest, base, {combineConcurrent: true});

  assert.deepEqual(mergedWrite.history, [null, retained]);
  assert.equal(mergedWrite.current.id, retained.id);
  assert.deepEqual(mergedEvent.history, [null, retained]);
  assert.equal(mergedEvent.current.id, retained.id);
});

test('same cast edits merge with later feedback on design and individual image results', () => {
  const original = cast('same', 1, {selection: {hair: 'short'},
    imageFeedbackByResult: {old: {'0': {rating: '喜欢', note: 'first', time: 10}}}});
  const base = model([original]);
  const local = structuredClone(base);
  local.current.selection.hair = 'long';
  local.history[0].selection.hair = 'long';
  const latest = structuredClone(base);
  latest.history[0].feedbackByTarget = {design: {rating: '喜欢', note: 'design note', time: 12}};
  latest.history[0].imageFeedbackByResult.new = {'1': {rating: '一般', note: 'latest image', time: 14}};
  const merged = mergeModelChanges(base, local, latest);

  assert.equal(merged.history[0].selection.hair, 'long');
  assert.deepEqual(merged.history[0].feedbackByTarget.design,
    {rating: '喜欢', note: 'design note', time: 12});
  assert.deepEqual(Object.keys(merged.history[0].imageFeedbackByResult).sort(), ['new', 'old']);
  assert.equal(merged.history[0].imageFeedbackByResult.new['1'].note, 'latest image');
});

test('rating undo persists its earlier design and image values when no other tab changed them', async () => {
  const castRecord = cast('same', 1, {feedbackByTarget: {
    design: {rating: 'dislike', note: 'design note', time: 200},
  }});
  const imageOwner = cast('image-owner', 1, {imageFeedbackByResult: {
    batch: {'0': {rating: 'dislike', note: 'image note', time: 201}},
  }});
  const base = model([castRecord], {imageRatingOwners: {'image-owner': imageOwner},
    storageRevision: 4, storageWriter: 'local-tab'});
  const local = structuredClone(base);
  const restoredDesign = {rating: 'like', note: 'design note', time: 100};
  const restoredImage = {rating: 'like', note: 'image note', time: 101};
  for (const record of [local.current, local.history[0]]) {
    record.feedbackByTarget.design = restoredDesign;
  }
  local.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['0'] = restoredImage;

  let serialized = JSON.stringify(base);
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { serialized = value; },
  };
  const saved = await writeModelRevision({storage, key: 'history', base, local, writerId: 'local-tab'});
  const stored = readStoredModel(storage, 'history');

  assert.equal(saved.history[0].feedbackByTarget.design.rating, 'like');
  assert.equal(stored.history[0].feedbackByTarget.design.time, 100);
  assert.equal(stored.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['0'].rating, 'like');
  assert.equal(stored.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['0'].time, 101);

  const anotherTab = structuredClone(base);
  const separateRating = {rating: 'neutral', note: '', time: 300};
  anotherTab.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['1'] = separateRating;
  const merged = mergeModelChanges(base, local, anotherTab);
  const imageFeedback = merged.imageRatingOwners['image-owner'].imageFeedbackByResult.batch;
  assert.deepEqual(imageFeedback['0'], restoredImage);
  assert.deepEqual(imageFeedback['1'], separateRating);
});

test('rating timestamps choose the latest value only when another tab changed that rating', () => {
  const castRecord = cast('same', 1, {feedbackByTarget: {
    design: {rating: 'dislike', note: 'design note', time: 200},
  }});
  const imageOwner = cast('image-owner', 1, {imageFeedbackByResult: {
    batch: {'0': {rating: 'dislike', note: 'image note', time: 201}},
  }});
  const base = model([castRecord], {imageRatingOwners: {'image-owner': imageOwner}});
  const local = structuredClone(base);
  local.current.feedbackByTarget.design = {rating: 'like', note: 'design note', time: 100};
  local.history[0].feedbackByTarget.design = local.current.feedbackByTarget.design;
  local.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['0'] = {
    rating: 'like', note: 'image note', time: 101,
  };
  const latest = structuredClone(base);
  latest.current.feedbackByTarget.design = {rating: 'neutral', note: 'design note', time: 300};
  latest.history[0].feedbackByTarget.design = latest.current.feedbackByTarget.design;
  latest.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['0'] = {
    rating: 'neutral', note: 'image note', time: 301,
  };

  const merged = mergeModelChanges(base, local, latest);

  assert.equal(merged.history[0].feedbackByTarget.design.rating, 'neutral');
  assert.equal(merged.imageRatingOwners['image-owner'].imageFeedbackByResult.batch['0'].rating, 'neutral');
});

test('prompt edit text and timestamp merge together when newer same-cast save already exists', () => {
  const base = model([cast('same', 1, {edits: {en: 'base edit'}, editTimes: {en: 100}})]);
  const queued = structuredClone(base);
  queued.current.edits.en = 'queued edit';
  queued.current.editTimes.en = 150;
  queued.history[0].edits.en = 'queued edit';
  queued.history[0].editTimes.en = 150;
  const latest = structuredClone(base);
  latest.current.edits.en = 'newer edit';
  latest.current.editTimes.en = 200;
  latest.history[0].edits.en = 'newer edit';
  latest.history[0].editTimes.en = 200;

  const merged = mergeModelChanges(base, queued, latest);
  assert.equal(merged.current.edits.en, 'newer edit');
  assert.equal(merged.current.editTimes.en, 200);
  assert.equal(merged.history[0].edits.en, 'newer edit');
  assert.equal(merged.history[0].editTimes.en, 200);

  const newerQueued = structuredClone(queued);
  newerQueued.current.edits.en = 'latest local edit';
  newerQueued.current.editTimes.en = 250;
  newerQueued.history[0].edits.en = 'latest local edit';
  newerQueued.history[0].editTimes.en = 250;
  const localWins = mergeModelChanges(base, newerQueued, latest);
  assert.equal(localWins.current.edits.en, 'latest local edit');
  assert.equal(localWins.current.editTimes.en, 250);

  const hostile = structuredClone(queued);
  hostile.current.edits.en = 'invalid future edit';
  hostile.current.editTimes.en = 1e300;
  hostile.history[0].edits.en = 'invalid future edit';
  hostile.history[0].editTimes.en = 1e300;
  const ignoresInvalidTime = mergeModelChanges(base, hostile, latest);
  assert.equal(ignoresInvalidTime.history[0].edits.en, 'newer edit');
  assert.equal(ignoresInvalidTime.history[0].editTimes.en, 200);
});

test('same-revision fallback collision keeps newer prompt edit text with its timestamp', () => {
  const older = model([cast('same', 1, {edits: {en: 'older'}, editTimes: {en: 150}})],
    {storageRevision: 5, storageWriter: 'tab-a'});
  const newer = model([cast('same', 1, {edits: {en: 'newer'}, editTimes: {en: 200}})],
    {storageRevision: 5, storageWriter: 'tab-b'});

  const merged = mergeCommittedModels(older, newer, {combineConcurrent: true});
  assert.equal(merged.history[0].edits.en, 'newer');
  assert.equal(merged.history[0].editTimes.en, 200);
  assert.equal(merged.current.edits.en, 'newer');
  assert.equal(merged.current.editTimes.en, 200);
});

test('same-revision preference collision preserves independent values', async () => {
  const {declined, exploration} = await concurrentLibraryDecision();
  let serialized = JSON.stringify(exploration), writes = 0;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { writes++; serialized = value; },
  };

  const saved = await mutateModelRevision({storage, key: 'history', writerId: 'repair-tab', knownModel: declined,
    mutate: current => ({model: current, commit: false})});

  assert.equal(saved.committed, true);
  assert.equal(saved.model.prefs.exploration, .8);
  assert.equal(saved.model.prefs.declinedLibraryVersion, currentLibraryVersion);
  assert.equal(writes, 1);
});

test('same-revision preference merge keeps independent changes in either input order', async () => {
  const {declined, exploration} = await concurrentLibraryDecision();

  for (const [primary, secondary] of [[declined, exploration], [exploration, declined]]) {
    const merged = mergeCommittedModels(primary, secondary, {combineConcurrent: true});

    assert.equal(merged.prefs.declinedLibraryVersion, currentLibraryVersion);
    assert.equal(merged.prefs.exploration, .8);
  }
});

test('same-revision legacy preference collisions keep primary values and fill missing values', () => {
  const primary = model([], {prefs: {exploration: .8}, storageRevision: 5, storageWriter: 'primary-tab'});
  const secondary = model([], {prefs: {exploration: .5, declinedLibraryVersion: currentLibraryVersion},
    storageRevision: 5, storageWriter: 'secondary-tab'});

  const merged = mergeCommittedModels(primary, secondary, {combineConcurrent: true});

  assert.equal(merged.prefs.exploration, .8);
  assert.equal(merged.prefs.declinedLibraryVersion, currentLibraryVersion);
});

test('skipWrite rejects mutation without repairing or post-processing a collision', async () => {
  const known = model([], {storageRevision: 5, storageWriter: 'known-tab'});
  const latest = model([], {storageRevision: 5, storageWriter: 'latest-tab'});
  let serialized = JSON.stringify(latest), writes = 0, afterMergeCalls = 0;
  const storage = {
    getItem: () => serialized,
    setItem: (_key, value) => { writes++; serialized = value; },
  };

  const result = await mutateModelRevision({storage, key: 'history', writerId: 'local-tab', knownModel: known,
    afterMerge: () => { afterMergeCalls++; return {prefs: {exploration: .9}}; },
    mutate: current => ({model: current, result: 'stale', skipWrite: true})});

  assert.equal(result.result, 'stale');
  assert.equal(result.committed, false);
  assert.deepEqual(result.model, latest);
  assert.equal(writes, 0);
  assert.equal(afterMergeCalls, 0);
  assert.equal(serialized, JSON.stringify(latest));
});

test('untimed legacy prompt edits keep existing three-way deletion behavior', () => {
  const base = model([cast('same', 1, {edits: {en: 'base edit'}})]);
  const local = structuredClone(base);
  delete local.current.edits.en;
  delete local.history[0].edits.en;
  const latest = structuredClone(base);
  latest.current.edits.en = 'other tab edit';
  latest.history[0].edits.en = 'other tab edit';

  const merged = mergeModelChanges(base, local, latest);
  assert.equal(Object.hasOwn(merged.history[0].edits, 'en'), false);
});

test('backup replacement deletes baseline history while retaining a concurrent tab addition', () => {
  const base = model([cast('old-a'), cast('old-b', 2)]);
  const imported = model([cast('replacement')]);
  const latest = model([cast('old-a'), cast('old-b', 2), cast('other-tab', 3)]);
  const merged = mergeModelChanges(base, imported, latest);
  assert.deepEqual(merged.history.map(record => record.id), ['replacement', 'other-tab']);
});

test('a newer retention revision does not resurrect a baseline row omitted by pruning', () => {
  const baseline = model([cast('keep'), cast('pruned', 2)], {storageRevision: 7});
  const latest = model([cast('keep')], {storageRevision: 8});
  const local = structuredClone(baseline);
  local.prefs.exploration = .8;
  const merged = mergeModelChanges(baseline, local, latest);
  assert.deepEqual(merged.history.map(record => record.id), ['keep']);

  const external = mergeCommittedModels(latest, baseline);
  assert.deepEqual(external.history.map(record => record.id), ['keep']);
});

test('changing current cast ID replaces current atomically and same-ID state follows merged history', () => {
  const original = cast('a', 1, {selection: {hair: 'same'}, prompt: {zh: 'A', en: 'A'}});
  const base = model([original]);
  const local = structuredClone(base);
  local.current = cast('b', 2, {selection: {hair: 'same'}, prompt: {zh: 'B', en: 'B'}});
  local.history.push(local.current);
  const latest = structuredClone(base);
  latest.current = cast('c', 3, {selection: {hair: 'same'}, prompt: {zh: 'C', en: 'C'}});
  latest.history.push(latest.current);
  const changedId = mergeModelChanges(base, local, latest);
  assert.deepEqual(changedId.current.prompt, {zh: 'B', en: 'B'});
  assert.equal(changedId.current.selection.hair, 'same');

  const sameBase = model([original]);
  const sameLocal = structuredClone(sameBase);
  sameLocal.current.edits = {en: 'local edit'};
  sameLocal.history[0].edits = {en: 'local edit'};
  const sameLatest = structuredClone(sameBase);
  sameLatest.current.imageFeedbackByResult = {image: {'0': {rating: '喜欢', note: 'Saved', time: 4}}};
  sameLatest.history[0].imageFeedbackByResult = sameLatest.current.imageFeedbackByResult;
  const sameId = mergeModelChanges(sameBase, sameLocal, sameLatest);
  assert.strictEqual(sameId.current, sameId.history[0]);
  assert.equal(sameId.current.edits.en, 'local edit');
  assert.equal(sameId.current.imageFeedbackByResult.image['0'].note, 'Saved');
});

test('surviving records retain their referenced pruned profile and manual material archive', () => {
  const record = cast('newer', 3, {profileId: 'profile-old', selection: {hair: 'manual-old'}});
  const base = model([], {profiles: {'profile-old': {version: 'old'}},
    archivedManualMaterials: {'manual-old': {id: 'manual-old', zh: '短发'}}});
  const local = structuredClone(base);
  delete local.profiles['profile-old'];
  delete local.archivedManualMaterials['manual-old'];
  const latest = model([record], {profiles: {'profile-old': {version: 'old'}},
    archivedManualMaterials: {'manual-old': {id: 'manual-old', zh: '短发'}}});
  delete latest.profiles['profile-old'];
  delete latest.archivedManualMaterials['manual-old'];
  const merged = mergeModelChanges(base, local, latest);
  assert.deepEqual(merged.profiles['profile-old'], {version: 'old'});
  assert.deepEqual(merged.archivedManualMaterials['manual-old'], {id: 'manual-old', zh: '短发'});
});

test('concurrent model merges retain scoped archived materials for each selected slot', () => {
  const hairKey = archivedManualMaterialKey('hair', 'shared-value');
  const expressionKey = archivedManualMaterialKey('expression', 'shared-value');
  const record = cast('scoped-archive', 2, {selection: {hair: 'shared-value', expression: 'shared-value'}});
  const archive = {
    [hairKey]: {id: 'shared-value', zh: '旧发型', en: 'Old hair', archivedFromLibrary: true},
    [expressionKey]: {id: 'shared-value', zh: '明亮', en: 'Bright', archivedFromLibrary: true},
  };
  const base = model([record], {archivedManualMaterials: archive});
  const local = structuredClone(base);
  delete local.archivedManualMaterials[hairKey];
  delete local.archivedManualMaterials[expressionKey];
  const latest = model([record]);

  const merged = mergeModelChanges(base, local, latest);

  assert.equal(merged.archivedManualMaterials[hairKey].en, 'Old hair');
  assert.equal(merged.archivedManualMaterials[expressionKey].en, 'Bright');
});

test('unrelated edits do not restore feedback removed in the latest revision', () => {
  const original = cast('same', 1, {feedbackByTarget: {
    design: {rating: '喜欢', note: 'cleared', time: 2},
    image: {rating: '一般', note: 'kept', time: 3},
  }});
  const base = model([original]);
  const local = structuredClone(base);
  local.current.prompt.en = 'Unrelated prompt edit';
  local.history[0].prompt.en = 'Unrelated prompt edit';
  const latest = structuredClone(base);
  delete latest.history[0].feedbackByTarget.design;
  delete latest.current.feedbackByTarget.design;
  const merged = mergeModelChanges(base, local, latest);
  assert.equal(Object.hasOwn(merged.history[0].feedbackByTarget, 'design'), false);
  assert.equal(merged.history[0].feedbackByTarget.image.note, 'kept');
});

test('stored revisions increment from latest value and lock covers latest read through write', async () => {
  const latest = model([cast('initial', 0), cast('from-a')], {storageRevision: 4, storageWriter: 'a'});
  let serialized = JSON.stringify(latest);
  const storage = {
    getItem(key) { assert.equal(key, 'history'); return serialized; },
    setItem(key, value) { assert.equal(key, 'history'); serialized = value; },
  };
  let lockName, lockOptions, writeInsideLock = false;
  const locks = {async request(name, options, callback) {
    lockName = name;
    lockOptions = options;
    return callback();
  }};
  const base = model([cast('initial', 0)], {storageRevision: 2, storageWriter: 'stale'});
  const local = structuredClone(base);
  local.history.push(cast('from-b', 2));
  const committed = await writeModelRevision({storage, key: 'history', base, local, locks, writerId: 'b'});
  writeInsideLock = serialized === JSON.stringify(committed);

  assert.equal(lockName, 'moonlight-model:history');
  assert.deepEqual(lockOptions, {mode: 'exclusive'});
  assert.equal(writeInsideLock, true);
  assert.equal(committed.storageRevision, 5);
  assert.deepEqual(committed.history.map(record => record.id), ['initial', 'from-a', 'from-b']);
  assert.deepEqual(readStoredModel(storage, 'history'), committed);
});

test('next write repairs same-revision fallback collision before applying local preference edit', async () => {
  const a = model([cast('from-a', 1)], {storageRevision: 9, storageWriter: 'tab-a'});
  const b = model([cast('from-b', 2)], {storageRevision: 9, storageWriter: 'tab-b'});
  const local = structuredClone(a);
  local.prefs.exploration = .83;
  let serialized = JSON.stringify(b);
  const storage = {getItem: () => serialized, setItem: (key, value) => { serialized = value; }};
  const committed = await writeModelRevision({storage, key: 'history', base: a, local, writerId: 'tab-a'});
  assert.deepEqual(committed.history.map(record => record.id), ['from-a', 'from-b']);
  assert.equal(committed.current.id, 'from-b');
  assert.equal(committed.prefs.exploration, .83);
  assert.equal(committed.storageRevision, 10);
});

test('fallback collision applies retention after joining committed history branches', async () => {
  const a = model([cast('older', 1)], {storageRevision: 4, storageWriter: 'tab-a'});
  const b = model([cast('newer', 2)], {storageRevision: 4, storageWriter: 'tab-b'});
  const local = structuredClone(a);
  local.prefs.exploration = .75;
  let serialized = JSON.stringify(b);
  const storage = {getItem: () => serialized, setItem: (key, value) => { serialized = value; }};
  const committed = await writeModelRevision({storage, key: 'history', base: a, local, writerId: 'tab-a',
    afterMerge: state => ({history: state.history.slice(-1)})});
  assert.deepEqual(committed.history.map(record => record.id), ['newer']);
  assert.equal(committed.prefs.exploration, .75);
});

test('latest higher-revision history is trimmed after stale tab adds another cast', async () => {
  const base = model([cast('old', 1), cast('a', 2)], {storageRevision: 8, storageWriter: 'tab-a'});
  const local = structuredClone(base);
  local.history.push(cast('local', 4));
  const latest = model([cast('old', 1), cast('b', 3)], {storageRevision: 9, storageWriter: 'tab-b'});
  let serialized = JSON.stringify(latest);
  const storage = {getItem: () => serialized, setItem: (key, value) => { serialized = value; }};
  const committed = await writeModelRevision({storage, key: 'history', base, local, writerId: 'tab-a',
    afterMerge: state => state.history.length > 2 ? ({history: state.history.slice(-2)}) : {}});
  assert.deepEqual(committed.history.map(record => record.id), ['b', 'local']);
});

test('local changes made during an awaited transaction rebase onto its committed import', () => {
  const initial = model([cast('original', 1)]);
  const committedImport = structuredClone(initial);
  committedImport.history.push(cast('imported', 2));
  const live = structuredClone(initial);
  live.current = cast('local-roll', 3);
  live.history.push(live.current);
  const rebased = mergeModelChanges(initial, live, committedImport);
  assert.deepEqual(rebased.history.map(record => record.id), ['original', 'imported', 'local-roll']);
  assert.equal(rebased.current.id, 'local-roll');
});

test('a delayed write uses known model when stored value is missing or malformed', async () => {
  const base = model([cast('known')], {storageRevision: 5, storageWriter: 'tab-a'});
  const local = structuredClone(base);
  local.prefs.exploration = .9;
  let serialized = 'corrupt';
  const storage = {getItem: () => serialized, setItem: (key, value) => { serialized = value; }};
  const committed = await writeModelRevision({storage, key: 'history', base, local, writerId: 'tab-a'});
  assert.deepEqual(committed.history.map(record => record.id), ['known']);
  assert.equal(committed.prefs.exploration, .9);
});

test('storage-revision fallback retries after a competing write and keeps both records', async () => {
  const base = model([cast('shared', 0)], {storageRevision: 3, storageWriter: 'base'});
  const local = structuredClone(base);
  local.history.push(cast('local', 2));
  let serialized = JSON.stringify(base);
  let firstWrite = true;
  const storage = {
    getItem() { return serialized; },
    setItem(key, value) {
      if (firstWrite) {
        firstWrite = false;
        const competitor = structuredClone(base);
        competitor.history.push(cast('competitor', 1));
        competitor.storageRevision = 4;
        competitor.storageWriter = 'other-tab';
        serialized = JSON.stringify(competitor);
      } else serialized = value;
    },
  };
  const saved = await writeModelRevision({storage, key: 'history', base, local, writerId: 'local-tab'});
  assert.deepEqual(saved.history.map(record => record.id), ['shared', 'competitor', 'local']);
  assert.equal(saved.storageRevision, 5);
  assert.equal(saved.storageWriter, 'local-tab');
});

test('transaction mutation reruns against a competing latest revision before counting duplicate IDs', async () => {
  const base = model([], {storageRevision: 2, storageWriter: 'base'});
  let serialized = JSON.stringify(base), firstWrite = true, mutationCalls = 0;
  const storage = {
    getItem() { return serialized; },
    setItem(key, value) {
      if (firstWrite) {
        firstWrite = false;
        const competitor = model([cast('same-id', 4)], {storageRevision: 3, storageWriter: 'other-tab'});
        serialized = JSON.stringify(competitor);
      } else serialized = value;
    },
  };
  const committed = await mutateModelRevision({storage, key: 'history', writerId: 'import-tab', mutate: latest => {
    mutationCalls++;
    const duplicate = latest.history.some(record => record.id === 'same-id');
    if (!duplicate) latest.history.push(cast('same-id', 1));
    return {model: latest, result: {duplicates: Number(duplicate)}};
  }});
  assert.equal(mutationCalls, 2);
  assert.deepEqual(committed.result, {duplicates: 1});
  assert.deepEqual(committed.model.history.map(record => record.id), ['same-id']);
  assert.equal(committed.model.history[0].time, 4);
  assert.equal(committed.model.storageRevision, 4);
});

test('no-op transaction reads latest state without writing a revision', async () => {
  const latest = model([cast('stored')], {storageRevision: 5, storageWriter: 'other-tab'});
  let writes = 0;
  const storage = {getItem: () => JSON.stringify(latest), setItem() { writes++; }};
  const result = await mutateModelRevision({storage, key: 'history', writerId: 'local-tab',
    mutate: current => ({model: current, result: 0, commit: false})});
  assert.equal(result.committed, false);
  assert.equal(result.model.storageRevision, 5);
  assert.equal(writes, 0);
});

test('no-op transaction still persists repair for a same-revision fallback collision', async () => {
  const a = model([cast('from-a')], {storageRevision: 6, storageWriter: 'tab-a'});
  const b = model([cast('from-b')], {storageRevision: 6, storageWriter: 'tab-b'});
  let serialized = JSON.stringify(b), writes = 0;
  const storage = {getItem: () => serialized, setItem: (key, value) => { writes++; serialized = value; }};
  const result = await mutateModelRevision({storage, key: 'history', writerId: 'tab-a', knownModel: a,
    mutate: current => ({model: current, result: 0, commit: false})});
  assert.equal(result.committed, true);
  assert.deepEqual(result.model.history.map(record => record.id).sort(), ['from-a', 'from-b']);
  assert.equal(result.model.storageRevision, 7);
  assert.equal(writes, 1);
});

test('same-revision storage event pair repairs a collision after latest revision advanced', () => {
  const oldValue = model([cast('from-b', 1)], {storageRevision: 9, storageWriter: 'tab-b'});
  const newValue = model([cast('from-a', 2)], {storageRevision: 9, storageWriter: 'tab-a'});
  const latest = model([cast('from-b', 1), cast('later-b', 3)], {storageRevision: 10, storageWriter: 'tab-b'});
  const branches = mergeCommittedModels(oldValue, newValue, {combineConcurrent: true});
  const repaired = mergeCommittedModels(latest, branches, {combineConcurrent: true});
  assert.deepEqual(repaired.history.map(record => record.id), ['from-b', 'from-a', 'later-b']);
  assert.equal(repaired.current.id, 'later-b');
  assert.equal(repaired.storageRevision, 10);
});

test('tabs union already committed records after a fallback write race', () => {
  const a = model([cast('from-a')], {storageRevision: 8, storageWriter: 'a'});
  const b = model([cast('from-b')], {storageRevision: 8, storageWriter: 'b'});
  const union = mergeCommittedModels(b, a);
  assert.deepEqual(union.history.map(record => record.id).sort(), ['from-a', 'from-b']);
  assert.equal(union.storageWriter, 'b');
  assert.equal(sameStoredModel(union, b), false);
});

test('stored models remain plain JSON with every retained profile available to older readers', async () => {
  const oldProfile = {version: 'older', rows: [{id: 'hair', label: 'Old library'}]};
  const activeProfile = {version: 'active', rows: [{id: 'hair', label: 'Current library'}]};
  const oldCast = cast('old-cast', 1, {profileId: 'older'});
  const base = model([oldCast], {
    profiles: {older: oldProfile, active: activeProfile},
    library: 'active', active: 'active',
    current: cast('current-cast', 2, {profileId: 'active'}),
    storageRevision: 1, storageWriter: 'before',
  });
  const local = structuredClone(base);
  local.prefs.lang = 'ja';
  let serialized = JSON.stringify(base);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};

  const saved = await writeModelRevision({storage, key: 'history', base, local, writerId: 'after'});
  const parsedByOlderCode = JSON.parse(serialized);

  assert.equal(Object.hasOwn(parsedByOlderCode, '__moonlightStorage'), false);
  assert.deepEqual(parsedByOlderCode.profiles, {older: oldProfile, active: activeProfile});
  assert.deepEqual(readStoredModel(storage, 'history'), saved);
});

test('custom serialization runs after revision metadata and keeps history-only pruning sticky', async () => {
  const library = {version: 'active'};
  const archived = {version: 'history-only'};
  const oldCast = cast('old-cast', 1, {profileId: 'archived'});
  const base = model([oldCast], {
    profiles: {active: library, archived}, library: 'active', active: 'active',
    current: cast('current-cast', 2, {profileId: 'active'}),
    storageRevision: 1, storageWriter: 'before',
  });
  const local = structuredClone(base);
  local.prefs.lang = 'ja';
  let serialized = JSON.stringify(base);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};
  let serializerSawFinalRevision = false;

  const saved = await writeModelRevision({storage, key: 'history', base, local, writerId: 'after',
    serialize(value) {
      serializerSawFinalRevision = value.storageRevision === 2 && value.storageWriter === 'after';
      delete value.profiles.archived;
      return JSON.stringify(value);
    }});
  const staleLocal = structuredClone(base);
  staleLocal.prefs.exploration = .8;
  const rebased = mergeModelChanges(base, staleLocal, saved);
  const collision = mergeCommittedModels(saved, base, {combineConcurrent: true});

  assert.equal(serializerSawFinalRevision, true);
  assert.deepEqual(JSON.parse(serialized).profiles, {active: library});
  assert.deepEqual(saved.profiles, {active: library});
  assert.deepEqual(rebased.profiles, {active: library});
  assert.deepEqual(collision.profiles, {active: library});
  assert.equal(rebased.prefs.exploration, .8);
  assert.equal(rebased.history[0].prompt.en, oldCast.prompt.en);
});

test('a stale tab cannot reattach a snapshot to a pruned record first seen in newer storage', () => {
  const archived = {version: 'previous-library'};
  const base = model([], {profiles: {active: {version: 'active'}, archived},
    library: 'active', active: 'active', current: cast('current', 1, {profileId: 'active'}),
    storageRevision: 1, storageWriter: 'old-tab'});
  const newerRecord = cast('newer-record', 2, {profileId: 'archived'});
  const latest = {...base, history: [newerRecord], profiles: {active: base.profiles.active},
    storageRevision: 3, storageWriter: 'other-tab'};

  for (const merged of [mergeModelChanges(base, base, latest), mergeCommittedModels(latest, base)]) {
    assert.deepEqual(merged.history, [newerRecord]);
    assert.ok(!Object.hasOwn(merged.profiles, 'archived'));
  }

  const localRecord = cast('pending-local-record', 3, {profileId: 'archived'});
  const merged = mergeModelChanges(base, {...base, history: [localRecord]}, latest);
  assert.deepEqual(merged.history, [newerRecord, localRecord]);
  assert.deepEqual(merged.profiles.archived, archived);
});

test('transaction mutations use the same plain JSON serializer hook', async () => {
  const oldCast = cast('old-cast', 1, {profileId: 'archived'});
  const base = model([oldCast], {
    profiles: {active: {version: 'active'}, archived: {version: 'old'}},
    library: 'active', active: 'active',
    current: cast('current-cast', 2, {profileId: 'active'}),
    storageRevision: 1, storageWriter: 'before',
  });
  let serialized = JSON.stringify(base);
  const storage = {getItem: () => serialized, setItem: (_key, value) => { serialized = value; }};

  const result = await mutateModelRevision({storage, key: 'history', knownModel: base, writerId: 'after',
    mutate(current) {
      current.prefs.lang = 'en';
      return {model: current, result: true};
    },
    serialize(value) {
      delete value.profiles.archived;
      return JSON.stringify(value);
    }});

  assert.equal(result.result, true);
  assert.deepEqual(JSON.parse(serialized).profiles, {active: {version: 'active'}});
  assert.deepEqual(result.model.profiles, {active: {version: 'active'}});
});

test('failed storage writes reject without replacing the caller stored value', async () => {
  const base = model([cast('saved')], {storageRevision: 3, storageWriter: 'tab-a'});
  const local = structuredClone(base);
  local.history.push(cast('new-work', 2));
  const original = JSON.stringify(base);
  const storage = {
    getItem: () => original,
    setItem() { throw new Error('quota exceeded'); },
  };

  await assert.rejects(writeModelRevision({storage, key: 'history', base, local, writerId: 'tab-a'}), /quota exceeded/);
  assert.equal(storage.getItem('history'), original);
});
