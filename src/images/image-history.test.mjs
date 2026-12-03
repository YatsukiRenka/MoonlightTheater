import assert from 'node:assert/strict';
import test from 'node:test';
import {ImageJobQueue, imageJobResultId, migrateImageJobResultId} from './image-jobs.mjs';
import {createCloudHistory} from '../cloud/cloud-history.mjs';
import {createImageJobHistorySaver} from './images.mjs';
import {deleteImageHistoryRecord, historyRecord, imageHistoryCloudFrame, imageHistoryIsCloudCache,
  mergeCloudImageHistory, mergeImageHistory, pruneImageHistory, readImageHistoryRecord, releaseStagedCloudImageHistory,
  readImageHistoryDeletionSnapshot, replaceImageHistoryCloudCaches, replaceImageHistoryWithCloud, retainImageHistory, saveImageJobHistory,
  stageCloudImageHistory} from './image-history.mjs';
import {withWriteLock} from '../history/storage-locks.mjs';
import {readImageHistoryMarkers} from './image-storage.mjs';
import {createFakeIndexedDB} from './image-history.test-support.mjs';

const cloud = {version: 1, manifestId: 'manifest', renditions: [{}]};
const limits = {imageCount: 2, imageBytes: 10};

function record(id, size, time, metadata = {}) {
  return {id, size, time, ...metadata};
}

test('image history keeps cast owner and sparse original image indices', () => {
  const owner = historyRecord({id: 'image-job', castNo: 'A42·2', castId: 'cast-snapshot', castSnapshot: {
    id: 'cast-snapshot', seed: 'A42', time: 5, selection: {hair: 'braid'},
  }, imageIndices: [0, 2],
    images: [new Blob(['first']), new Blob(['third'])]});
  assert.equal(owner.castNo, 'A42·2');
  assert.equal(owner.castId, 'cast-snapshot');
  assert.equal(owner.castSnapshot.seed, 'A42');
  assert.deepEqual(owner.castSnapshot.selection, {hair: 'braid'});
  assert.deepEqual(owner.imageIndices, [0, 2]);

  const old = historyRecord({id: 'old-image-job', images: [new Blob(['legacy'])]});
  assert.equal(Object.hasOwn(old, 'castNo'), false);
  assert.equal(Object.hasOwn(old, 'castId'), false);
  assert.equal(Object.hasOwn(old, 'imageIndices'), false);
});

test('image history preserves valid processing metadata and drops invalid values', () => {
  const processing = {kind: 'denoise', preset: 'recommended', ratio: 0.6, lambda: 0.001,
    source: {id: 'source-record', frameIndex: 2}};
  const saved = historyRecord({id: 'denoise-result', images: [new Blob(['result'])], processing});
  assert.deepEqual(saved.processing, processing);

  const invalid = [
    {...processing, kind: 'upscale'},
    {...processing, preset: 'unknown'},
    {...processing, ratio: 0.29},
    {...processing, ratio: 1.01},
    {...processing, ratio: Number.NaN},
    {...processing, lambda: -0.001},
    {...processing, lambda: 0.0051},
    {...processing, lambda: Number.POSITIVE_INFINITY},
    {...processing, source: {id: 1, frameIndex: 0}},
    {...processing, source: {id: 'x'.repeat(257), frameIndex: 0}},
    {...processing, source: {id: 'source-record', frameIndex: -1}},
    {...processing, source: {id: 'source-record', frameIndex: Number.MAX_SAFE_INTEGER + 1}},
  ];

  for (const value of invalid) {
    const record = historyRecord({id: 'invalid-processing', images: [new Blob(['result'])], processing: value});
    assert.equal(Object.hasOwn(record, 'processing'), false);
  }

  const old = historyRecord({id: 'old-processing-record', images: [new Blob(['legacy'])]});
  assert.equal(Object.hasOwn(old, 'processing'), false);
});

test('reads legacy image-job IDs as gallery-safe batch IDs', () => {
  const legacy = {id: 'image-job:job-1:2', images: [new Blob(['original'])], imageIndices: [1]};
  const migrated = historyRecord(legacy);
  const migratedId = migrateImageJobResultId(legacy.id);

  assert.equal(migrated.id, migratedId);
  assert.match(migrated.id, /-2$/);
  assert.match(migrated.id, /^[A-Za-z0-9_-]{1,256}$/);
});

function keptIds(existing, result) {
  return [...existing.filter(row => !result.removed.includes(row)), ...result.added].map(row => row.record.id).sort();
}

const staged = {key: 1, record: record('upload', 8, 1), stagedOriginal: true};
const completed = {key: 1, record: record('upload', 2, 1, {cloud})};
const cache = {key: 2, record: record('cache', 8, 2, {cloud})};
const original = record('new', 2, 3);
const thumbnail = record('new', 2, 3, {cloud});
const stages = [
  {name: 'upload active', row: staged, activeUploads: new Set(['upload'])},
  {name: 'upload succeeded', row: completed, activeUploads: new Set()},
  {name: 'upload failed', row: staged, activeUploads: new Set()},
];
const operations = [
  {name: 'ordinary save', incoming: [original], policy: {}, expected: [['new', 'upload'], ['cache', 'new'], ['cache', 'new']]},
  {name: 'stage for upload', incoming: [original], policy: {stageOriginal: true},
    expected: [['new', 'upload'], ['cache', 'new'], ['cache', 'new']]},
  {name: 'cloud sync', incoming: [thumbnail], policy: {cloudOnly: true},
    expected: [['new', 'upload'], ['cache', 'new'], ['new', 'upload']]},
  {name: 'import', incoming: [original], policy: {}, expected: [['new', 'upload'], ['cache', 'new'], ['cache', 'new']]},
  {name: 'prune', incoming: [], policy: {}, limits: {...limits, imageCount: 1}, expected: [['upload'], ['cache'], ['cache']]},
];

for (const operation of operations) {
  for (const [index, {name, row, activeUploads}] of stages.entries()) {
    test(`${operation.name} retention when ${name}`, () => {
      const existing = [row, cache];
      const result = retainImageHistory(existing, operation.incoming, operation.limits ?? limits,
        {...operation.policy, activeUploads});
      assert.deepEqual(keptIds(existing, result), operation.expected[index]);
    });
  }
}

test('keeps batches exactly at both retention limits', () => {
  const result = retainImageHistory([cache], [original], limits);
  assert.deepEqual(keptIds([cache], result), ['cache', 'new']);
});

test('backup import reports missing frames skipped by an active upload protection', () => {
  const local = historyRecord({id: 'protected-import', time: 1, images: [new Blob(['local'])], imageIndices: [0]});
  const incoming = historyRecord({id: local.id, time: 2,
    images: [new Blob(['overlap']), new Blob(['new frame'])], imageIndices: [0, 1]});
  const existing = [{key: 1, record: local, raw: local, stagedOriginal: true}];

  const result = retainImageHistory(existing, [incoming], {imageCount: 2, imageBytes: 1000}, {
    activeUploads: new Set([local.id]), mergeByFrameIndex: true,
  });

  assert.equal(result.summary.addedFrames, 0);
  assert.equal(result.summary.skippedFrames, 1);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.updated, []);
});

test('drops the oldest eligible batch when one over the batch limit', () => {
  const older = {key: 1, record: record('older', 1, 1)};
  const existing = [older, cache];
  const result = retainImageHistory(existing, [original], {...limits, imageBytes: 11});
  assert.deepEqual(result.removed, [older]);
  assert.deepEqual(keptIds(existing, result), ['cache', 'new']);
});

test('drops the oldest eligible batch when one byte over the byte limit', () => {
  const result = retainImageHistory([cache], [original], {...limits, imageBytes: 9});
  assert.deepEqual(result.removed, [cache]);
  assert.deepEqual(keptIds([cache], result), ['new']);
});

test('empty history and empty input leave nothing to write or remove', () => {
  assert.deepEqual(retainImageHistory([], [], limits), {
    removed: [], added: [], updated: [], migrated: [],
    summary: {added: 0, duplicates: 0, skipped: 0, removed: 0, total: 0},
  });
});

test('skips an import that cannot fit by itself without evicting existing history', () => {
  const result = retainImageHistory([cache], [record('oversized', 11, 3)], limits);
  assert.deepEqual(keptIds([cache], result), ['cache']);
  assert.equal(result.summary.skipped, 1);
});

test('job History upserts retry frames by index under the same ID and preserves row metadata', async t => {
  const rows = memoryImageHistory(t);
  const id = 'image-job-stable';
  const first = new Blob(['first frame']);
  const second = new Blob(['second frame']);
  const capacity = {imageCount: 2, imageBytes: 100};

  assert.deepEqual((await saveImageJobHistory({id, images: [first], imageIndices: [0], time: 1}, capacity))
    .confirmedImageIndices, [0]);
  rows.set(1, {...rows.get(1), feedback: {image: {rating: '喜欢'}}});
  const retry = await saveImageJobHistory({id, images: [second], imageIndices: [1], time: 1}, capacity);

  assert.deepEqual(retry.confirmedImageIndices, [1]);
  const stored = await readImageHistoryRecord(id);
  assert.deepEqual(stored.imageIndices, [0, 1]);
  assert.deepEqual(await Promise.all(stored.images.map(image => image.text())), ['first frame', 'second frame']);
  assert.deepEqual(rows.get(1).feedback, {image: {rating: '喜欢'}});
});

test('job History confirms each frame independently and leaves oversized frames pending', async t => {
  const rows = memoryImageHistory(t);
  const first = new Blob(['first']);
  const second = new Blob(['second is too large']);
  const capacity = {imageCount: 2, imageBytes: first.size};

  assert.deepEqual((await saveImageJobHistory({id: 'job-capacity', images: [first], imageIndices: [0]}, capacity))
    .confirmedImageIndices, [0]);
  const result = await saveImageJobHistory({id: 'job-capacity', images: [first, second], imageIndices: [0, 1]}, capacity);

  assert.deepEqual(result.confirmedImageIndices, [0]);
  assert.equal(result.saved, false);
  assert.deepEqual((await readImageHistoryRecord('job-capacity')).imageIndices, [0]);
  assert.equal(rows.size, 1);
});

test('discard cancels a queued History write and preserves frames written before discard', async t => {
  const rows = memoryImageHistory(t);
  replaceGlobal(t, 'navigator', {});
  const id = 'discard-pending';
  const first = new Blob(['first original']);
  const second = new Blob(['second original']);
  const capacity = {imageCount: 2, imageBytes: 100};
  const before = await saveImageJobHistory({id, images: [first], imageIndices: [0]}, capacity);
  assert.deepEqual(before.confirmedImageIndices, [0]);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const held = withWriteLock('moonlight-image-history:retention', () => gate);
  const discard = new AbortController();
  const pending = saveImageJobHistory({id, images: [second], imageIndices: [1]}, capacity, {signal: discard.signal});
  discard.abort();
  release();
  await held;
  const outcome = await pending;
  assert.equal(outcome.cancelled, true);
  assert.deepEqual(outcome.confirmedImageIndices, []);
  assert.equal(rows.size, 1);
  assert.deepEqual(rows.get(1).imageIndices, [0]);
  assert.equal(await rows.get(1).images[0].text(), 'first original');
});

test('extending an optimized batch in either index order keeps the thumbnail linked and the new original local', async t => {
  const rows = memoryImageHistory(t);
  const capacity = {imageCount: 2, imageBytes: 100};
  for (const cloudIndex of [0, 1]) {
    const id = `mixed-${cloudIndex}`;
    const manifest = {...cloud, manifestId: id, batchId: id};
    const localIndex = 1 - cloudIndex;
    const thumbnail = new Blob(['thumb']);
    rows.set(cloudIndex + 1, {id, images: [thumbnail], imageIndices: [cloudIndex], cloud: manifest});
    const outcome = await saveImageJobHistory({id, images: [new Blob(['original'])],
      imageIndices: [localIndex], expectedFrameCount: 2}, capacity);
    assert.deepEqual(outcome.confirmedImageIndices, [localIndex]);

    const merged = await readImageHistoryRecord(id);
    assert.deepEqual(merged.imageIndices, [0, 1]);
    const reference = imageHistoryCloudFrame(merged, cloudIndex);
    assert.equal(reference.cloud.manifestId, id);
    assert.equal(reference.slot, 0);
    assert.equal(imageHistoryCloudFrame(merged, localIndex), null);
    assert.equal(await merged.images[localIndex].text(), 'original');
    assert.equal(imageHistoryIsCloudCache(merged), false);
  }
});

test('the cloud write boundary leaves originals intact for a batch with retryable frames', async t => {
  const id = 'incomplete';
  const original = {id, images: [new Blob(['original bytes'])], imageIndices: [0]};
  const rows = memoryImageHistory(t, [{...original, expectedFrameCount: 2}]);
  const thumbnail = {...original, images: [new Blob(['thumb'])], cloud};
  assert.equal(await replaceImageHistoryWithCloud(original, thumbnail, {imageCount: 2, imageBytes: 100}, async () => 'partial'), false);
  assert.equal(await rows.get(1).images[0].text(), 'original bytes');
  assert.equal(rows.get(1).cloud, undefined);
});

test('thumbnail replacement keeps originals if the verified frame order changes', async t => {
  const id = 'frame-order';
  const original = {id, images: [new Blob(['first original']), new Blob(['third original'])], imageIndices: [0, 2]};
  const rows = memoryImageHistory(t, [{...original, images: [...original.images].reverse(), imageIndices: [2, 0]}]);
  const thin = {...original, images: [new Blob(['first thumb']), new Blob(['third thumb'])],
    cloud: {...cloud, batchId: id, renditions: [{}, {}], imageIndices: [0, 2]}};

  assert.equal(await replaceImageHistoryWithCloud(original, thin, {imageCount: 1, imageBytes: 100}, async () => null), false);
  assert.deepEqual(rows.get(1).imageIndices, [2, 0]);
  assert.deepEqual(await Promise.all(rows.get(1).images.map(blob => blob.text())), ['third original', 'first original']);
});

test('preview upgrade writes back to the same frame and keeps a newly merged slot and local original', async t => {
  const thumb = new Blob(['thumb'], {type: 'image/png'});
  const preview = new Blob(['preview'], {type: 'image/png'});
  const details = {
    thumbnail: {bytes: thumb.size, mime: thumb.type, digest: 'thumbnail-digest'},
    preview: {bytes: preview.size, mime: preview.type, digest: 'preview-digest'},
  };
  const descriptor = {...cloud, imageIndices: [1, 4], renditions: [
    {thumbnail: 'thumb-1', preview: 'preview-1', details},
    {thumbnail: 'thumb-4', preview: 'preview-4', details},
  ]};
  // The downloaded upgrade started before sync restored the missing frame at index 1.
  const originalRecord = {id: 'cached', images: [thumb], imageIndices: [4], cloud: descriptor};
  const newlyMerged = {...originalRecord, images: [preview, thumb], imageIndices: [1, 4]};
  const original = new Blob(['original'], {type: 'image/png'});
  const rows = memoryImageHistory(t, [newlyMerged, {id: 'local-original', images: [original]}]);
  const upgrades = [{originalRecord, replacementRecord: {...originalRecord, images: [preview]}}];
  const imageBytes = preview.size * 2 + original.size;

  const [limited] = await replaceImageHistoryCloudCaches(upgrades, {imageCount: 2, imageBytes: imageBytes - 1});
  assert.equal(limited.replaced, 0);
  assert.equal(limited.limited, 1);
  assert.equal(await rows.get(1).images[1].text(), 'thumb');

  const [result] = await replaceImageHistoryCloudCaches(upgrades, {imageCount: 2, imageBytes});
  assert.equal(result.replaced, 1);
  assert.deepEqual(rows.get(1).imageIndices, [1, 4]);
  assert.deepEqual(await Promise.all(rows.get(1).images.map(blob => blob.text())), ['preview', 'preview']);
  assert.equal(await rows.get(2).images[0].text(), 'original');
  assert.equal(rows.size, 2);
});

test('terminal job metadata can update a saved batch without writing originals again or losing feedback', async t => {
  const id = 'final-metadata';
  const feedback = {image: {rating: '喜欢', note: 'Keep my original notes'}};
  const original = new Blob(['my original']);
  const rows = memoryImageHistory(t, [{id, feedback, notes: ['Retain this note'], images: [original], imageIndices: [2]}]);
  const metrics = {tokens: {total: 240}, cost: {value: 0.08, currency: 'USD', source: 'reported'}};
  const text = 'Provider notes';
  const sources = [{url: 'https://example.test/source', title: 'Source'}];
  const outcome = await saveImageJobHistory({id, images: [], imageIndices: [], metrics, text, sources},
    {imageCount: 2, imageBytes: 100}, {updateProviderFields: true});

  assert.equal(outcome.metadataSaved, true);
  assert.deepEqual(outcome.confirmedImageIndices, []);
  assert.equal(rows.size, 1);
  assert.deepEqual(rows.get(1).feedback, feedback);
  assert.deepEqual(rows.get(1).notes, ['Retain this note']);
  const stored = await readImageHistoryRecord(id);
  assert.deepEqual(stored.imageIndices, [2]);
  assert.equal(await stored.images[0].text(), 'my original');
  assert.deepEqual({metrics: stored.metrics, text: stored.text, sources: stored.sources}, {metrics, text, sources});
});

test('staging saves a new batch even when local originals already fill both limits', () => {
  const result = retainImageHistory([staged], [original], {imageCount: 1, imageBytes: 8},
    {activeUploads: new Set(['upload']), stageOriginal: true});
  assert.deepEqual(keptIds([staged], result), ['new', 'upload']);
  assert.equal(result.added[0].stagedOriginal, true);
  assert.equal(result.summary.overLimit, true);
});

test('staging saves a batch even when it cannot fit by itself', () => {
  const result = retainImageHistory([], [record('oversized', 11, 3)], limits,
    {stageOriginal: true});
  assert.deepEqual(keptIds([], result), ['oversized']);
  assert.equal(result.summary.overLimit, true);
});

test('cloud staging keeps over-limit originals through upload failure and replaces them after success', async t => {
  const rows = memoryImageHistory(t);
  replaceGlobal(t, 'navigator', {});
  const capacity = {imageCount: 1, imageBytes: 7};
  const original = {id: 'cloud-stage-success', time: 1, imageIndices: [0],
    images: [new Blob(['original exceeds quota'])]};
  const failed = {...original, id: 'cloud-stage-failure'};
  let savedSettings = null;
  const settings = {getItem: () => savedSettings, setItem(_key, value) { savedSettings = value; }};
  const cloud = createCloudHistory({
    storage: settings,
    events: new EventTarget(),
    makeStore: () => ({
      probePassword: async () => 'empty',
      async putBatch(record) {
        if (record.id === failed.id) throw new Error('upload failed');
        return {version: 1, batchId: record.id, manifestId: 'manifest', renditions: [{}]};
      },
    }),
    makeRenditions: async () => ({thumbnail: new Blob(['thumb']), preview: new Blob(['preview']), original: new Blob(['original exceeds quota'])}),
  });
  await cloud.configure({enabled: true});
  await cloud.unlock({}, 'example passphrase', 'example passphrase');

  const staged = await stageCloudImageHistory(original, capacity);
  const stagedRow = await readImageHistoryRecord(original.id);
  assert.equal(staged.saved, true);
  assert.equal(staged.overLimit, true);
  assert.equal(await stagedRow.images[0].text(), 'original exceeds quota');
  const thin = await cloud.prepareUpload()(stagedRow);
  assert.equal(await replaceImageHistoryWithCloud(original, thin, capacity, async () => null), true);
  assert.equal(await (await readImageHistoryRecord(original.id)).images[0].text(), 'preview');
  await releaseStagedCloudImageHistory(original.id);

  const failedStage = await stageCloudImageHistory(failed, capacity);
  assert.equal(failedStage.saved, true);
  await assert.rejects(cloud.prepareUpload()(await readImageHistoryRecord(failed.id)), /upload failed/);
  await releaseStagedCloudImageHistory(failed.id);
  assert.equal(await (await readImageHistoryRecord(failed.id)).images[0].text(), 'original exceeds quota');
  assert.deepEqual([...rows.values()].map(row => row.id), [failed.id]);
});

test('cloud sync evicts cache batches when originals already fill the quota', () => {
  const localThumbnail = {key: 2, record: record('local', 2, 1, {cloud})};
  const olderThumbnail = {key: 3, record: record('older', 1, 0, {cloud})};
  const existing = [staged, localThumbnail, olderThumbnail];
  const result = retainImageHistory(existing, [thumbnail], {imageCount: 1, imageBytes: 8},
    {activeUploads: new Set(['upload']), cloudOnly: true});
  assert.deepEqual(keptIds(existing, result), ['upload']);
  assert.equal(result.summary.removed, 2);
});

test('cloud sync keeps active local uploads and skips incoming originals', () => {
  const result = retainImageHistory([staged], [original], limits,
    {activeUploads: new Set(['upload']), cloudOnly: true});
  assert.deepEqual(keptIds([staged], result), ['upload']);
  assert.equal(result.summary.skipped, 1);
});

test('cloud sync skips a thumbnail that cannot fit by itself', () => {
  const result = retainImageHistory([cache], [record('oversized', 11, 3, {cloud})], limits,
    {cloudOnly: true});
  assert.deepEqual(keptIds([cache], result), ['cache']);
  assert.equal(result.summary.skipped, 1);
});

test('an import of the same generation keeps the local original', () => {
  const duplicate = record('upload', 2, 3, {cloud});
  const result = retainImageHistory([staged], [duplicate], limits);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.equal(result.summary.duplicates, 1);
});

function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {value, configurable: true});
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

function memoryImageHistory(t, initial = []) {
  const rows = new Map(initial.map((row, index) => [index + 1, row]));
  let nextKey = rows.size + 1;
  let created = false;
  const database = {
    close() {},
    createObjectStore() {},
    transaction() {
      const transaction = {
        objectStore: () => storeFor(transaction),
        abort() { transaction.onabort?.(); },
      };
      return transaction;
    },
  };
  function storeFor(transaction) {
    return {
      openCursor() {
        const request = {};
        const entries = [...rows.entries()];
        let index = 0;
        function advance() {
          request.result = index < entries.length ? {
            primaryKey: entries[index][0], value: entries[index++][1], continue: () => queueMicrotask(advance),
          } : null;
          request.onsuccess?.();
          if (!request.result) transaction.oncomplete?.();
        }
        queueMicrotask(advance);
        return request;
      },
      get(key) {
        const request = {};
        queueMicrotask(() => {
          request.result = rows.get(key);
          request.onsuccess?.();
          transaction.oncomplete?.();
        });
        return request;
      },
      add(row) { rows.set(nextKey++, row); },
      put(row, key) { rows.set(key, row); },
      delete(key) { rows.delete(key); },
    };
  }
  replaceGlobal(t, 'indexedDB', {
    async databases() { return created ? [{name: 'moonlight-image-history', version: 1}] : []; },
    open() {
      const request = {result: database};
      queueMicrotask(() => {
        if (!created) {
          created = true;
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      });
      return request;
    },
  });
  return rows;
}

function backupRecord(id, size, time) {
  return {id, time, images: [new Blob([new Uint8Array(size)])]};
}

function mockHistoryWithActiveUploads(t, {webLocks = true} = {}) {
  const rows = new Map(Array.from({length: webLocks ? 4 : 0}, (_, index) => {
    const key = index + 1;
    return [key, {...backupRecord(`upload-${key}`, 15, key), stagedOriginal: true}];
  }));
  const held = [...rows.values()].map(({id}) => ({name: `moonlight-image-history:upload:${id}`}));
  let retaining = false;
  replaceGlobal(t, 'navigator', webLocks ? {locks: {
    async request(name, action) {
      assert.equal(name, 'moonlight-image-history:retention');
      retaining = true;
      try {
        return await action();
      } finally {
        retaining = false;
      }
    },
    async query() {
      assert.ok(retaining);
      return {held};
    },
  }} : {});

  let nextKey = rows.size + 1;
  let activeTransactions = 0;
  replaceGlobal(t, 'indexedDB', {
    open() {
      const request = {result: {
        close() {},
        transaction(_storeName, mode) {
          if (mode === 'readwrite') assert.equal(++activeTransactions, 1, 'retention writes start in order');
          const transaction = {objectStore: () => store};
          const store = {
            openCursor() {
              const scan = {};
              const cursor = rows.entries();
              function advance() {
                const next = cursor.next();
                scan.result = next.done ? null : {
                  primaryKey: next.value[0], value: next.value[1], continue: () => queueMicrotask(advance),
                };
                scan.onsuccess();
                if (next.done) {
                  if (mode === 'readwrite') activeTransactions--;
                  transaction.oncomplete?.();
                }
              }
              queueMicrotask(advance);
              return scan;
            },
            get(key) {
              const request = {};
              queueMicrotask(() => {
                request.result = rows.get(key);
                request.onsuccess();
                transaction.oncomplete?.();
              });
              return request;
            },
            add(row) { rows.set(nextKey++, row); },
            delete(key) { rows.delete(key); },
          };
          return transaction;
        },
      }};
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  });
  return {rows, held};
}

test('import leaves all four batches held by another tab in storage', async t => {
  const {rows, held} = mockHistoryWithActiveUploads(t);
  const imported = backupRecord('imported', 8, 5);
  const capacity = {imageCount: 30, imageBytes: 64};
  const active = await mergeImageHistory([imported], capacity);
  assert.deepEqual(active, {added: 0, duplicates: 0, skipped: 1, removed: 0, total: 4, addedFrames: 0, skippedFrames: 1});
  assert.deepEqual([...rows.values()].map(row => row.id), ['upload-1', 'upload-2', 'upload-3', 'upload-4']);

  held.shift();
  const ended = await mergeImageHistory([imported], capacity);
  assert.deepEqual(ended, {added: 1, duplicates: 0, skipped: 0, removed: 1, total: 4, addedFrames: 1});
  assert.deepEqual([...rows.values()].map(row => row.id), ['upload-2', 'upload-3', 'upload-4', 'imported']);
});

test('pruning after retention is disabled leaves uploads held by another tab in storage', async t => {
  const {rows, held} = mockHistoryWithActiveUploads(t);
  const disabled = {imageCount: 0, imageBytes: 1};
  const active = await pruneImageHistory(disabled);
  assert.equal(active.removed, 0);
  assert.equal(rows.size, 4);

  held.length = 0;
  const ended = await pruneImageHistory(disabled);
  assert.equal(ended.removed, 4);
  assert.equal(rows.size, 0);
});

test('cloud sync transaction evicts only cache and reports the exact count', async t => {
  const {rows, held} = mockHistoryWithActiveUploads(t);
  for (const key of [2, 3, 4]) rows.delete(key);
  held.length = 0;
  const original = rows.get(1);
  rows.set(2, {...backupRecord('cache', 8, 4), cloud});

  const incoming = {...backupRecord('cloud', 8, 5), cloud};
  const result = await mergeCloudImageHistory([incoming], {imageCount: 2, imageBytes: 23});

  assert.deepEqual(result, {added: 1, duplicates: 0, skipped: 0, removed: 1, total: 2});
  assert.deepEqual([...rows.values()].map(row => row.id), [original.id, 'cloud']);
  assert.equal(rows.get(1), original);
});

test('cloud restore fills only missing indices using available bytes and keeps local originals and feedback', async t => {
  const id = 'partly-restored';
  const original = new Blob(['local original']);
  const thumbnail = new Blob(['thumb'], {type: 'image/png'});
  const preview = new Blob(['missing preview'], {type: 'image/png'});
  const feedback = {image: {rating: '喜欢', note: 'keep this feedback'}};
  const notes = ['keep this note'];
  const rows = memoryImageHistory(t, [{id, time: 1, images: [original], imageIndices: [0], feedback, notes}]);
  replaceGlobal(t, 'navigator', {});
  let imageBytes = original.size + thumbnail.size;
  replaceGlobal(t, 'localStorage', {getItem: () => JSON.stringify({imageCount: 1, imageUnit: 'MB',
    imageCapacity: imageBytes / 1_000_000})});
  const details = {thumbnail: {bytes: thumbnail.size, mime: thumbnail.type}, preview: {bytes: preview.size, mime: preview.type}};
  const cloudRecord = {id, time: 1, imageIndices: [0, 1], cloud: {version: 1, batchId: id, manifestId: 'remote-manifest',
    renditions: [{details}, {details}]}};
  const downloads = [];
  const gallery = createCloudHistory({storage: {getItem: () => null}, events: new EventTarget(),
    readHistory: async () => [await readImageHistoryRecord(id)],
    makeStore: () => ({
      probePassword: async () => 'empty',
      listBatches: async () => ({records: [cloudRecord], skipped: 0}),
      async getImage(descriptor, slot, tier) {
        downloads.push([descriptor.manifestId, slot, tier]);
        return tier === 'preview' ? preview : new Blob([`remote original ${slot}`]);
      },
    }),
  });
  await gallery.unlock({}, 'example passphrase', 'example passphrase');

  const limited = await gallery.restore(() => {});
  assert.equal(limited.limited, true);
  assert.deepEqual(downloads, []);
  imageBytes = original.size + preview.size;
  const outcome = await gallery.restore(() => {});
  assert.equal(outcome.added, 1);
  assert.equal(outcome.limited, false);
  assert.equal(outcome.unavailable, 0);
  assert.deepEqual(downloads, [['remote-manifest', 1, 'preview']]);
  const merged = await readImageHistoryRecord(id);
  assert.deepEqual(merged.imageIndices, [0, 1]);
  assert.equal(await merged.images[0].text(), 'local original');
  assert.equal(await merged.images[1].text(), 'missing preview');
  assert.equal(merged.size, original.size + preview.size);
  assert.deepEqual(rows.get(1).feedback, feedback);
  assert.deepEqual(rows.get(1).notes, notes);
  assert.equal(imageHistoryCloudFrame(merged, 0), null);
  assert.equal(await (await gallery.image(merged, 1, 'original')).text(), 'remote original 1');
  assert.deepEqual(downloads.at(-1), ['remote-manifest', 1, 'original']);
});

test('a later frame rebuilds an evicted job batch and History holds both originals after reload', async t => {
  const rows = memoryImageHistory(t);
  replaceGlobal(t, 'navigator', {});
  const savedJobs = new Map();
  const storage = {
    async read(ownerId) { return [...savedJobs.values()].filter(record => record.ownerId === ownerId); },
    async write(record) { savedJobs.set(record.id, structuredClone(record)); },
  };
  const capacity = {imageCount: 1, imageBytes: 100};
  const first = {blob: new Blob(['first original'], {type: 'image/png'})};
  const second = {blob: new Blob(['second original'], {type: 'image/png'}), index: 1};
  let finishFirstJob;
  const firstJobResponse = new Promise(resolve => { finishFirstJob = resolve; });
  let time = 0;
  const ids = ['job-a', 'job-b'];
  const queue = new ImageJobQueue({storage, ownerId: 'owner', id: () => ids.shift(), now: () => ++time,
    onChange({job}) { saver.update(job); },
    async run(job, {onImage}) {
      if (job.id === 'job-b') return {images: [{blob: new Blob(['other job'], {type: 'image/png'})}]};
      onImage(first, 0);
      await firstJobResponse;
      return {images: [second]};
    },
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    save(job, {indices, terminal, signal}) {
      return saveImageJobHistory({id: job.resultId, time: job.endedAt ?? job.updatedAt, imageIndices: indices,
        images: indices.map(index => job.frames[index].image.blob)}, capacity, {updateProviderFields: terminal, signal});
    },
  });
  async function waitFor(predicate) {
    for (let attempt = 0; attempt < 100 && !predicate(); attempt++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(predicate());
  }

  const a = queue.enqueue({resourceId: 'resource-a', options: {n: 2}});
  await waitFor(() => savedJobs.get(a.id)?.frames[0]?.confirmed);
  assert.deepEqual((await readImageHistoryRecord(a.resultId)).imageIndices, [0]);
  const b = queue.enqueue({resourceId: 'resource-b', options: {n: 1}});
  await waitFor(() => savedJobs.get(b.id)?.frames[0]?.confirmed);
  assert.equal(await readImageHistoryRecord(a.resultId), null);

  finishFirstJob();
  await waitFor(() => savedJobs.get(a.id)?.status === 'completed'
    && savedJobs.get(a.id).frames.every(frame => frame.confirmed && frame.image === null));
  assert.deepEqual([...rows.values()].map(row => row.id), [a.resultId]);
  const restored = new ImageJobQueue({storage, ownerId: 'owner', run() { assert.fail('Reload must not dispatch.'); }});
  await restored.restore();
  const batch = await readImageHistoryRecord(a.resultId);
  assert.deepEqual(batch.imageIndices, [0, 1]);
  assert.equal(restored.get(a.id).status, 'completed');
  assert.deepEqual(restored.get(a.id).frames.map(frame => [frame.confirmed, frame.image]), [[true, null], [true, null]]);
  assert.deepEqual(await Promise.all(batch.images.map(blob => blob.text())),
    ['first original', 'second original']);
});

test('a completed job with originals retries a full History when capacity increases', async t => {
  memoryImageHistory(t);
  replaceGlobal(t, 'navigator', {});
  const capacity = {imageCount: 1, imageBytes: 4};
  const queue = new ImageJobQueue({storage: null, ownerId: 'owner',
    run: () => ({images: [{blob: new Blob(['original'])}]}),
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    save(job, {indices, terminal, signal}) {
      return saveImageJobHistory({id: job.resultId, imageIndices: indices,
        images: indices.map(index => job.frames[index].image.blob)}, capacity, {updateProviderFields: terminal, signal});
    },
  });

  const {id, resultId} = queue.enqueue({resourceId: 'resource', options: {n: 1}});
  for (let attempt = 0; attempt < 100 && queue.get(id).status !== 'completed'; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(queue.get(id).status, 'completed');
  await saver.update(queue.get(id));
  assert.equal(await readImageHistoryRecord(resultId), null);
  assert.equal(queue.get(id).hasUnsavedFrames, true);

  capacity.imageBytes = 16;
  await saver.update(queue.get(id), {capacityRaised: true});
  const saved = await readImageHistoryRecord(resultId);
  assert.equal(await saved.images[0].text(), 'original');
  assert.equal(queue.get(id).originalsReleased, true);
  assert.equal(queue.get(id).hasUnsavedFrames, false);
});

test('without Web Locks, retention serializes within the tab and respects its upload claim', async t => {
  const {rows} = mockHistoryWithActiveUploads(t, {webLocks: false});
  const capacity = {imageCount: 1, imageBytes: 8};
  const original = backupRecord('local-upload', 8, 1);
  assert.equal((await stageCloudImageHistory(original, capacity)).saved, true);
  const [imported, pruned] = await Promise.all([
    mergeImageHistory([backupRecord('another-job', 8, 2)], capacity),
    pruneImageHistory({...capacity, imageCount: 0}),
  ]);
  assert.equal(imported.skipped, 1);
  assert.equal(pruned.removed, 0);
  assert.deepEqual([...rows.values()].map(row => row.id), ['local-upload']);
  await releaseStagedCloudImageHistory(original.id);
  assert.equal((await pruneImageHistory({...capacity, imageCount: 0})).removed, 1);
  assert.equal(rows.size, 0);
});

test('backup import adds only missing frame indices and keeps local originals and feedback', async t => {
  const localOriginal = new Blob(['local original']);
  const backupOverlap = new Blob(['backup overlap']);
  const missingOriginal = new Blob(['missing original']);
  const feedback = {image: {rating: '鍠滄', note: 'local feedback'}};
  const notes = ['local note'];
  const local = {id: 'import-merge', time: 1, images: [localOriginal], imageIndices: [0], feedback, notes};
  const rows = memoryImageHistory(t, [local]);
  const backup = {id: local.id, time: 2, images: [backupOverlap, missingOriginal], imageIndices: [0, 2]};

  const imported = await mergeImageHistory([backup], {imageCount: 4, imageBytes: 1000});
  assert.deepEqual(imported, {added: 1, duplicates: 0, skipped: 0, removed: 0, total: 1, addedFrames: 1});

  const stored = await readImageHistoryRecord(local.id);
  assert.deepEqual(stored.imageIndices, [0, 2]);
  assert.deepEqual(await Promise.all(stored.images.map(blob => blob.text())), ['local original', 'missing original']);
  assert.deepEqual(rows.get(1).feedback, feedback);
  assert.deepEqual(rows.get(1).notes, notes);

  const duplicate = await mergeImageHistory([backup], {imageCount: 4, imageBytes: 1000});
  assert.deepEqual(duplicate, {added: 0, duplicates: 1, skipped: 0, removed: 0, total: 1, addedFrames: 0});
});

test('backup import fills a lower missing index while preserving a local later frame', async t => {
  const localOriginal = new Blob(['local later frame']);
  const importedOriginal = new Blob(['imported first frame']);
  const local = {id: 'import-sparse', time: 1, images: [localOriginal], imageIndices: [2]};
  const rows = memoryImageHistory(t, [local]);
  const backup = {id: local.id, time: 2, images: [importedOriginal, new Blob(['overlap'])], imageIndices: [0, 2]};

  const result = await mergeImageHistory([backup], {imageCount: 4, imageBytes: 1000});
  const stored = await readImageHistoryRecord(local.id);
  assert.deepEqual(result, {added: 1, duplicates: 0, skipped: 0, removed: 0, total: 1, addedFrames: 1});
  assert.deepEqual(stored.imageIndices, [0, 2]);
  assert.deepEqual(await Promise.all(stored.images.map(blob => blob.text())), ['imported first frame', 'local later frame']);
  assert.equal(rows.get(1).images.length, 2);
});

test('backup import preserves cloud references for incoming frames outside the local manifest', async t => {
  const localOriginal = new Blob(['local original']);
  const importedOriginal = new Blob(['imported original']);
  const localCloud = {...cloud, manifestId: 'local-manifest', batchId: 'cloud-import', imageIndices: [0]};
  const backupCloud = {...cloud, manifestId: 'backup-manifest', batchId: 'cloud-import',
    imageIndices: [null, 1], renditions: [{slot: 'overlap'}, {slot: 'missing'}]};
  const local = {id: 'cloud-import', time: 1, images: [localOriginal], imageIndices: [0], cloud: localCloud};
  const rows = memoryImageHistory(t, [local]);
  const backup = {id: local.id, time: 2, images: [new Blob(['overlap']), importedOriginal], imageIndices: [0, 1], cloud: backupCloud};

  const result = await mergeImageHistory([backup], {imageCount: 4, imageBytes: 1000});
  const stored = await readImageHistoryRecord(local.id);

  assert.equal(result.addedFrames, 1);
  assert.equal(result.duplicates, 0);
  assert.deepEqual(stored.imageIndices, [0, 1]);
  assert.deepEqual(await Promise.all(stored.images.map(blob => blob.text())), ['local original', 'imported original']);
  assert.deepEqual(stored.cloud, {...localCloud, additional: [backupCloud]});
  assert.deepEqual(rows.get(1).cloud, {...localCloud, additional: [backupCloud]});
});

test('backup import skips an over-capacity extension and keeps the existing local row', async t => {
  const localOriginal = new Blob(['local']);
  const feedback = {image: {rating: '鍠滄', note: 'keep feedback'}};
  const notes = ['keep note'];
  const local = {id: 'import-limit', time: 1, images: [localOriginal], imageIndices: [0], feedback, notes};
  const rows = memoryImageHistory(t, [local]);
  const backup = {id: local.id, time: 2, images: [new Blob(['overlap']), new Blob(['too large'])], imageIndices: [0, 1]};

  const result = await mergeImageHistory([backup], {imageCount: 2, imageBytes: 10});

  assert.deepEqual(result, {added: 0, duplicates: 0, skipped: 1, removed: 0, total: 1, addedFrames: 0, skippedFrames: 1});
  assert.deepEqual(rows.get(1).imageIndices, [0]);
  assert.deepEqual(await Promise.all(rows.get(1).images.map(blob => blob.text())), ['local']);
  assert.deepEqual(rows.get(1).feedback, feedback);
  assert.deepEqual(rows.get(1).notes, notes);
});

test('extending an older imported batch keeps newer originals when the extension exceeds capacity', async t => {
  const older = {id: 'older-import', time: 1, images: [new Blob([new Uint8Array(68)])], imageIndices: [0]};
  const newer = {id: 'newer-local', time: 2, images: [new Blob([new Uint8Array(68)])], imageIndices: [0]};
  const rows = memoryImageHistory(t, [older, newer]);
  const archive = {id: older.id, time: 1, images: [new Blob([new Uint8Array(68)]), new Blob([new Uint8Array(68)])],
    imageIndices: [0, 1]};

  const result = await mergeImageHistory([archive], {imageCount: 2, imageBytes: 136});

  assert.deepEqual(result, {added: 0, duplicates: 0, skipped: 1, removed: 0, total: 2, addedFrames: 0, skippedFrames: 1});
  assert.equal(rows.size, 2);
  assert.deepEqual(rows.get(1).imageIndices, [0]);
  assert.equal(rows.get(1).images[0].size, 68);
  assert.equal(rows.get(2).id, newer.id);
  assert.equal(rows.get(2).images[0].size, 68);
});

test('an imported batch extension adopts final provider fields and keeps local feedback and notes', async t => {
  const localOriginal = new Blob(['local original']);
  const firstArchive = {
    id: 'provider-import', time: 1, model: 'old-model', provider: 'old-provider', images: [localOriginal], imageIndices: [0],
    metrics: {tokens: {input: 40, output: 60}, cost: {value: 0.04, currency: 'USD'}}, text: 'partial response', sources: [],
  };
  const rows = memoryImageHistory(t);
  const limits = {imageCount: 3, imageBytes: 1000};
  await mergeImageHistory([firstArchive], limits);
  const feedback = {image: {rating: 'like', note: 'local feedback'}};
  const notes = ['local note'];
  Object.assign(rows.get(1), {feedback, notes});
  const finalArchive = {
    id: firstArchive.id, time: 2, model: 'final-model', provider: 'final-provider',
    images: [new Blob(['overlapping backup frame']), new Blob(['second original'])], imageIndices: [0, 1],
    metrics: {tokens: {input: 100, output: 140}, cost: {value: 0.08, currency: 'USD'}},
    text: 'final provider response', sources: [{url: 'https://example.test/source', title: 'Source'}],
  };

  const result = await mergeImageHistory([finalArchive], limits);
  const stored = await readImageHistoryRecord(firstArchive.id);

  assert.equal(result.addedFrames, 1);
  assert.deepEqual(stored.imageIndices, [0, 1]);
  assert.deepEqual(await Promise.all(stored.images.map(blob => blob.text())), ['local original', 'second original']);
  assert.equal(stored.model, finalArchive.model);
  assert.equal(stored.provider, finalArchive.provider);
  assert.deepEqual(stored.metrics, finalArchive.metrics);
  assert.equal(stored.text, finalArchive.text);
  assert.deepEqual(stored.sources, finalArchive.sources);
  assert.deepEqual(rows.get(1).feedback, feedback);
  assert.deepEqual(rows.get(1).notes, notes);
});

function persistedJob(id, status, frames, updatedAt = 1) {
  return {id, resultId: imageJobResultId({id}), ownerId: 'owner', status, updatedAt, frames};
}

test('deletion snapshot counts physical history rows and job frames with absent indices', async t => {
  const fake = createFakeIndexedDB(t);
  const id = imageJobResultId({id: 'job-whole-record'});
  const mirror = {...cloud, manifestId: 'whole-image-record-mirror'};
  await fake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [
    {key: 3, value: {id, images: [new Blob(['first']), new Blob(['second'])], imageIndices: [0, 1], cloud: mirror}},
    {key: 8, value: {id, images: [new Blob(['third'])], imageIndices: [0]}},
    {key: 12, value: {id: 'keep-this-record', images: [new Blob(['other'])]}},
  ]);
  await fake.seed('moonlight-image-jobs', 1, 'running', {keyPath: 'id'}, [
    {value: persistedJob('job-whole-record', 'partial', [
      {index: 0, status: 'completed', image: {mime: 'image/png', blob: new Blob(['job copy'])}},
      {index: 2, status: 'completed', image: {mime: 'image/png', base64: 'dGhpcmQ='}},
      {index: 3, status: 'failed', partial: {mime: 'image/png', blob: new Blob(['preview'])}},
    ])},
  ]);

  const snapshot = await readImageHistoryDeletionSnapshot(id);
  assert.deepEqual(snapshot.historyKeys, [3, 8]);
  assert.equal(snapshot.historyCount, 3);
  assert.equal(snapshot.jobOnlyCount, 1);
  assert.equal(snapshot.previewOnly, false);
  assert.equal(snapshot.mirrored, true);
  assert.equal(snapshot.deletable, true);

  const result = await deleteImageHistoryRecord(snapshot);
  assert.equal(result.deleted, true);
  assert.equal(result.removedJob, true);
  assert.equal(result.historyCount, 3);
  assert.equal(result.jobOnlyCount, 1);
  assert.deepEqual(fake.rows('moonlight-image-history', 'generations').map(row => row.key), [12]);
  assert.deepEqual(fake.rows('moonlight-image-jobs', 'running'), []);
  assert.equal((await readImageHistoryMarkers()).length, 1);
});

test('mirrored deletion keeps history and rolls back marker when job removal fails', async t => {
  const fake = createFakeIndexedDB(t);
  const id = imageJobResultId({id: 'job-removal-failure'});
  await fake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [
    {key: 1, value: {id, images: [new Blob(['saved'])], cloud}},
  ]);
  await fake.seed('moonlight-image-jobs', 1, 'running', {keyPath: 'id'}, [
    {value: persistedJob('job-removal-failure', 'completed', [
      {index: 0, status: 'completed', image: {mime: 'image/png', blob: new Blob(['saved'])}},
    ])},
  ]);
  const snapshot = await readImageHistoryDeletionSnapshot(id);

  await assert.rejects(deleteImageHistoryRecord(snapshot, {
    removeJob: async () => { throw new Error('injected job removal failure'); },
  }), error => error.code === 'image-job-delete-failed' && error.markerSaved === false);

  assert.deepEqual(fake.rows('moonlight-image-history', 'generations').map(row => row.key), [1]);
  assert.equal(fake.rows('moonlight-image-jobs', 'running').length, 1);
  assert.equal((await readImageHistoryMarkers()).length, 0);
});

test('deletion refreshes when history keys change after dialog opened', async t => {
  const fake = createFakeIndexedDB(t);
  const id = 'changed-history-key';
  const row = {id, images: [new Blob(['saved'])]};
  await fake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [{key: 4, value: row}]);
  const snapshot = await readImageHistoryDeletionSnapshot(id);
  fake.replaceRows('moonlight-image-history', 'generations', [{key: 9, value: row}]);

  const result = await deleteImageHistoryRecord(snapshot);
  assert.equal(result.changed, true);
  assert.deepEqual(fake.rows('moonlight-image-history', 'generations').map(entry => entry.key), [9]);
  assert.equal((await fake.indexedDB.databases()).some(database => database.name === 'moonlight-image-deletions'), false);
});

test('deletion refreshes when a stored history row gains another picture at the same key', async t => {
  const fake = createFakeIndexedDB(t);
  const base = {id: 'growing-row', images: [new Blob(['shown picture'])]};
  await fake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [{key: 12, value: base}]);
  const snapshot = await readImageHistoryDeletionSnapshot(base.id);
  const grown = {...base, images: [...base.images, new Blob(['added after confirmation opened'])]};
  fake.replaceRows('moonlight-image-history', 'generations', [{key: 12, value: grown}]);

  const outcome = await deleteImageHistoryRecord(snapshot);
  assert.equal(outcome.changed, true);
  assert.equal(fake.rows('moonlight-image-history', 'generations')[0].value.images.length, 2);
});

test('deletion refuses a job that started after dialog opened', async t => {
  const fake = createFakeIndexedDB(t);
  const id = imageJobResultId({id: 'job-started-record'});
  const row = {id, images: [new Blob(['saved'])], cloud};
  const finished = persistedJob('job-started-record', 'completed', [
    {index: 0, status: 'completed', image: {mime: 'image/png', blob: new Blob(['saved'])}},
  ]);
  await fake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [{key: 4, value: row}]);
  await fake.seed('moonlight-image-jobs', 1, 'running', {keyPath: 'id'}, [{value: finished}]);
  const snapshot = await readImageHistoryDeletionSnapshot(id);
  const running = {...finished, status: 'running', updatedAt: 2};
  fake.replaceRows('moonlight-image-jobs', 'running', [{key: running.id, value: running}]);

  const result = await deleteImageHistoryRecord(snapshot);
  assert.equal(result.changed, true);
  assert.deepEqual(fake.rows('moonlight-image-history', 'generations').map(entry => entry.key), [4]);
  assert.equal((await fake.indexedDB.databases()).some(database => database.name === 'moonlight-image-deletions'), false);
});

test('local image deletion creates no marker and mirrored deletion stops at marker cap', async t => {
  const localFake = createFakeIndexedDB(t);
  const localId = 'local-only-delete';
  await localFake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [
    {key: 1, value: {id: localId, images: [new Blob(['local'])]}},
  ]);
  const localSnapshot = await readImageHistoryDeletionSnapshot(localId);
  const localResult = await deleteImageHistoryRecord(localSnapshot);
  assert.equal(localResult.deleted, true);
  assert.equal((await localFake.indexedDB.databases()).some(database => database.name === 'moonlight-image-deletions'), false);

  const cappedFake = createFakeIndexedDB(t);
  const mirroredId = 'mirror-at-cap';
  await cappedFake.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true}, [
    {key: 1, value: {id: mirroredId, images: [new Blob(['mirror'])], cloud}},
  ]);
  await cappedFake.seed('moonlight-image-deletions', 1, 'deletions', {keyPath: 'id'},
    Array.from({length: 5_000}, (_, index) => ({value: {id: `already-hidden-${index}`, deletedAt: index}})));
  const mirroredSnapshot = await readImageHistoryDeletionSnapshot(mirroredId);
  await assert.rejects(deleteImageHistoryRecord(mirroredSnapshot), error => error.code === 'image-history-marker-limit');
  assert.deepEqual(cappedFake.rows('moonlight-image-history', 'generations').map(entry => entry.key), [1]);
});

test('failed job with only partial preview reports no saved pictures', async t => {
  const fake = createFakeIndexedDB(t);
  const id = imageJobResultId({id: 'job-preview-only'});
  await fake.seed('moonlight-image-jobs', 1, 'running', {keyPath: 'id'}, [
    {value: persistedJob('job-preview-only', 'failed', [
      {index: 0, status: 'failed', image: null, partial: {mime: 'image/png', blob: new Blob(['preview'])}},
    ])},
  ]);

  const snapshot = await readImageHistoryDeletionSnapshot(id);
  assert.equal(snapshot.historyCount, 0);
  assert.equal(snapshot.jobOnlyCount, 0);
  assert.equal(snapshot.previewOnly, true);
  assert.equal(snapshot.deletable, true);
  const result = await deleteImageHistoryRecord(snapshot);
  assert.equal(result.deleted, true);
  assert.deepEqual(fake.rows('moonlight-image-jobs', 'running'), []);
});
