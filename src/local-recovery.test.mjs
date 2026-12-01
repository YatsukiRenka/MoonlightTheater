import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {validate} from './engine/engine.mjs';
import {initializeLibraryModel} from './engine/library-session.mjs';
import {createUnreadableLibraryRecovery, modelStorageKey, readStartupModel, unreadableLibraryKey} from './local-recovery.mjs';
import {writeModelRevision} from './history/model-persistence.mjs';

const official = JSON.parse(readFileSync(new URL('../library/official.json', import.meta.url), 'utf8'));

function memoryStorage(initial) {
  const entries = new Map(initial);
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}

test('fallback keeps the original library separately, announces once, and exports and removes it', async context => {
  const unreadable = structuredClone(official);
  unreadable.settings.defaultStyle = 'missing';
  const original = {schemaVersion: 1, library: 'initial', active: 'initial', profiles: {initial: unreadable}, history: []};
  const storage = memoryStorage([[modelStorageKey, JSON.stringify(original)], [unreadableLibraryKey, '{"older":true}']]);
  const recovery = createUnreadableLibraryRecovery(storage);
  const model = initializeLibraryModel(readStartupModel(storage), official, {onUnreadableProfile: recovery.preserve});
  assert.deepEqual(model.profiles[model.library], official);
  assert.deepEqual(JSON.parse(storage.getItem(unreadableLibraryKey)), unreadable);

  const notices = [];
  const notify = message => notices.push(message());
  recovery.notify(notify);
  recovery.notify(notify);
  assert.deepEqual(notices, ['已保存的设计库无法读取，已改用官方设计库。原设计库已另存，可在设计库页面导出。']);

  await writeModelRevision({storage, key: modelStorageKey, base: original, local: model, validateProfile: validate, writerId: 'startup'});
  const reopened = createUnreadableLibraryRecovery(storage);
  initializeLibraryModel(readStartupModel(storage), official, {onUnreadableProfile: reopened.preserve});
  reopened.notify(notify);
  assert.equal(notices.length, 1);

  let blob;
  const downloads = [];
  context.mock.method(URL, 'createObjectURL', value => { blob = value; return 'blob:unreadable-library'; });
  const doc = {createElement: () => ({click() { downloads.push([this.href, this.download]); }})};
  reopened.exportJSON(doc);
  assert.deepEqual(downloads, [['blob:unreadable-library', 'moonlight-theater-unreadable-library.json']]);
  assert.equal(await blob.text(), JSON.stringify(unreadable));
  reopened.remove();
  assert.equal(reopened.read(), null);
  reopened.exportJSON(doc);
  assert.equal(downloads.length, 1);
  validate(readStartupModel(storage).profiles[model.library]);
});

test('a storage failure cannot overwrite the original model before its recovery copy is saved', () => {
  const storage = memoryStorage([[modelStorageKey, 'original model']]);
  const setItem = storage.setItem;
  let full = true;
  storage.setItem = (key, value) => {
    if (key === unreadableLibraryKey && full) throw new Error('storage full');
    setItem(key, value);
  };
  const recovery = createUnreadableLibraryRecovery(storage);
  recovery.preserve({damaged: true});
  assert.throws(() => recovery.beforeModelWrite(), /storage full/);
  assert.equal(storage.getItem(modelStorageKey), 'original model');
  assert.equal(recovery.read(), null);

  full = false;
  assert.equal(recovery.beforeModelWrite(), true);
  assert.equal(recovery.beforeModelWrite(), false);
  assert.equal(recovery.read(), '{"damaged":true}');
});
