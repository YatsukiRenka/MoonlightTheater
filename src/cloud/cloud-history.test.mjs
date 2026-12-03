import assert from 'node:assert/strict';
import test from 'node:test';
import {createCloudHistory, mergeUnmarkedImageHistory} from './cloud-history.mjs';
import {importCloudGalleryKey} from './cloud-image-store.mjs';
import {imageJobResultId} from '../images/image-jobs.mjs';
import {mergeImageHistory, readImageHistory, readImageHistoryRecord} from '../images/image-history.mjs';
import {createFakeIndexedDB} from '../images/image-history.test-support.mjs';

function installNoMarkerDatabase(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: {databases: async () => []},
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
}

function createKeyStorage(initialKey) {
  let key = initialKey;
  return {
    async read() { return key; },
    async write(value) { key = value; },
    async delete() { key = undefined; },
    current() { return key; },
  };
}

function createTestCloudHistory({keyStorage = createKeyStorage(), makeStore} = {}) {
  return createCloudHistory({
    storage: {getItem: () => null, setItem() {}},
    events: new EventTarget(),
    keyStorage,
    makeStore: makeStore ?? (() => ({probePassword: async () => 'empty'})),
  });
}

test('cloud restore reads deletion markers under commit lock and filters them once', async () => {
  const records = [{id: 'hidden'}, {id: 'visible'}];
  let insideLock = false;
  let markerReads = 0;
  let lockRequests = 0;
  let committed;

  const result = await mergeUnmarkedImageHistory(records, {
    async readMarkers() {
      assert.equal(insideLock, true);
      markerReads++;
      return [{id: 'hidden', deletedAt: 10}];
    },
    async mergeHistory(visible) {
      assert.equal(insideLock, true);
      committed = visible;
      return {added: visible.length};
    },
    async withCommitLock(action) {
      lockRequests++;
      insideLock = true;
      try {
        return await action();
      } finally {
        insideLock = false;
      }
    },
  });

  assert.equal(lockRequests, 1);
  assert.equal(markerReads, 1);
  assert.deepEqual(committed.map(record => record.id), ['visible']);
  assert.deepEqual(result, {added: 1});
});

test('cloud restore commits nothing when deletion markers cannot be read', async () => {
  const failure = new Error('marker read failed');
  let commits = 0;

  await assert.rejects(mergeUnmarkedImageHistory([{id: 'record'}], {
    readMarkers: async () => { throw failure; },
    mergeHistory: async () => { commits++; },
    withCommitLock: action => action(),
  }), error => error === failure);

  assert.equal(commits, 0);
});

test('cloud restore includes record again after marker is cleared', async () => {
  let markers = [{id: 'restored'}];
  const committed = [];
  const options = {
    readMarkers: async () => markers,
    mergeHistory: async records => { committed.push(...records); return {added: records.length}; },
    withCommitLock: action => action(),
  };
  const record = {id: 'restored'};

  await mergeUnmarkedImageHistory([record], options);
  markers = [];
  await mergeUnmarkedImageHistory([record], options);

  assert.equal(committed.length, 1);
  assert.ok(committed[0] === record);
});

test('cloud restore matches legacy image-job IDs without rewriting incoming record IDs', async () => {
  const deletedId = imageJobResultId({id: 'deleted-job'});
  const hidden = {id: 'image-job:deleted-job:1', prompt: 'hidden'};
  const visible = {id: 'image-job:visible-job:2', prompt: 'preserve legacy ID'};
  let committed;

  await mergeUnmarkedImageHistory([hidden, visible], {
    readMarkers: async () => [{id: deletedId, deletedAt: 10}],
    mergeHistory: async records => {
      committed = records;
      return {added: records.length};
    },
    withCommitLock: action => action(),
  });

  assert.deepEqual(committed, [visible]);
  assert.equal(committed[0].id, 'image-job:visible-job:2');
});

test('detach preserves the base key and relink restores verified or empty galleries', async () => {
  const results = ['empty', 'verified', 'empty'];
  const history = createTestCloudHistory({makeStore: () => ({probePassword: async () => results.shift()})});

  await history.unlock({}, 'example passphrase', 'example passphrase');
  assert.equal(history.ready, true);
  assert.equal(history.resumable, true);

  history.detach();
  assert.equal(history.ready, false);
  assert.equal(history.resumable, true);
  assert.deepEqual(await history.relink({token: 'renewed'}), {status: 'verified'});
  assert.equal(history.ready, true);

  history.detach();
  assert.deepEqual(await history.relink({token: 'renewed-again'}), {status: 'empty'});
  assert.equal(history.ready, true);
});

test('an invalid relink locks gallery and deletes its remembered base key', async () => {
  const keyStorage = createKeyStorage();
  const results = ['empty', 'invalid'];
  const history = createTestCloudHistory({keyStorage, makeStore: () => ({probePassword: async () => results.shift()})});

  await history.unlock({}, 'example passphrase', 'example passphrase', {remember: true});
  const savedKey = keyStorage.current();
  assert.ok(savedKey, 'successful remember should save a CryptoKey');
  history.detach();

  assert.deepEqual(await history.relink({token: 'other-account'}), {status: 'invalid'});
  assert.equal(history.ready, false);
  assert.equal(history.resumable, false);
  assert.equal(keyStorage.current(), undefined);
});

test('startup restores remembered CryptoKey and lock forgets memory and storage', async () => {
  const keyStorage = createKeyStorage();
  const first = createTestCloudHistory({keyStorage});
  await first.unlock({}, 'example passphrase', 'example passphrase', {remember: true});
  const savedKey = keyStorage.current();
  assert.ok(savedKey);

  const second = createTestCloudHistory({keyStorage});
  assert.equal(await second.restoreRememberedKey(), true);
  assert.equal(second.resumable, true);
  assert.deepEqual(await second.relink({token: 'restored'}), {status: 'empty'});
  assert.equal(second.ready, true);

  assert.equal(await second.lock(), true);
  assert.equal(second.ready, false);
  assert.equal(second.resumable, false);
  assert.equal(keyStorage.current(), undefined);
});

test('a pending remembered-key read survives token detach but not a later lock', async () => {
  let resolveRead;
  const keyStorage = {
    read: () => new Promise(resolve => { resolveRead = resolve; }),
    async write() {},
    async delete() {},
  };
  const history = createTestCloudHistory({keyStorage});
  const pendingRead = history.restoreRememberedKey();
  history.detach();
  const key = await importCloudGalleryKey('stored passphrase');
  resolveRead(key);
  assert.equal(await pendingRead, true);
  assert.equal(history.resumable, true);

  let resolveAgain;
  keyStorage.read = () => new Promise(resolve => { resolveAgain = resolve; });
  const staleRead = history.restoreRememberedKey();
  await Promise.resolve();
  const locking = history.lock();
  resolveAgain(key);
  await locking;
  assert.equal(await staleRead, false);
  assert.equal(history.resumable, false);
});

test('remember toggles persist or remove the kept key and failed writes leave gallery unlocked', async () => {
  const keyStorage = createKeyStorage();
  const history = createTestCloudHistory({keyStorage});
  await history.unlock({}, 'example passphrase', 'example passphrase');
  assert.equal(await history.remember(true), true);
  const savedKey = keyStorage.current();
  assert.ok(savedKey);
  assert.equal(await history.remember(false), true);
  assert.equal(keyStorage.current(), undefined);
  assert.equal(history.ready, true);
  assert.equal(history.resumable, true);

  const failingStorage = {
    async read() { return undefined; },
    async write() { throw new Error('simulated IndexedDB write failure'); },
    async delete() {},
  };
  const failingHistory = createTestCloudHistory({keyStorage: failingStorage});
  const result = await failingHistory.unlock({}, 'example passphrase', 'example passphrase', {remember: true});
  assert.deepEqual(result, {rememberFailed: true});
  assert.equal(failingHistory.ready, true);
  assert.equal(failingHistory.resumable, true);
});

test('manual unlock supersedes a pending relink probe', async () => {
  let probeCount = 0;
  let resolveRelink;
  const history = createTestCloudHistory({makeStore: () => ({probePassword() {
    probeCount++;
    if (probeCount === 2) return new Promise(resolve => { resolveRelink = resolve; });
    return Promise.resolve(probeCount === 1 ? 'empty' : 'verified');
  }})});

  await history.unlock({}, 'first passphrase', 'first passphrase');
  history.detach();
  const relinking = history.relink({token: 'renewed'});
  await history.unlock({}, 'manual passphrase', 'manual passphrase');
  resolveRelink('invalid');

  assert.equal(await relinking, undefined);
  assert.equal(history.ready, true);
  assert.equal(history.resumable, true);
});

test('disabling sync in another tab stops queued uploads before and after making renditions', async t => {
  installNoMarkerDatabase(t);
  let setting = null;
  const events = new EventTarget();
  const storage = {
    getItem: () => setting,
    setItem(key, value) {
      setting = value;
      events.dispatchEvent(Object.assign(new Event('storage'), {key, storageArea: storage}));
    },
  };
  let started;
  const renditionsStarted = new Promise(resolve => { started = resolve; });
  let finish;
  const renditions = new Promise(resolve => { finish = resolve; });
  const sent = [];
  const makeStore = () => ({
    probePassword: async () => 'empty',
    async putBatch(record) { sent.push(record.id); return {manifestId: record.id}; },
  });
  const tabA = createCloudHistory({storage, events, makeStore});
  const tabB = createCloudHistory({storage, events, makeStore, async makeRenditions() {
    started();
    return renditions;
  }});
  await tabA.configure({enabled: true, interval: 15});
  await tabB.unlock({}, 'example passphrase', 'example passphrase');
  const settingsSeen = [];
  tabB.onSettingsChange(() => settingsSeen.push([tabB.enabled, tabB.interval]));
  const queued = tabB.prepareUpload();
  const preparing = queued({id: 'making-renditions', images: [new Blob(['image'])]});
  await renditionsStarted;

  await tabA.configure({enabled: false, interval: 20});
  await assert.rejects(queued({id: 'waiting', images: []}), {code: 'cloud-sync-disabled'});
  await tabA.configure({enabled: true, interval: 20});
  finish({thumbnail: new Blob(['thumbnail'])});
  await assert.rejects(preparing, {code: 'cloud-sync-disabled'});
  await assert.rejects(queued({id: 'old-consent', images: []}), {code: 'cloud-sync-disabled'});
  assert.deepEqual(sent, []);
  assert.deepEqual(settingsSeen, [[false, 20], [true, 20]]);

  const currentUpload = tabB.prepareUpload();
  await tabA.configure({interval: 30});
  await currentUpload({id: 'new-consent', images: []});
  assert.deepEqual(sent, ['new-consent']);
  await Promise.all([tabA.configure({enabled: false}), tabB.configure({interval: 45})]);
  assert.equal(tabB.enabled, false);
  assert.equal(tabB.interval, 45);
});

test('cloud optimization leaves jobs with retryable missing frames local', async t => {
  installNoMarkerDatabase(t);
  const uploaded = [];
  const replaced = [];
  const existingCloud = {version: 1, manifestId: 'manifest', renditions: [{}, {}], imageIndices: [0, 2]};
  const history = createCloudHistory({
    storage: {getItem: () => null, setItem() {}},
    events: new EventTarget(),
    readHistory: async () => [
      {id: 'retryable', images: [new Blob(['frame 1'])], expectedFrameCount: 2},
      {id: 'mixed', images: [new Blob(['thumb']), new Blob(['frame 2'])], imageIndices: [0, 1],
        expectedFrameCount: 2, cloud: existingCloud},
      {id: 'complete', images: [new Blob(['frame 1']), new Blob(['frame 2'])]},
    ],
    readJobStatus: async id => id === 'retryable' ? 'partial' : null,
    replaceHistoryWithCloud: async record => {
      replaced.push(record.id);
      return true;
    },
    makeStore: () => ({
      probePassword: async () => 'empty',
      async getImage() { return new Blob(['verified cloud original']); },
      async putBatch(record) {
        uploaded.push(record.id);
        return {manifestId: record.id};
      },
    }),
    makeRenditions: async image => ({thumbnail: image, preview: image, original: image}),
  });
  await history.unlock({}, 'example passphrase', 'example passphrase');

  const result = await history.optimize(() => {});

  assert.deepEqual(uploaded, ['mixed', 'complete']);
  assert.deepEqual(replaced, ['mixed', 'complete']);
  assert.deepEqual(result, {replaced: 2, skippedGrowing: 1});
});

test('mixed History batches download cloud-backed frames by their mapped rendition slot', async () => {
  const requested = [];
  const history = createCloudHistory({
    storage: {getItem: () => null, setItem() {}},
    events: new EventTarget(),
    makeStore: () => ({
      probePassword: async () => 'empty',
      async getImage(cloud, slot, tier) {
        requested.push([cloud.manifestId, slot, tier]);
        return new Blob(['cloud frame ' + slot]);
      },
    }),
  });
  await history.unlock({}, 'example passphrase', 'example passphrase');
  const record = {
    id: 'mixed',
    images: [new Blob(['thumbnail 0']), new Blob(['local original 1']), new Blob(['thumbnail 2'])],
    imageIndices: [0, 1, 2],
    cloud: {version: 1, manifestId: 'manifest', renditions: [{}, {}], imageIndices: [0, 2]},
  };

  const first = await history.image(record, 0, 'original');
  const middle = await history.image(record, 1, 'original');
  const last = await history.image(record, 2, 'preview');

  assert.deepEqual(requested, [['manifest', 0, 'original'], ['manifest', 1, 'preview']]);
  assert.equal(await first.text(), 'cloud frame 0');
  assert.equal(await middle.text(), 'local original 1');
  assert.equal(await last.text(), 'cloud frame 1');
});

const cachedThumbnail = new Blob(['thumb'], {type: 'image/webp'});
const cachedPreview = new Blob(['full preview'], {type: 'image/webp'});

function galleryBatch(id, time, imageIndices, preview = cachedPreview) {
  const renditions = imageIndices.map(index => ({
    thumbnail: `${id}-thumbnail-${index}`,
    preview: `${id}-preview-${index}`,
    original: `${id}-original-${index}`,
    details: {
      thumbnail: {bytes: cachedThumbnail.size, mime: cachedThumbnail.type, digest: 'a'.repeat(64)},
      preview: {bytes: preview.size, mime: preview.type, digest: 'b'.repeat(64)},
    },
  }));
  return {id, time, imageIndices, cloud: {version: 1, batchId: id, manifestId: id, imageIndices, renditions}};
}

async function galleryForRestore(t, {imageCount, imageBytes, local, remote, getImage}) {
  createFakeIndexedDB(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: () => JSON.stringify({imageCount, imageUnit: 'MB', imageCapacity: imageBytes / 1_000_000}),
  }});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  await mergeImageHistory(local, {imageCount, imageBytes});
  const history = createTestCloudHistory({makeStore: () => ({
    probePassword: async () => 'empty',
    listBatches: async ({limit}) => ({records: remote.slice(0, limit), skipped: 0}),
    getImage,
  })});
  await history.unlock({}, 'example passphrase', 'example passphrase');
  return history;
}

test('cloud transfer keeps the preview and uploads all three renditions', async t => {
  installNoMarkerDatabase(t);
  const settings = new Map();
  const original = new Blob(['full size original'], {type: 'image/png'});
  const record = {id: 'new-upload', images: [original], imageIndices: [0], time: 1};
  const cloud = galleryBatch(record.id, record.time, record.imageIndices).cloud;
  const tiers = {thumbnail: cachedThumbnail, preview: cachedPreview, original};
  const uploads = [];
  const history = createCloudHistory({
    storage: {getItem: key => settings.get(key), setItem: (key, value) => settings.set(key, value)},
    events: new EventTarget(),
    makeRenditions: async () => tiers,
    makeStore: () => ({
      probePassword: async () => 'empty',
      async putBatch(batch, renditions) {
        uploads.push(batch.id);
        const [image] = renditions;
        for (const tier of Object.keys(tiers)) assert.ok(image[tier] === tiers[tier], `upload preserves the ${tier} blob`);
        return cloud;
      },
    }),
  });
  await history.configure({enabled: true});
  await history.unlock({}, 'example passphrase', 'example passphrase');

  const cached = await history.prepareUpload()(record);

  assert.deepEqual(uploads, [record.id]);
  assert.ok(cached.images[0] === cachedPreview, 'transfer keeps the preview blob');
});

test('cloud sync upgrades thumbnail frames, skips local previews, and keeps a thumbnail after a failed download', async t => {
  const batch = galleryBatch('cached-batch', 1, [0, 1, 2, 3]);
  const local = {...batch, imageIndices: [0, 1, 2], images: [cachedThumbnail, cachedPreview, cachedThumbnail]};
  const requests = [];
  const history = await galleryForRestore(t, {
    imageCount: 1, imageBytes: cachedPreview.size * 4, local: [local], remote: [batch],
    async getImage(_cloud, slot, tier) {
      requests.push([slot, tier]);
      if (slot === 2) throw new Error('preview unavailable');
      return cachedPreview;
    },
  });

  const result = await history.restore(() => {});

  assert.equal(result.added, 1);
  assert.equal(result.upgraded, 1);
  assert.equal(result.unavailable, 1);
  assert.equal(result.limited, false);
  assert.deepEqual(requests.sort(), [[0, 'preview'], [2, 'preview'], [3, 'preview']]);
  const saved = await readImageHistoryRecord(batch.id);
  assert.deepEqual(saved.imageIndices, [0, 1, 2, 3]);
  const contents = await Promise.all(saved.images.map(image => image.text()));
  assert.deepEqual(contents, ['full preview', 'full preview', 'thumb', 'full preview']);
});

test('cloud sync keeps a thumbnail when its preview would exceed the byte limit', async t => {
  const batch = galleryBatch('cached-batch', 1, [3]);
  const original = new Blob(['local original'], {type: 'image/png'});
  const local = {...batch, imageIndices: [0, 3], images: [original, cachedThumbnail]};
  const getImage = t.mock.fn(async () => cachedPreview);
  const history = await galleryForRestore(t, {
    imageCount: 1, imageBytes: original.size + cachedPreview.size - 1,
    local: [local], remote: [], getImage,
  });

  const result = await history.restore(() => {});

  assert.equal(result.upgraded, 0);
  assert.equal(result.limited, true);
  assert.equal(result.unavailable, 0);
  assert.equal(getImage.mock.callCount(), 0);
  const saved = await readImageHistoryRecord(batch.id);
  assert.equal(await saved.images[0].text(), 'local original');
  assert.equal(await saved.images[1].text(), 'thumb');
});

test('cloud sync uses the free batch slot for a fitting preview after an oversized batch', async t => {
  const largePreview = new Blob(['this preview is too large'], {type: 'image/webp'});
  const newest = galleryBatch('newest', 3, [0], largePreview);
  const older = galleryBatch('older', 2, [0]);
  const original = new Blob(['local original'], {type: 'image/png'});
  const requests = [];
  const history = await galleryForRestore(t, {
    imageCount: 2, imageBytes: original.size + cachedPreview.size,
    local: [{id: 'original', time: 1, images: [original]}],
    remote: [newest, older],
    async getImage(cloud, slot, tier) {
      requests.push([cloud.batchId, slot, tier]);
      return cachedPreview;
    },
  });

  const result = await history.restore(() => {});

  assert.equal(result.added, 1);
  assert.equal(result.limited, true);
  assert.deepEqual(requests, [['older', 0, 'preview']]);
  assert.deepEqual((await readImageHistory()).map(record => record.id), ['older', 'original']);
});
