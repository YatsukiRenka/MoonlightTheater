import assert from 'node:assert/strict';
import test from 'node:test';
import {createCloudHistory, mergeUnmarkedImageHistory} from './cloud-history.mjs';
import {imageJobResultId} from '../images/image-jobs.mjs';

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
