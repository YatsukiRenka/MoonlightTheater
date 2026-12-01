import assert from 'node:assert/strict';
import test from 'node:test';
import {imageEndpointIdentity} from './image-jobs.mjs';
import {cacheImageFrameBlob, canGenerateImage, deleteImageHistorySelection, dispatchImageJob,
  downloadSelectedImageHistory, readImageHistoryForDisplay} from './images.mjs';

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
