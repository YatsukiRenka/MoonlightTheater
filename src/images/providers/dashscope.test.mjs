import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dashscopeDimensions,
  dashscopeImageProvider,
  dashscopeModelCapabilities,
} from './dashscope.mjs';

const resource = {key: 'test-key', region: 'cn'};
const resultNetworkMessage = '结果图所在的存储不允许网页读取（多见于新加坡地域）。可改用北京地域的密钥。';
const moderationMessage = '接口因内容安全规则拒绝了提示词或参考图片。请调整内容后重试。';

function deferredResponse(response) {
  return async () => response;
}

async function flushMicrotasks() {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function makeImageDownloader(calls = []) {
  return async (url, networkMessage, generationURL) => {
    calls.push({url, networkMessage, generationURL});
    return new Blob([url], {type: 'image/png'});
  };
}

test('DashScope model verification filters supported images and falls back when none remain', async () => {
  const calls = [];
  const request = async call => {
    calls.push(call);
    return {data: [
      {id: 'qwen-image-2.0'},
      {id: 'qwen-image-2.0-pro-2026-03-03'},
      {id: 'qwen-image-2.1-pro'},
      {id: 'wan2.7-image-pro'},
      {id: 'z-image-turbo'},
      {id: 'text-embedding-v1'},
    ]};
  };

  const models = await dashscopeImageProvider.verify({resource}, request);
  assert.deepEqual(models, [
    'qwen-image-2.0',
    'qwen-image-2.0-pro-2026-03-03',
    'wan2.7-image-pro',
    'z-image-turbo',
  ]);
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/models');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');

  const singaporeModels = await dashscopeImageProvider.verify({resource: {...resource, region: 'intl'}}, async () => ({
    data: [{id: 'text-embedding-v1'}],
  }));
  assert.equal(dashscopeImageProvider.modelListURL({region: 'intl'}), 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models');
  assert.deepEqual(singaporeModels, [
    'qwen-image-2.0',
    'qwen-image-2.0-pro',
    'qwen-image-max',
    'qwen-image-edit-plus',
    'qwen-image-edit-max',
    'z-image-turbo',
    'qwen-image-3.0',
    'qwen-image-3.0-pro',
    'wan2.7-image',
    'wan2.7-image-pro',
  ]);
});

test('DashScope dimension mapping preserves ratio, model pixel limits, and 16-pixel increments', () => {
  const cases = [
    {model: 'qwen-image-2.0', ratio: '1:1', tier: '1K', min: 512 * 512, max: 2048 * 2048},
    {model: 'qwen-image-2.0-pro', ratio: '16:9', tier: '2K', min: 512 * 512, max: 2048 * 2048},
    {model: 'qwen-image-3.0-pro', ratio: '9:16', tier: '2K', min: 512 * 512, max: 2048 * 2048},
    {model: 'wan2.7-image-pro', ratio: '4:3', tier: '1K', min: 768 * 768, max: 2048 * 2048},
    {model: 'z-image-turbo', ratio: '2:3', tier: '2K', min: 512 * 512, max: 2048 * 2048},
  ];

  for (const entry of cases) {
    const {width, height} = dashscopeDimensions(entry.model, entry.ratio, entry.tier);
    const requestedRatio = Number(entry.ratio.split(':')[0]) / Number(entry.ratio.split(':')[1]);
    assert.equal(width % 16, 0, entry.model + ' width should be multiple of 16');
    assert.equal(height % 16, 0, entry.model + ' height should be multiple of 16');
    assert.ok(width * height >= entry.min, entry.model + ' should meet minimum pixel area');
    assert.ok(width * height <= entry.max, entry.model + ' should stay within maximum pixel area');
    assert.ok(Math.abs(width / height - requestedRatio) < 0.025, entry.model + ' should preserve requested aspect ratio');
  }

  assert.deepEqual(dashscopeDimensions('qwen-image-2.0', '1:1', '1K'), {width: 1024, height: 1024});
  assert.deepEqual(dashscopeDimensions('qwen-image-2.0', '1:1', '2K'), {width: 2048, height: 2048});
});

test('DashScope capability table follows each model family count and reference limits', () => {
  assert.deepEqual(dashscopeModelCapabilities('qwen-image-2.0'), {
    maxImages: 6,
    minReferences: 0,
    maxReferences: 3,
  });
  assert.deepEqual(dashscopeModelCapabilities('qwen-image-edit-plus'), {
    maxImages: 4,
    minReferences: 1,
    maxReferences: 3,
  });
  assert.deepEqual(dashscopeModelCapabilities('qwen-image-3.0-pro'), {
    maxImages: 6,
    minReferences: 0,
    maxReferences: 3,
  });
  assert.deepEqual(dashscopeModelCapabilities('wan2.7-image-pro'), {
    maxImages: 4,
    minReferences: 0,
    maxReferences: 9,
  });
  assert.deepEqual(dashscopeModelCapabilities('z-image-turbo'), {
    maxImages: 1,
    minReferences: 0,
    maxReferences: 0,
  });
});

test('DashScope sync models send multimodal content and download image URLs as Blobs', async () => {
  const cases = [
    {model: 'qwen-image-2.0', n: 2, expectedN: 2, refs: ['ref-a', 'ref-b']},
    {model: 'qwen-image-edit-plus', n: 8, expectedN: 4, refs: ['ref-a', 'ref-b']},
    {model: 'qwen-image-max', n: 3, expectedN: 3, refs: []},
    {model: 'z-image-turbo', n: 4, expectedN: 1, refs: []},
  ];

  for (const entry of cases) {
    const calls = [];
    const downloads = [];
    const dataURLs = entry.refs.map(name => 'data:image/png;base64,' + name);
    const request = async call => {
      calls.push(call);
      return {output: {choices: [{message: {content: [{image: 'https://bucket.invalid/result.png'}]}}]}};
    };
    const result = await dashscopeImageProvider.generate({
      resource,
      model: entry.model,
      prompt: 'cinematic portrait',
      options: {aspectRatio: '4:3', imageSize: '1K', n: entry.n, promptExtend: false},
      references: entry.refs,
      referenceDataURLs: async () => dataURLs,
      downloadImage: makeImageDownloader(downloads),
    }, request);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');
    assert.equal(calls[0].init.headers['X-DashScope-Async'], undefined);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, entry.model);
    assert.deepEqual(body.input.messages[0].content, [
      ...dataURLs.map(image => ({image})),
      {text: 'cinematic portrait'},
    ]);
    assert.equal(body.parameters.n, entry.expectedN);
    assert.equal(body.parameters.size, '1184*880');
    assert.equal(body.parameters.prompt_extend, false);
    assert.equal(body.parameters.watermark, false);
    assert.equal(result.images.length, 1);
    assert.ok(result.images[0] instanceof Blob);
    assert.equal(downloads[0].networkMessage, resultNetworkMessage);
    assert.equal(downloads[0].generationURL, calls[0].url);
  }
});

test('DashScope sync response uses first choice and caps downloads at requested image count', async () => {
  const urls = [
    'https://bucket.invalid/first.png',
    'https://bucket.invalid/second.png',
    'https://bucket.invalid/third.png',
    'https://bucket.invalid/other-choice.png',
  ];
  const response = {output: {choices: [
    {message: {content: urls.slice(0, 3).map(image => ({image}))}},
    {message: {content: [{image: urls[3]}]}},
  ]}};
  const downloadedURLs = [];
  let activeDownloads = 0;
  let maxActiveDownloads = 0;
  const result = await dashscopeImageProvider.generate({
    resource,
    model: 'qwen-image-2.0',
    prompt: 'three candidates',
    options: {n: 2},
    downloadImage: async url => {
      downloadedURLs.push(url);
      activeDownloads += 1;
      maxActiveDownloads = Math.max(maxActiveDownloads, activeDownloads);
      await Promise.resolve();
      activeDownloads -= 1;
      return new Blob([url], {type: 'image/png'});
    },
  }, deferredResponse(response));

  assert.deepEqual(downloadedURLs, urls.slice(0, 2));
  assert.equal(maxActiveDownloads, 1);
  assert.equal(result.images.length, 2);
  assert.ok(result.images[0] instanceof Blob);
  assert.ok(result.images[1] instanceof Blob);
});

test('DashScope keeps successful image slots when one sequential download fails', async () => {
  const urls = [
    'https://bucket.invalid/good-first.png',
    'https://bucket.invalid/failed.png',
    'https://bucket.invalid/good-last.png',
  ];
  const downloadFailure = new TypeError('Network failed');
  const downloadedURLs = [];
  const response = {output: {choices: [{message: {content: urls.map(image => ({image}))}}]}};
  const result = await dashscopeImageProvider.generate({
    resource,
    model: 'qwen-image-2.0',
    prompt: 'keep completed images',
    options: {n: 3},
    downloadImage: async url => {
      downloadedURLs.push(url);
      if (url === urls[1]) throw downloadFailure;
      return new Blob([url], {type: 'image/png'});
    },
  }, deferredResponse(response));

  assert.deepEqual(downloadedURLs, urls);
  assert.ok(result.images[0] instanceof Blob);
  assert.equal(result.images[1], null);
  assert.ok(result.images[2] instanceof Blob);
  assert.ok(result.failure === downloadFailure, 'partial result keeps first download failure');
});

test('DashScope async Qwen and Wan models send enable header, then poll until task succeeds', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const models = [
    {model: 'qwen-image-3.0-pro', expectedN: 6},
    {model: 'wan2.7-image', expectedN: 4},
  ];

  for (const entry of models) {
    const calls = [];
    const pollTimes = [];
    const startTime = Date.now();
    let polls = 0;
    const request = async call => {
      calls.push(call);
      if (call.init.method === 'POST') return {output: {task_id: 'task-1'}};
      polls += 1;
      pollTimes.push(Date.now());
      if (polls === 1) return {output: {task_status: 'RUNNING'}};
      return {output: {task_status: 'SUCCEEDED', choices: [{message: {content: [{image: 'https://bucket.invalid/async.png'}]}}]}};
    };
    const resultPromise = dashscopeImageProvider.generate({
      resource,
      model: entry.model,
      prompt: 'quiet landscape',
      options: {aspectRatio: '1:1', imageSize: '2K', n: 8, promptExtend: true},
      downloadImage: makeImageDownloader(),
    }, request);

    await flushMicrotasks();
    t.mock.timers.tick(500);
    await flushMicrotasks();
    t.mock.timers.tick(750);
    await flushMicrotasks();
    const result = await resultPromise;

    assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/image-generation/generation');
    assert.equal(calls[0].init.headers['X-DashScope-Async'], 'enable');
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body.input.messages[0].content, [{text: 'quiet landscape'}]);
    assert.equal(body.parameters.n, entry.expectedN);
    assert.equal(body.parameters.prompt_extend, true);
    assert.equal(calls[1].url, 'https://dashscope.aliyuncs.com/api/v1/tasks/task-1');
    assert.equal(calls[1].init.method, 'GET');
    assert.deepEqual(pollTimes.map((time, index) => index === 0 ? time - startTime : time - pollTimes[index - 1]), [500, 750]);
    assert.equal(result.images.length, 1);
    assert.ok(result.images[0] instanceof Blob);
  }
});

test('DashScope async task failure maps moderation response and preserves raw response', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const failureResponse = {output: {
    task_status: 'FAILED',
    code: 'DataInspectionFailed',
    message: 'blocked by moderation',
  }};
  const request = async call => call.init.method === 'POST'
    ? {output: {task_id: 'task-fail'}}
    : failureResponse;
  const promise = dashscopeImageProvider.generate({
    resource,
    model: 'qwen-image-3.0',
    prompt: 'unsafe prompt',
    downloadImage: makeImageDownloader(),
  }, request);

  await flushMicrotasks();
  t.mock.timers.tick(500);
  await flushMicrotasks();
  const result = await promise;
  assert.deepEqual(result.failure, {
    code: 'DataInspectionFailed',
    messageKey: moderationMessage,
  });
  assert.equal(result.response.output.message, 'blocked by moderation');
  assert.deepEqual(dashscopeImageProvider.error({code: 'InvalidApiKey', message: 'bad'}, 401), {
    status: 401,
    code: 'InvalidApiKey',
  });
  assert.deepEqual(dashscopeImageProvider.error({code: 'Throttling'}, 429), {
    status: 429,
    code: 'Throttling',
  });
});

test('DashScope polling abort sends a detached cancellation request', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const controller = new AbortController();
  const calls = [];
  const request = async call => {
    calls.push(call);
    return call.init.method === 'POST' ? {output: {task_id: 'task-abort'}} : undefined;
  };
  const promise = dashscopeImageProvider.generate({
    resource,
    model: 'wan2.7-image-pro',
    prompt: 'cancel me',
    signal: controller.signal,
  }, request);

  await flushMicrotasks();
  controller.abort();
  await assert.rejects(promise, {name: 'AbortError'});
  await flushMicrotasks();
  const cancel = calls.find(call => call.url.endsWith('/api/v1/tasks/task-abort/cancel'));
  assert.ok(cancel, 'abort should request provider task cancellation');
  assert.equal(cancel.init.method, 'POST');
  assert.equal(cancel.detached, true);
  assert.equal(cancel.responseType, 'none');
  assert.equal(cancel.init.signal, undefined);
});

test('DashScope polling backoff grows by 1.5 and caps at 5 seconds', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const pollTimes = [];
  let polls = 0;
  const request = async call => {
    if (call.init.method === 'POST') return {output: {task_id: 'task-backoff'}};
    pollTimes.push(Date.now());
    polls += 1;
    return polls < 8
      ? {output: {task_status: 'RUNNING'}}
      : {output: {task_status: 'SUCCEEDED', choices: []}};
  };
  const promise = dashscopeImageProvider.generate({
    resource,
    model: 'qwen-image-3.0',
    prompt: 'wait for task',
  }, request);
  const intervals = [500, 750, 1125, 1688, 2531, 3797, 5000, 5000];

  await flushMicrotasks();
  for (const interval of intervals) {
    t.mock.timers.tick(interval);
    await flushMicrotasks();
  }
  const result = await promise;
  const actualIntervals = pollTimes.map((time, index) => index === 0 ? time : time - pollTimes[index - 1]);
  assert.deepEqual(actualIntervals, intervals);
  assert.deepEqual(result.images, []);
});

test('DashScope result download passes Singapore-specific network error message', async () => {
  let receivedMessage;
  const request = deferredResponse({output: {choices: [{message: {content: [{image: 'https://bucket.invalid/singapore.png'}]}}]}});
  const promise = dashscopeImageProvider.generate({
    resource: {...resource, region: 'intl'},
    model: 'qwen-image-2.0',
    prompt: 'download failure',
    downloadImage: async (_url, messageKey) => {
      receivedMessage = messageKey;
      throw new Error(messageKey);
    },
  }, request);

  await assert.rejects(promise, {message: resultNetworkMessage});
  assert.equal(receivedMessage, resultNetworkMessage);
});
