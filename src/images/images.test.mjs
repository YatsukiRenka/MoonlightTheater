import assert from 'node:assert/strict';
import test from 'node:test';
import {imageEndpointIdentity} from './image-jobs.mjs';
import {cacheImageFrameBlob, canGenerateImage, deleteImageHistorySelection, dispatchImageJob,
  downloadSelectedImageHistory, readImageHistoryForDisplay, saveProcessedImage} from './images.mjs';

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

test('batch download requests each selected original in order and continues after a failure', async () => {
  const calls = [];
  const images = ids => ids.map(id => ({id, images: Array.from({length: id === 'b' ? 2 : 1})}));
  const failed = await downloadSelectedImageHistory(['a', 'b'], images(['a', 'skipped', 'b']), async (record, slot) => {
    calls.push(`start ${record.id}/${slot}`);
    await Promise.resolve();
    if (record.id === 'a') throw new Error('No original');
    calls.push(`done ${record.id}/${slot}`);
  });
  assert.equal(failed, 1);
  assert.deepEqual(calls, ['start a/0', 'start b/0', 'done b/0', 'start b/1', 'done b/1']);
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
