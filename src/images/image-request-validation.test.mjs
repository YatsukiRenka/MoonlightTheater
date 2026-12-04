import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateImage} from './image-client.mjs';
import {lang, setLanguage, t} from '../ui/i18n.mjs';

const origin = 'https://moonlight.example';

function resource(provider, model) {
  return {[provider]: {key: 'fixture-key', model, models: [model], region: 'intl'}};
}

function imageRequest(provider, model, prompt, extra = {}) {
  return {provider, model, aspect: 'auto', prompt, ...extra};
}

function referenceFile(name, onRead = () => {}) {
  const file = new File([Uint8Array.of(1)], name, {type: 'image/png'});
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: async () => {
      onRead();
      return Uint8Array.of(1).buffer;
    },
  });
  return file;
}

function failingSend(calls) {
  return async (url, init) => {
    calls.push({url, init});
    return new Response(null, {status: 500});
  };
}

function assertLimit(error, limit) {
  assert.ok(error.message.includes(String(limit)), `expected prompt error to include ${limit}, received ${error.message}`);
  return true;
}

test('aborting during the first Seedream reference read stops later reads and sending', async () => {
  const controller = new AbortController();
  const reads = [];
  const calls = [];
  const references = [
    referenceFile('first.png', () => {
      reads.push('first.png');
      controller.abort();
    }),
    referenceFile('second.png', () => reads.push('second.png')),
  ];
  const model = 'doubao-seedream-5-5-261028';

  await assert.rejects(generateImage(imageRequest('seedream', model, 'A character', {references}), resource('seedream', model), null, {
    origin,
    signal: controller.signal,
    send: failingSend(calls),
  }), {name: 'AbortError'});

  assert.deepEqual(reads, ['first.png']);
  assert.equal(calls.length, 0);
});

test('MiniMax accepts 1,500 Unicode code points and rejects 1,501 before reading references', async () => {
  const model = 'image-01';
  const resources = resource('minimax', model);
  const prompt = '😀'.repeat(1500);
  const reads = [];
  const calls = [];
  const validReference = referenceFile('valid.png', () => reads.push('valid.png'));

  await assert.rejects(generateImage(imageRequest('minimax', model, prompt, {references: [validReference]}), resources, null, {
    origin,
    send: failingSend(calls),
  }));

  assert.equal(reads.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].init.body).prompt, prompt);

  const rejectedReads = [];
  const rejectedCalls = [];
  const overLimit = '😀'.repeat(1501);
  await assert.rejects(generateImage(imageRequest('minimax', model, overLimit, {
    references: [referenceFile('rejected.png', () => rejectedReads.push('rejected.png'))],
  }), resources, null, {
    origin,
    send: failingSend(rejectedCalls),
  }), error => assertLimit(error, 1500));

  assert.equal(rejectedReads.length, 0);
  assert.equal(rejectedCalls.length, 0);
});

test('provider prompt limit errors use the selected page language and include the limit', async () => {
  const previousLanguage = lang;
  const model = 'image-01';
  const resources = resource('minimax', model);

  try {
    for (const language of ['zh', 'en', 'ja']) {
      setLanguage(language);
      await assert.rejects(generateImage(imageRequest('minimax', model, 'x'.repeat(1501)), resources, null, {
        origin,
        send: async () => assert.fail('over-limit prompt must fail before sending'),
      }), error => {
        assert.equal(error.message, t('提示词不得超过 {limit} 个字符。', {limit: 1500}));
        return true;
      });
    }
  } finally {
    setLanguage(previousLanguage);
  }
});

test('DashScope enforces Wan 2.7 and Z-Image prompt boundaries before reference reads', async () => {
  const wanModel = 'wan2.7-image-pro';
  const wanResources = resource('dashscope', wanModel);
  const wanReads = [];
  const wanCalls = [];

  await assert.rejects(generateImage(imageRequest('dashscope', wanModel, 'w'.repeat(5000), {
    references: [referenceFile('wan.png', () => wanReads.push('wan.png'))],
  }), wanResources, null, {
    origin,
    send: failingSend(wanCalls),
  }));

  assert.equal(wanReads.length, 1);
  assert.equal(wanCalls.length, 1);

  const wanRejectedReads = [];
  const wanRejectedCalls = [];
  await assert.rejects(generateImage(imageRequest('dashscope', wanModel, 'w'.repeat(5001), {
    references: [referenceFile('wan-rejected.png', () => wanRejectedReads.push('wan-rejected.png'))],
  }), wanResources, null, {
    origin,
    send: failingSend(wanRejectedCalls),
  }), error => assertLimit(error, 5000));

  assert.equal(wanRejectedReads.length, 0);
  assert.equal(wanRejectedCalls.length, 0);

  const zImageModel = 'z-image-turbo';
  const zImageResources = resource('dashscope', zImageModel);
  const zImageCalls = [];
  await assert.rejects(generateImage(imageRequest('dashscope', zImageModel, 'z'.repeat(800)), zImageResources, null, {
    origin,
    send: failingSend(zImageCalls),
  }));
  assert.equal(zImageCalls.length, 1);

  const zImageRejectedReads = [];
  const zImageRejectedCalls = [];
  await assert.rejects(generateImage(imageRequest('dashscope', zImageModel, 'z'.repeat(801), {
    references: [referenceFile('z-rejected.png', () => zImageRejectedReads.push('z-rejected.png'))],
  }), zImageResources, null, {
    origin,
    send: failingSend(zImageRejectedCalls),
  }), error => assertLimit(error, 800));

  assert.equal(zImageRejectedReads.length, 0);
  assert.equal(zImageRejectedCalls.length, 0);
});

test('NovelAI quality suffix counts toward the application prompt limit before reference reads', async () => {
  const model = 'nai-diffusion-5-full';
  const reads = [];
  const calls = [];

  await assert.rejects(generateImage(imageRequest('novelai', model, 'n'.repeat(16000), {
    options: {qualityPresetId: 'standard'},
    references: [referenceFile('novelai.png', () => reads.push('novelai.png'))],
  }), resource('novelai', model), null, {
    origin,
    send: failingSend(calls),
  }), error => assertLimit(error, 16000));

  assert.equal(reads.length, 0);
  assert.equal(calls.length, 0);
});
