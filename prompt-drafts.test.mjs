import assert from 'node:assert/strict';
import test from 'node:test';
import {applyPromptDrafts, createPromptDrafts} from './prompt-drafts.mjs';

function clock() {
  let now = 0;
  const callbacks = new Map();
  return {
    schedule(callback, delay) {
      callbacks.set(callback, now + delay);
      return callback;
    },
    cancel(callback) { callbacks.delete(callback); },
    tick(elapsed) {
      now += elapsed;
      for (const [callback, deadline] of callbacks) if (deadline <= now) callback();
    },
    get active() { return callbacks.size; },
  };
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
    key: index => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
}

test('typing saves the latest draft at most once per 500 ms for each cast and language', () => {
  const timer = clock();
  const writes = [];
  const drafts = createPromptDrafts(value => { writes.push(value); return true; }, timer);
  assert.equal(timer.active, 0);
  drafts.set('first', 'en', 'a');
  timer.tick(200);
  drafts.set('first', 'en', 'an');
  drafts.set('other', 'en', 'other draft');
  timer.tick(299);
  drafts.set('first', 'en', 'an edit');
  assert.equal(writes.length, 0);
  timer.tick(1);
  assert.deepEqual(writes[0].map(({castId, language, value}) => ({castId, language, value})), [
    {castId: 'first', language: 'en', value: 'an edit'},
  ]);
  drafts.set('first', 'en', 'new edit');
  drafts.set('first', 'ja', '手動の編集');
  timer.tick(200);
  assert.deepEqual(writes[1].map(({castId, language, value}) => ({castId, language, value})), [
    {castId: 'other', language: 'en', value: 'other draft'},
  ]);
  timer.tick(300);
  assert.deepEqual(writes.slice(2).map(batch => batch.map(({castId, language, value}) => ({castId, language, value}))), [
    [{castId: 'first', language: 'en', value: 'new edit'}],
    [{castId: 'first', language: 'ja', value: '手動の編集'}],
  ]);
  assert.equal(timer.active, 0);
});

test('flush commits immediately with no trailing timer and drafts never change another locale', () => {
  const timer = clock();
  const first = {id: 'first', edits: {}};
  const drafts = createPromptDrafts(changes => {
    for (const {language, value} of changes) first.edits[language] = value;
    return true;
  }, timer);
  drafts.set(first.id, 'en', 'English edit');
  assert.equal(drafts.text(first, 'en', 'Original English'), 'English edit');
  assert.equal(drafts.text(first, 'ja', '日本語の文'), '日本語の文');
  drafts.flush();
  assert.equal(first.edits.en, 'English edit');
  assert.equal(drafts.text(first, 'ja', '日本語の文'), '日本語の文');
  drafts.set(first.id, 'ja', '');
  assert.equal(drafts.text(first, 'ja', '日本語の文'), '');
  drafts.flush();
  assert.equal(first.edits.ja, '');
  assert.equal(timer.active, 0);
});

test('applying a draft updates current and retained history together, but skips a newer stored edit', () => {
  const current = {id: 'cast', time: 1, edits: {en: 'Older current'}, editTimes: {en: 10}};
  const history = {id: 'cast', time: 1, edits: {en: 'Older history'}, editTimes: {en: 10}};
  const model = {current, history: [history]};
  const draft = {castId: 'cast', language: 'en', value: 'Recovered edit', updatedAt: 11};

  assert.equal(applyPromptDrafts(model, [draft]), true);
  assert.equal(current.edits.en, 'Recovered edit');
  assert.equal(history.edits.en, 'Recovered edit');
  assert.equal(current.editTimes.en, 11);
  assert.equal(history.editTimes.en, 11);

  assert.equal(applyPromptDrafts(model, [{...draft, value: 'Stale edit', updatedAt: 10}]), false);
  assert.equal(current.edits.en, 'Recovered edit');
  assert.equal(history.edits.en, 'Recovered edit');

  const snapshotModel = {current: {id: 'snapshot', time: 1, edits: {}},
    history: [{id: 'snapshot', time: 1, edits: {}}]};
  const drafts = createPromptDrafts(changes => {
    applyPromptDrafts(snapshotModel, changes);
    return new Promise(() => {});
  }, {storage: memoryStorage(), now: () => 20});
  drafts.set('snapshot', 'en', 'Visible before save settles');
  drafts.flush();
  assert.equal(snapshotModel.current.edits.en, 'Visible before save settles');
  assert.equal(snapshotModel.history[0].edits.en, 'Visible before save settles');
  snapshotModel.current.edits.en = 'Newer tab edit';
  snapshotModel.current.editTimes.en = 22;
  snapshotModel.history[0].edits.en = 'Newer tab edit';
  snapshotModel.history[0].editTimes.en = 22;
  assert.equal(drafts.text(snapshotModel.current, 'en', 'Generated'), 'Newer tab edit');

  const clockSkewed = {current: {id: 'future', time: 1000, edits: {}}, history: []};
  const skewedDrafts = createPromptDrafts(changes => {
    applyPromptDrafts(clockSkewed, changes);
    return true;
  }, {storage: memoryStorage(), now: () => 100});
  skewedDrafts.set('future', 'en', 'New local edit', clockSkewed.current.time);
  skewedDrafts.flush();
  assert.equal(clockSkewed.current.editTimes.en, 1001);
  assert.equal(clockSkewed.current.edits.en, 'New local edit');
});

test('a prompt draft edits the current cast without reattaching its deleted history row', () => {
  const current = {id: 'deleted', generated: true, time: 1, edits: {en: 'Before'}, editTimes: {en: 10}};
  const staleRow = structuredClone(current);
  const model = {current, history: [staleRow], promptHistoryDeletions: {
    deleted: {deletedAt: Date.now(), restoredAt: 0},
  }};

  assert.equal(applyPromptDrafts(model, [{castId: 'deleted', language: 'en', value: 'After', updatedAt: 20}]), true);

  assert.equal(model.current.edits.en, 'After');
  assert.deepEqual(model.history, []);
});

test('durable checkpoints keep one latest entry per cast and language and clear after save', async () => {
  const timer = clock();
  const storage = memoryStorage();
  let now = 100;
  const drafts = createPromptDrafts(() => new Promise(() => {}), {...timer, storage, now: () => now++});
  drafts.set('cast', 'en', 'first edit');
  drafts.set('cast', 'en', 'latest edit');
  drafts.set('cast', 'ja', '日本語の編集');
  drafts.set('other', 'zh', '另一个角色');
  drafts.flush();
  assert.equal(storage.length, 3);
  const savedCheckpoints = [];
  for (let index = 0; index < storage.length; index++) {
    savedCheckpoints.push(JSON.parse(storage.getItem(storage.key(index))));
  }
  assert.deepEqual(savedCheckpoints.map(({castId, language, value}) => [castId, language, value]).sort(), [
    ['cast', 'en', 'latest edit'], ['cast', 'ja', '日本語の編集'], ['other', 'zh', '另一个角色'],
  ]);

  const storedTimestamps = new Map(savedCheckpoints.map(draft => [`${draft.castId}:${draft.language}`, draft.updatedAt]));
  storedTimestamps.set('cast:en', storedTimestamps.get('cast:en') - 1);
  storedTimestamps.set('cast:ja', storedTimestamps.get('cast:ja'));
  storedTimestamps.set('other:zh', storedTimestamps.get('other:zh') + 1);
  assert.equal(timer.active, 0);
  const recovered = [];
  const next = createPromptDrafts(async changes => { recovered.push(...changes); return true; }, {storage});
  next.recover((castId, language) => storedTimestamps.get(`${castId}:${language}`) ?? 0);
  assert.deepEqual(recovered.map(({castId, language, value}) => [castId, language, value]), [['cast', 'en', 'latest edit']]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(storage.length, 0);
});

test('pagehide checkpoints pending text before an asynchronous save finishes', () => {
  const timer = clock();
  const storage = memoryStorage();
  let now = 1000;
  const drafts = createPromptDrafts(() => new Promise(() => {}), {...timer, storage, now: () => now++});
  drafts.set('cast', 'en', 'typed right before navigation');
  drafts.pagehide();
  assert.equal(timer.active, 0);
  assert.equal(storage.length, 1);
  const saved = JSON.parse(storage.getItem(storage.key(0)));
  assert.equal(saved.castId, 'cast');
  assert.equal(saved.language, 'en');
  assert.equal(saved.value, 'typed right before navigation');
  assert.equal(Number.isFinite(saved.updatedAt), true);
});
