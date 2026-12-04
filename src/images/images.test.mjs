import assert from 'node:assert/strict';
import {cloudUploadSignature, drainCloudUploads} from './images.mjs';
import test from 'node:test';
import {CLOUD_ORIGINAL_LOCKED} from '../history/history-download.mjs';
import {imageDownloadFilename, imageDownloadTimestamp} from './image-deck.mjs';
import {imageEndpointIdentity} from './image-jobs.mjs';
import {cacheImageFrameBlob, canGenerateImage, deleteImageHistorySelection, dispatchImageJob,
  loadHistoryDownloadOriginal, readImageHistoryForDisplay, saveProcessedImage, selectedImageHistoryFrames} from './images.mjs';

test('history records remain available when the job store cannot be read', async () => {
  const records = [{id: 'a'}, {id: 'b'}, {id: 'a'}];
  const snapshot = await readImageHistoryForDisplay({
    readHistory: async () => records,
    async readJobStatuses(ids) {
      assert.deepEqual(ids, ['a', 'b', 'open-job']);
      throw new Error('Job storage is blocked.');
    },
    jobIds: ['open-job'],
  });
  assert.deepEqual(snapshot.records, records);
  assert.equal(snapshot.statuses, null);
});

test('saving a denoise result creates a separate one-frame batch and queues cloud upload before refreshing history', async () => {
  const metadata = {
    prompt: 'Source prompt', model: 'original-model', provider: 'custom', seed: 'C001', language: 'ja',
    castNo: 'C001·0002', castId: 'cast-1', castSnapshot: {id: 'cast-1', seed: 'C001', selection: {hair: 'short'}},
    text: 'Source response', sources: [{url: 'https://example.test/source'}],
  };
  const source = Object.freeze({
    ...metadata, id: 'original-image', time: 1, imageIndices: [6], expectedFrameCount: 8,
    images: [new Blob(['source image'], {type: 'image/png'})], metrics: {totalTokens: 9},
    cloud: {manifestId: 'source-manifest'},
    processing: {kind: 'denoise', preset: 'gentle', ratio: 0.8, lambda: 0.0005, source: {id: 'earlier', frameIndex: 0}},
  });
  const png = new Blob(['denoised image'], {type: 'image/png'});
  const events = [];
  const upload = () => {};
  const staged = {saved: true};
  const beforeSave = Date.now();
  let stored;
  const saved = await saveProcessedImage(source, 6, png, {preset: 'custom', ratio: 0.73, lambda: 0.003}, {
    cloud: {enabled: true, ready: true, prepareUpload() {
      events.push('prepare upload');
      return upload;
    }},
    history: {async stage(record, limits, options) {
      events.push('stage');
      stored = record;
      assert.equal(limits.imageCount, 3);
      assert.equal(options.updateProviderFields, true);
      assert.deepEqual(options.completedFrameIndices, [0]);
      return staged;
    }},
    limits: {imageCount: 3},
    queueUpload(record, local, send) {
      events.push('queue upload');
      assert.ok(record === stored && local === staged && send === upload);
    },
    refreshHistory() { events.push('refresh history'); },
  });
  const {id, time, images, imageIndices, processing, ...copiedMetadata} = saved;
  assert.ok(saved === stored);
  assert.match(id, /^denoise-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.match(id, /^[A-Za-z0-9_-]{1,256}$/);
  assert.ok(time >= beforeSave && time <= Date.now());
  assert.deepEqual(copiedMetadata, metadata);
  assert.equal(images.length, 1);
  assert.ok(images[0] === png);
  assert.deepEqual(imageIndices, [0]);
  assert.deepEqual(processing, {kind: 'denoise', preset: 'custom', ratio: 0.73, lambda: 0.003,
    source: {id: 'original-image', frameIndex: 6}});
  assert.deepEqual(events, ['prepare upload', 'stage', 'queue upload', 'refresh history']);
});

test('saving a denoise result reports rejected local writes instead of treating them as saved', async () => {
  for (const {local, error, message} of [
    {local: {saved: false, disabled: true}, message: '本机生图历史已停用。可在保存与备份中启用。'},
    {local: {saved: false, overLimit: true}, message: '本机历史容量已满。可在保存与备份中调高上限。'},
    {error: new Error('Storage error'), message: '保存到历史失败，请重试。'},
  ]) {
    await assert.rejects(saveProcessedImage({id: 'source'}, 0, new Blob(['png'], {type: 'image/png'}),
      {preset: 'recommended', ratio: 0.6, lambda: 0.001}, {
        cloud: {enabled: false},
        history: {async save() {
          if (error) throw error;
          return local;
        }},
        limits: {imageCount: 3},
        refreshHistory() { assert.fail('Failed write must not refresh history'); },
      }), {denoiseHistorySaveMessage: message});
  }
});

test('image batch deletion submits each captured record and keeps skips and storage errors separate', async () => {
  const records = [
    {id: 'changed', historyKeys: [40]},
    {id: 'capped', historyKeys: [41], mirrored: true},
    {id: 'deleted', historyKeys: [42]},
  ];
  const checked = [];
  const storageError = new Error('Deletion markers are full.');
  const result = await deleteImageHistorySelection(records, {async remove(snapshot) {
    checked.push(snapshot.historyKeys[0]);
    if (snapshot.id === 'changed') return {changed: true};
    if (snapshot.id === 'capped') throw storageError;
    return {deleted: true};
  }});
  assert.deepEqual(checked, [40, 41, 42]);
  assert.deepEqual(result.deleted, ['deleted']);
  assert.deepEqual(result.changed, [records[0]]);
  assert.deepEqual(result.failed.map(({id}) => id), ['capped']);
  assert.ok(result.failed[0].error === storageError);
});

test('history downloads follow visible record order and slot order', () => {
  const records = [
    {id: 'new', time: 3_000, images: [new Blob(['new'])]},
    {id: 'skipped', time: 2_000, images: [new Blob(['skipped'])]},
    {id: 'old', time: 1_000, images: [new Blob(['first']), new Blob(['second'])], imageIndices: [2, 5]},
  ];
  const frames = selectedImageHistoryFrames(['old', 'new'], records);
  assert.deepEqual(frames.map(({record, slot, date}) => [record.id, slot, date.valueOf()]), [
    ['new', 0, 3_000], ['old', 0, 1_000], ['old', 1, 1_000],
  ]);
});

test('history archive names use local record time, sanitized seed, slot and original MIME', () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(imageDownloadTimestamp(date), '20260102-030405');
  const record = {seed: 'A /种_09' + 'Q'.repeat(40)};
  const seed = 'A---_09' + 'Q'.repeat(33);
  for (const [mime, extension] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'],
    ['image/gif', 'gif'], ['image/svg+xml', 'svg']]) {
    assert.equal(imageDownloadFilename(record, 2, mime, date), `moonlight-20260102-030405-${seed}-3.${extension}`);
  }
  assert.equal(imageDownloadFilename(record, 2, 'image/png'), `moonlight-${seed}-3.png`);
});

test('history uses the cloud original path and skips locked or disconnected frames without reading their previews', async () => {
  const preview = new Blob(['preview'], {type: 'image/webp'});
  const original = new Blob(['original'], {type: 'image/png'});
  const record = {images: [preview, original], cloud: {version: 1, manifestId: 'manifest', renditions: [{}]}};
  const calls = [];
  const cloud = {
    ready: true,
    image(_record, slot, tier) {
      calls.push([slot, tier]);
      return Promise.resolve(original);
    },
  };
  assert.ok(await loadHistoryDownloadOriginal(record, 0, cloud) === original);
  assert.ok(await loadHistoryDownloadOriginal(record, 1, cloud) === original);
  assert.deepEqual(calls, [[0, 'original']]);
  cloud.ready = false;
  assert.equal(await loadHistoryDownloadOriginal(record, 0, cloud), CLOUD_ORIGINAL_LOCKED);
  assert.deepEqual(calls, [[0, 'original']]);
  cloud.ready = true;
  cloud.image = () => Promise.reject(Object.assign(new Error('Disconnected'), {status: 401}));
  assert.equal(await loadHistoryDownloadOriginal(record, 0, cloud), CLOUD_ORIGINAL_LOCKED);
});

test('an already canceled history original read starts no cloud request', async () => {
  const record = {images: [new Blob(['preview'])], cloud: {version: 1, manifestId: 'manifest', renditions: [{}]}};
  let calls = 0;
  const result = loadHistoryDownloadOriginal(record, 0, {
    ready: true,
    image() {
      calls += 1;
      return new Blob(['original']);
    },
  }, {signal: AbortSignal.abort()});
  await assert.rejects(result, {name: 'AbortError'});
  assert.equal(calls, 0);
});

test('image generation requires a generated prompt, a ready resource and a model', () => {
  const drawnCast = {prompt: 'Rendered prompt', generated: false};
  const generatedCast = {prompt: 'Rendered prompt', generated: true};
  const legacyCast = {prompt: 'Rendered prompt'};

  assert.equal(canGenerateImage(drawnCast, true, 'image-model'), false);
  assert.equal(canGenerateImage(null, true, 'image-model'), false);
  assert.equal(canGenerateImage(generatedCast, true, 'image-model'), true);
  assert.equal(canGenerateImage(legacyCast, true, 'image-model'), true);
  assert.equal(canGenerateImage(generatedCast, false, 'image-model'), false);
  assert.equal(canGenerateImage(generatedCast, true, ''), false);
});

test('Studio reuses decoded frame data until a later attempt replaces it', async () => {
  const cache = new Map();
  const source = {base64: Buffer.from('decoded frame').toString('base64'), mime: 'image/png'};
  const first = cacheImageFrameBlob(cache, 2, source, true);
  const second = cacheImageFrameBlob(cache, 2, source, true);
  assert.equal(first, second);
  assert.equal(await first.text(), 'decoded frame');
  const replacementSource = {base64: Buffer.from('retried frame').toString('base64'), mime: 'image/png'};
  const replacement = cacheImageFrameBlob(cache, 2, replacementSource, true);
  assert.notEqual(replacement, first);
  assert.equal(await replacement.text(), 'retried frame');
  const historySource = {base64: Buffer.from('history thumbnail').toString('base64'), mime: 'image/png'};
  assert.equal(cacheImageFrameBlob(cache, 2, historySource), replacement);
});

test('manual cloud sync reports failed uploads after waiting for retained originals to retry', async () => {
  const original = new Blob(['original'], {type: 'image/png'});
  const failedRecord = {time: 1000, imageIndices: [0], images: [original]};
  const upload = async () => {};
  const failedUploads = new Map(['retained', 'changed', 'deleted', 'deleting', 'cached'].map(id => [id, {
    upload, signature: cloudUploadSignature(failedRecord),
  }]));
  const retained = {
    retained: {...failedRecord, id: 'retained', images: [original.slice(0, original.size, original.type)]},
    changed: {...failedRecord, id: 'changed', images: [new Blob(['different original'], {type: 'image/png'})]},
    deleting: {...failedRecord, id: 'deleting'},
    cached: {...failedRecord, id: 'cached', cloud: {id: 'cached-preview'}},
  };
  const events = [];
  const firstError = new Error('Upload failed before retaining an original');
  const retryError = new Error('Drive rejected the retry');
  let report;
  let pending = Promise.resolve();
  const result = await drainCloudUploads({
    watchUploads(listener) {
      report = listener;
      return () => { report = undefined; };
    },
    waitForUploads: () => {
      if (!events.length) report('in-flight', {id: 'in-flight', error: firstError});
      events.push('drain');
      return pending;
    },
    failedUploads,
    readRecord: async id => retained[id],
    canContinue: () => true,
    isDeleting: id => id === 'deleting',
    queueUpload(record, _staged, send) {
      assert.ok(send === upload, 'retry keeps the original account and consent binding');
      events.push(record.id);
      pending = new Promise(resolve => setImmediate(() => {
        events.push('retry finished');
        report(record.id, {id: record.id, error: retryError});
        resolve();
      }));
    },
  });
  assert.deepEqual(events, ['drain', 'retained', 'drain', 'retry finished']);
  assert.deepEqual(result.failedUploads.map(({id, error}) => [id, error.message]), [
    ['in-flight', firstError.message], ['retained', retryError.message],
  ]);
  assert.equal(report, undefined);
  for (const id of ['changed', 'deleted', 'cached']) assert.equal(failedUploads.has(id), false);
});

test('manual cloud sync retries an original held by the current job when local history is disabled', async () => {
  const original = new Blob(['original'], {type: 'image/png'});
  const batch = {id: 'current-job', time: 1000, imageIndices: [0], images: [original]};
  const upload = async record => {
    assert.equal(await record.images[0].text(), 'original');
  };
  const error = new Error('Network failure before retry');
  const failedUploads = new Map([[batch.id, {upload, signature: cloudUploadSignature(batch), error}]]);
  let report;
  let pending;
  const retried = [];
  const result = await drainCloudUploads({
    watchUploads(listener) {
      report = listener;
      return () => { report = undefined; };
    },
    async waitForUploads() {
      if (!pending) report(batch.id, {id: batch.id, error});
      await pending;
    },
    failedUploads,
    readRecord: async () => null,
    readJobRecord: id => id === batch.id ? batch : null,
    canContinue: () => true,
    isDeleting: () => false,
    queueUpload(record, _staged, send, retry) {
      assert.ok(send === upload, 'retry keeps the original account and consent binding');
      assert.equal(retry.fromHistory, false);
      retried.push(record.id);
      pending = send(record).then(() => report(record.id));
    },
  });
  assert.deepEqual(retried, ['current-job']);
  assert.deepEqual(result.failedUploads, []);
});

test('retry sends the current key to the captured endpoint with the original request inputs', async () => {
  const captured = {id: 'resource', provider: 'custom', config: {
    key: 'expired-key', format: 'openai', url: 'https://example.test/v1/generate',
  }};
  const options = {size: '1024x1536', n: 3};
  const references = [new File(['reference'], 'reference.png', {type: 'image/png'})];
  const editLayer = {type: 'mask', file: new File(['mask'], 'mask.png', {type: 'image/png'})};
  const snapshot = {resourceId: captured.id, resource: captured, endpointIdentity: imageEndpointIdentity(captured),
    model: 'original-model', options, references, editLayer, context: {prompt: 'Original prompt'}};
  const sent = [];
  let current = captured;
  const dispatch = {
    getResource: id => id === current.id ? current : undefined,
    async request(input, configs) {
      sent.push({input, config: configs.custom});
      if (configs.custom.key === 'expired-key') throw Object.assign(new Error('Unauthorized'), {status: 401});
      return {images: []};
    },
  };
  await assert.rejects(dispatchImageJob({snapshot}, dispatch), {status: 401});
  current = {...captured, config: {...captured.config, key: 'replacement-key', model: 'new-default'}};
  await dispatchImageJob({retried: true, snapshot}, dispatch);
  assert.deepEqual(sent.map(({config}) => [config.url, config.key]), [
    [captured.config.url, 'expired-key'], [captured.config.url, 'replacement-key'],
  ]);
  for (const {input} of sent) {
    assert.deepEqual(input, {provider: 'custom', model: 'original-model', prompt: 'Original prompt',
      options, references, editLayer});
  }

  current = {...current, config: {...current.config, url: 'https://example.test/v1/changed'}};
  await assert.rejects(dispatchImageJob({retried: true, snapshot}, dispatch));
  assert.equal(sent.length, 2, 'an endpoint change needs confirmation before any paid request');
});
