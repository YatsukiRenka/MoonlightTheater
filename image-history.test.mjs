import assert from 'node:assert/strict';
import test from 'node:test';
import {migrateImageJobResultId} from './image-jobs.mjs';
import {historyRecord, imageHistoryContainsOriginals, mergeCloudImageHistory, mergeImageHistory, pruneImageHistory,
  readImageHistoryRecord, releaseStagedCloudImageHistory, retainImageHistory, saveImageHistory, saveImageJobHistory, stageCloudImageHistory,
  withCurrentImageHistoryOriginals} from './image-history.mjs';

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

test('counts stable history ID as durable only when original bytes and frame indices match', async () => {
  const original = {id: 'image-job:job-1:2', images: [new Blob(['complete original'])], imageIndices: [1]};
  const fullCopy = {id: original.id, images: [new Blob(['complete original'])], imageIndices: [1]};
  const thumbnailOnly = {id: original.id, images: [new Blob(['thumb'])], imageIndices: [1]};
  const wrongFrame = {id: original.id, images: [new Blob(['complete original'])], imageIndices: [0]};

  assert.equal(await imageHistoryContainsOriginals(original, fullCopy), true);
  assert.equal(await imageHistoryContainsOriginals(original, thumbnailOnly), false);
  assert.equal(await imageHistoryContainsOriginals(original, wrongFrame), false);
  assert.equal(await imageHistoryContainsOriginals(original, {...fullCopy, id: 'other-record'}), false);
});

test('does not release an original if its History row is evicted or replaced during the byte comparison', async t => {
  const original = {id: 'batch', images: [new Blob(['original'])], imageIndices: [1]};
  const before = {...original, images: [new Blob(['original'])], storageVersion: 'original-version'};
  let after = before;
  function request(result) {
    const read = {};
    queueMicrotask(() => {
      read.result = result;
      read.onsuccess();
    });
    return read;
  }
  const objectStore = () => ({
    openCursor: () => request({primaryKey: 1, value: before}),
    get(key) {
      assert.equal(key, 1);
      return request(after);
    },
  });
  replaceGlobal(t, 'indexedDB', {open: () => request({close() {}, transaction: () => ({objectStore})})});

  let releases = 0;
  const release = () => { releases++; };
  assert.equal(await withCurrentImageHistoryOriginals(original, release), true);
  after = undefined;
  assert.equal(await withCurrentImageHistoryOriginals(original, release), false);
  after = {...before, storageVersion: 'new-version', images: [new Blob(['preview'])]};
  assert.equal(await withCurrentImageHistoryOriginals(original, release), false);
  assert.equal(releases, 1);
});

test('reads legacy image-job IDs as gallery-safe batch IDs and matches the old local record', async () => {
  const legacy = {id: 'image-job:job-1:2', images: [new Blob(['original'])], imageIndices: [1]};
  const migrated = historyRecord(legacy);
  const migratedId = migrateImageJobResultId(legacy.id);

  assert.equal(migrated.id, migratedId);
  assert.match(migrated.id, /-2$/);
  assert.match(migrated.id, /^[A-Za-z0-9_-]{1,256}$/);
  assert.equal(await imageHistoryContainsOriginals({...legacy, id: migratedId}, legacy), true);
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
    removed: [], added: [], migrated: [],
    summary: {added: 0, duplicates: 0, skipped: 0, removed: 0, total: 0},
  });
});

test('skips an import that cannot fit by itself without evicting existing history', () => {
  const result = retainImageHistory([cache], [record('oversized', 11, 3)], limits);
  assert.deepEqual(keptIds([cache], result), ['cache']);
  assert.equal(result.summary.skipped, 1);
});

test('ordinary save rejects a batch that cannot fit by itself', async () => {
  await assert.rejects(saveImageHistory({id: 'oversized', images: [new Blob(['12345678901'])]}, limits),
    {message: '图片超过生图记录的存储上限。'});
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
  assert.deepEqual(active, {added: 0, duplicates: 0, skipped: 1, removed: 0, total: 4});
  assert.deepEqual([...rows.values()].map(row => row.id), ['upload-1', 'upload-2', 'upload-3', 'upload-4']);

  held.shift();
  const ended = await mergeImageHistory([imported], capacity);
  assert.deepEqual(ended, {added: 1, duplicates: 0, skipped: 0, removed: 1, total: 4});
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

test('without Web Locks, retention serializes within the tab and respects its upload claim', async t => {
  const {rows} = mockHistoryWithActiveUploads(t, {webLocks: false});
  const capacity = {imageCount: 1, imageBytes: 8};
  const original = backupRecord('local-upload', 8, 1);
  assert.equal((await stageCloudImageHistory(original, capacity)).saved, true);
  const [saved, pruned] = await Promise.all([
    saveImageHistory(backupRecord('another-job', 8, 2), capacity),
    pruneImageHistory({...capacity, imageCount: 0}),
  ]);
  assert.equal(saved.saved, false);
  assert.equal(pruned.removed, 0);
  assert.deepEqual([...rows.values()].map(row => row.id), ['local-upload']);
  await releaseStagedCloudImageHistory(original.id);
  assert.equal((await pruneImageHistory({...capacity, imageCount: 0})).removed, 1);
  assert.equal(rows.size, 0);
});
