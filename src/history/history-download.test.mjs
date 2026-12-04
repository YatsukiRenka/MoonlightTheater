import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';

import {
  CLOUD_ORIGINAL_LOCKED,
  downloadHistorySelection,
} from './history-download.mjs';
import {loadHistoryDownloadOriginal} from '../images/images.mjs';

const zipFilename = 'moonlight-images-20261204-120000.zip';

function makeItem(id, source = 'local') {
  return { id, source, date: new Date('2026-12-04T04:00:00.000Z') };
}

function makeImage(id, size = 1) {
  return new Blob([new Uint8Array(size).fill(id.charCodeAt(0))], { type: 'image/png' });
}

async function readStoredEntries(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = [];
  let offset = 0;

  while (view.getUint32(offset, true) === 0x04034b50) {
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));

    entries.push({
      flags,
      method,
      name,
      data: Array.from(bytes.subarray(dataStart, dataStart + size)),
    });
    offset = dataStart + size;
  }

  return entries;
}

function makeDependencies(overrides = {}) {
  return {
    loadOriginal: async item => makeImage(item.id),
    entryName: item => `${item.id}.png`,
    zipFilename,
    downloadSingle: async () => 'single-download',
    downloadZip: () => {},
    notify: () => {},
    ...overrides,
  };
}

test('one selected image uses existing single-image download path', async () => {
  const item = makeItem('a');
  const signal = new AbortController().signal;
  let singleCall;
  let originalCalls = 0;
  const notifications = [];

  const result = await downloadHistorySelection([item], makeDependencies({
    signal,
    loadOriginal: async () => {
      originalCalls += 1;
    },
    downloadSingle: async (...args) => {
      singleCall = args;
      return 'single-download';
    },
    notify: (...args) => notifications.push(args),
  }));

  assert.equal(result, 'single-download');
  assert.equal(originalCalls, 0);
  assert.ok(singleCall[0] === item);
  assert.ok(singleCall[1].signal === signal);
  assert.deepEqual(notifications, []);
});

test('local and cloud originals are packed in order before one ZIP download', async () => {
  const items = [makeItem('a', 'local'), makeItem('b', 'cloud')];
  const loaded = [];
  const downloads = [];
  const notifications = [];
  const progress = [];

  const result = await downloadHistorySelection(items, makeDependencies({
    loadOriginal: async item => {
      loaded.push(item.source);
      return makeImage(item.id);
    },
    downloadZip: (blob, filename) => {
      assert.deepEqual(loaded, ['local', 'cloud']);
      downloads.push({ blob, filename });
    },
    notify: (...args) => notifications.push(args),
    onProgress: value => progress.push(value),
  }));

  assert.deepEqual(loaded, ['local', 'cloud']);
  assert.deepEqual(progress, [
    { done: 0, total: 2 },
    { done: 1, total: 2 },
    { done: 2, total: 2 },
  ]);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, zipFilename);
  const entries = await readStoredEntries(downloads[0].blob);
  assert.deepEqual(entries.map(entry => entry.name), ['a.png', 'b.png']);
  assert.deepEqual(entries.map(entry => entry.data), [[97], [98]]);
  assert.ok(entries.every(entry => entry.method === 0));
  assert.ok(entries.every(entry => (entry.flags & 0x0800) !== 0));
  assert.deepEqual(notifications, [['success', '已下载 {n} 张图片。', { n: 2 }]]);
  assert.equal(result.downloaded, 2);
  assert.equal(result.aborted, false);
});

test('locked cloud originals are skipped and counted in warning', async () => {
  const items = [makeItem('a'), makeItem('b')];
  const downloads = [];
  const notifications = [];

  const result = await downloadHistorySelection(items, makeDependencies({
    loadOriginal: async item => item.id === 'a' ? makeImage(item.id) : CLOUD_ORIGINAL_LOCKED,
    downloadZip: (blob, filename) => downloads.push({ blob, filename }),
    notify: (...args) => notifications.push(args),
  }));

  assert.equal(downloads.length, 1);
  assert.deepEqual((await readStoredEntries(downloads[0].blob)).map(entry => entry.name), ['a.png']);
  assert.equal(result.downloaded, 1);
  assert.equal(result.cloudSkipped, 1);
  assert.deepEqual(notifications, [[
    'warning',
    '已下载 {n} 张；{m} 张云端原图需要先解锁云图库才能下载。',
    { n: 1, m: 1 },
  ]]);
});

test('abort during packing starts no downloads and shows no toast', async () => {
  const controller = new AbortController();
  const downloads = [];
  const notifications = [];
  const progress = [];

  const result = await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      signal: controller.signal,
      downloadZip: (...args) => downloads.push(args),
      notify: (...args) => notifications.push(args),
      onProgress: value => {
        progress.push(value);
        if (value.done === 1) {
          controller.abort();
        }
      },
    }),
  );

  assert.equal(result.aborted, true);
  assert.deepEqual(downloads, []);
  assert.deepEqual(notifications, []);
  assert.deepEqual(progress.at(-1), { done: 1, total: 2 });
});

test('abort during a cloud original stops waiting and ignores its late result', async () => {
  const controller = new AbortController();
  const items = ['a', 'b'].map(id => ({
    ...makeItem(id, 'cloud'),
    record: {id, images: [makeImage(id)], cloud: {version: 1, manifestId: id, renditions: [{}]}},
    slot: 0,
  }));
  const calls = [];
  const downloads = [];
  const notifications = [];
  let resolveDriveImage;
  const pendingDriveImage = new Promise(resolve => {
    resolveDriveImage = resolve;
  });
  const cloud = {
    ready: true,
    image(record, slot, tier) {
      calls.push([record.id, slot, tier, arguments.length]);
      return pendingDriveImage;
    },
  };

  const resultPromise = downloadHistorySelection(items, makeDependencies({
    signal: controller.signal,
    loadOriginal: ({record, slot}, {signal}) => loadHistoryDownloadOriginal(record, slot, cloud, {signal}),
    downloadSingle: (...args) => downloads.push(args),
    downloadZip: (...args) => downloads.push(args),
    notify: (...args) => notifications.push(args),
  }));

  await nextTurn();
  assert.deepEqual(calls, [['a', 0, 'original', 3]]);
  controller.abort();
  const result = await Promise.race([resultPromise, nextTurn()]);

  assert.equal(result?.aborted, true, 'cancellation must stop waiting before the cloud request settles');
  assert.equal(downloads.length, 0);
  assert.deepEqual(notifications, []);

  resolveDriveImage(makeImage('a'));
  await nextTurn();

  assert.equal(calls.length, 1);
  assert.equal(downloads.length, 0);
  assert.deepEqual(notifications, []);
});

test('no obtainable images produces an error and starts no download', async () => {
  const downloads = [];
  const notifications = [];

  const result = await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      loadOriginal: async item => item.id === 'a' ? CLOUD_ORIGINAL_LOCKED : null,
      downloadZip: (...args) => downloads.push(args),
      notify: (...args) => notifications.push(args),
    }),
  );

  assert.equal(result.downloaded, 0);
  assert.equal(result.cloudSkipped, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(downloads, []);
  assert.deepEqual(notifications, [['error', '没有可下载的原图。', { n: 0, m: 2 }]]);
});

test('split archives receive part names and preserve every selected entry', async () => {
  const downloads = [];
  const result = await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      loadOriginal: async item => makeImage(item.id, 16),
      downloadZip: (blob, filename) => downloads.push({ blob, filename }),
      archiveOptions: { maxEntries: 1 },
    }),
  );

  assert.equal(result.archives, 2);
  assert.deepEqual(downloads.map(download => download.filename), [
    'moonlight-images-20261204-120000-part1.zip',
    'moonlight-images-20261204-120000-part2.zip',
  ]);
  const names = [];
  for (const download of downloads) {
    names.push(...(await readStoredEntries(download.blob)).map(entry => entry.name));
  }
  assert.deepEqual(names, ['a.png', 'b.png']);
});

test('duplicate selected names receive numeric suffix before extension', async () => {
  const downloads = [];

  await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      entryName: () => 'same.png',
      downloadZip: (blob, filename) => downloads.push({ blob, filename }),
    }),
  );

  const entries = await readStoredEntries(downloads[0].blob);
  assert.deepEqual(entries.map(entry => entry.name), ['same.png', 'same-2.png']);
});

test('transport AbortError without signal cancellation counts as frame failure', async () => {
  const downloads = [];
  const notifications = [];

  const result = await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      loadOriginal: async item => {
        if (item.id === 'a') {
          const error = new Error('original request timed out');
          error.name = 'AbortError';
          throw error;
        }
        return makeImage(item.id);
      },
      downloadZip: (blob, filename) => downloads.push({ blob, filename }),
      notify: (...args) => notifications.push(args),
    }),
  );

  assert.equal(result.aborted, false);
  assert.equal(result.downloaded, 1);
  assert.equal(result.failed, 1);
  assert.equal(downloads.length, 1);
  assert.deepEqual(notifications, [['warning', '已下载 {n} 张；{m} 张未能下载。', { n: 1, m: 1 }]]);
});

test('a blob stream failure skips that original and packs later originals', async () => {
  class FailedStreamBlob extends Blob {
    stream() {
      throw new Error('stream read failed');
    }
  }

  const downloads = [];
  const notifications = [];
  const result = await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      loadOriginal: async item => item.id === 'a'
        ? new FailedStreamBlob(['bad'], { type: 'image/png' })
        : makeImage(item.id),
      downloadZip: (blob, filename) => downloads.push({ blob, filename }),
      notify: (...args) => notifications.push(args),
    }),
  );

  assert.equal(result.downloaded, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual((await readStoredEntries(downloads[0].blob)).map(entry => entry.name), ['b.png']);
  assert.deepEqual(notifications, [['warning', '已下载 {n} 张；{m} 张未能下载。', { n: 1, m: 1 }]]);
});

test('synchronous ZIP download failures produce an error when none start', async () => {
  const notifications = [];
  const result = await downloadHistorySelection(
    [makeItem('a'), makeItem('b')],
    makeDependencies({
      downloadZip: () => {
        throw new Error('download could not start');
      },
      notify: (...args) => notifications.push(args),
    }),
  );

  assert.equal(result.downloaded, 0);
  assert.equal(result.failed, 2);
  assert.deepEqual(notifications, [['error', '没有可下载的原图。', { n: 0, m: 2 }]]);
});
