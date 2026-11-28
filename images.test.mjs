import assert from 'node:assert/strict';
import test from 'node:test';
import {imageEndpointIdentity} from './image-jobs.mjs';
import {cacheImageFrameBlob, canGenerateImage, dispatchImageJob} from './images.mjs';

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
