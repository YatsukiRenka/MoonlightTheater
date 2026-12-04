import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  combineImageResponses, describeImageResources, generateImage, imageUpstreamErrorMessage,
  readImageResources, resolveImageResourceConfig, verifyImageResourceConfig,
} from './image-client.mjs';
import {combineAbortSignals} from './image-stream.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {lang, setLanguage, t as translate} from '../ui/i18n.mjs';

const origin = 'https://moonlight.example';

test('saving a key requires successful verification of that key and an offered model', async () => {
  const resolve = (values, verification) => resolveImageResourceConfig('openai', values, {origin, verification});
  const draft = {key: 'fixture-key', model: 'gpt-image-2.6-flare'};
  assert.throws(() => resolve(draft), /先验证/);
  await assert.rejects(verifyImageResourceConfig('openai', draft, {
    origin, send: async () => new Response(null, {status: 401}),
  }), /身份验证/);

  const proof = await verifyImageResourceConfig('openai', draft, {
    origin,
    send: async (url, request) => {
      assert.equal(url, 'https://api.openai.com/v1/models');
      assert.equal(request.headers.Authorization, 'Bearer fixture-key');
      assert.equal(request.redirect, 'error');
      assert.equal(request.credentials, 'omit');
      assert.equal(request.body, undefined);
      return Response.json({data: [{id: draft.model}, {id: 'gpt-image-2.6-sunburst'}, {id: 'gpt-4o'}]});
    },
  });
  assert.deepEqual(proof.models, [draft.model, 'gpt-image-2.6-sunburst']);
  assert.throws(() => resolve({...draft, key: 'different-key'}, proof), /先验证/);
  assert.throws(() => resolve({...draft, model: 'made-up-model'}, proof), /列表/);
  const config = resolve(draft, proof);
  const resources = {openai: config};
  assert.equal(config.model, draft.model);
  assert(!JSON.stringify(describeImageResources(resources, null, origin)).includes(draft.key));
  const updated = resolveImageResourceConfig('openai', {key: '', model: 'gpt-image-2.6-sunburst'}, {origin, previous: config});
  assert.equal(updated.key, draft.key);
  await assert.rejects(generateImage({
    provider: 'openai', model: 'made-up-model', aspect: 'auto', prompt: 'A character',
  }, resources, null, {origin, send: () => assert.fail('unexpected request')}), /列表/);
});

test('Gemini reads all pages before offering valid image models and supports saved legacy keys', async () => {
  const storage = new Map([['moonlight-image-resources-v1', JSON.stringify({gemini: {key: 'legacy-key'}})]]);
  const resources = readImageResources({getItem: key => storage.get(key) ?? null});
  assert.equal(describeImageResources(resources, null, origin).providers.gemini.ready, false);
  const previous = resources.gemini;
  const proof = await verifyImageResourceConfig('gemini', {}, {
    origin, previous,
    send: async (url, request) => {
      assert.equal(request.headers['x-goog-api-key'], 'legacy-key');
      return new URL(url).searchParams.get('pageToken')
        ? Response.json({models: [{name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent']}]})
        : Response.json({nextPageToken: 'next', models: [
          {name: 'models/gemini-3-pro', supportedGenerationMethods: ['generateContent']},
          {name: 'models/gemini-vision-only', outputModalities: ['TEXT']},
          {name: 'models/gemini-nano-banana-2.1', supportedGenerationMethods: ['generateContent']},
        ]});
    },
  });
  assert.deepEqual(proof.models, ['gemini-3.1-flash-image', 'gemini-nano-banana-2.1']);
  const config = resolveImageResourceConfig('gemini', {model: proof.models[1]}, {origin, previous, verification: proof});
  assert.equal(config.key, 'legacy-key');
});

test('gateway verification only sends keys to the chosen origin and declines an anonymous catalog', async () => {
  const draft = {url: 'https://gateway.example/v1/images/generations', format: 'openai', key: 'gateway-key'};
  await assert.rejects(verifyImageResourceConfig('custom', {...draft, modelsURL: 'https://other.example/models'}, {
    origin, send: () => assert.fail('unexpected request'),
  }), /同源/);
  const catalog = () => Response.json({data: [{id: 'custom-alias'}]});
  await assert.rejects(verifyImageResourceConfig('custom', draft, {origin, send: async () => catalog()}), /无法校验/);
  const proof = await verifyImageResourceConfig('custom', draft, {
    origin,
    send: async (url, request) => {
      assert.equal(url, 'https://gateway.example/v1/models');
      if (!request.headers) return new Response(null, {status: 401});
      assert.equal(request.headers.Authorization, 'Bearer gateway-key');
      return catalog();
    },
  });
  assert.deepEqual(proof.models, ['custom-alias']);
  assert.throws(() => resolveImageResourceConfig('custom', {...draft, model: proof.models[0], modelsURL: 'https://gateway.example/other'}, {
    origin, verification: proof,
  }), /先验证/);
});

test('Vertex verification lists models with the authorized project and stores no OAuth token', async () => {
  const draft = {clientId: 'fixture.apps.googleusercontent.com', project: 'fixture-project'};
  const authorization = {...draft, token: 'fixture-token', expires: Date.now() + 60000};
  const proof = await verifyImageResourceConfig('gemini-oauth', draft, {
    origin,
    authorize: async config => {
      assert.deepEqual(config, draft);
      return authorization;
    },
    send: async (url, request) => {
      assert.equal(url, 'https://us-central1-aiplatform.googleapis.com/v1beta1/publishers/google/models');
      assert.equal(request.headers.Authorization, 'Bearer fixture-token');
      assert.equal(request.headers['x-goog-user-project'], draft.project);
      return Response.json({publisherModels: [
        {name: 'publishers/google/models/gemini-nano-banana-2.1', versionId: '001', outputModalities: ['IMAGE']},
        {name: 'publishers/google/models/gemma3', versionId: 'gemma-3-1b-it'},
      ]});
    },
  });
  assert.deepEqual(proof.models, ['gemini-nano-banana-2.1']);
  const config = resolveImageResourceConfig('gemini-oauth', {...draft, model: proof.models[0]}, {origin, verification: proof});
  assert(!JSON.stringify(config).includes(authorization.token));
  assert(describeImageResources({'gemini-oauth': config}, proof.authorization, origin).providers['gemini-oauth'].connected);
});

test('gateway pricing is saved during verification and used with returned image usage', async () => {
  const draft = {url: 'https://gateway.example/v1/images/generations', format: 'openai', model: 'custom-model'};
  const proof = await verifyImageResourceConfig('custom', draft, {
    origin,
    send: async () => Response.json({data: [{id: draft.model, pricing: {currency: 'USD', unit: 'per_image', output: 0.25}}]}),
  });
  const resources = {custom: resolveImageResourceConfig('custom', draft, {origin, verification: proof})};
  const request = {provider: 'custom', aspect: 'auto', prompt: 'A character'};
  const data = [{b64_json: 'iVBORw0KGgoAAAANSUhEUg=='}];
  const usage = {input_tokens: 2, output_tokens: 8};
  const result = await generateImage(request, resources, null, {
    origin, send: async () => Response.json({data, usage}),
  });
  assert(result.metrics.elapsed >= 0);
  assert.equal(result.metrics.tokens.total, 10);
  assert.deepEqual(result.metrics.cost, {value: 0.25, currency: 'USD', source: 'catalog'});
  const billed = await generateImage(request, resources, null, {
    origin, send: async () => Response.json({data, usage: {...usage, cost_usd: 0}}),
  });
  assert.deepEqual(billed.metrics.cost, {value: 0, currency: 'USD', source: 'reported'});
});

test('response aggregation adds usage, text and elapsed time while deduplicating sources by URL', () => {
  const combined = combineImageResponses({
    model: 'fixture-model',
    metrics: {tokens: {total: 140}, cost: {value: 0.04, currency: 'USD', source: 'reported'}, extraCharges: true, elapsed: 10},
    text: 'First response',
    sources: [{url: 'https://source-one.example/', title: 'S1'}, {url: 'https://shared.example/', title: 'Old title'}],
  }, {
    metrics: {tokens: {total: 100}, cost: {value: 0.03, currency: 'USD', source: 'reported'}, extraCharges: false, elapsed: 15},
    text: 'Retry response',
    sources: [{url: 'https://source-two.example/', title: 'S2'}, {url: 'https://shared.example/', title: 'Updated title'}],
  });

  assert.equal(combined.metrics.tokens.total, 240);
  assert.deepEqual(combined.metrics.cost, {value: 0.07, currency: 'USD', source: 'reported', upperBound: false});
  assert.equal(combined.metrics.extraCharges, true);
  assert.equal(combined.metrics.elapsed, 25);
  assert.equal(combined.text, 'First response\n\nRetry response');
  assert.deepEqual(combined.sources, [
    {url: 'https://source-one.example/', title: 'S1'},
    {url: 'https://shared.example/', title: 'Updated title'},
    {url: 'https://source-two.example/', title: 'S2'},
  ]);
});

test('upstream status errors translate at response time and reverse-localize after language changes', async () => {
  const model = 'fixture-model';
  const request = {provider: 'custom', model, aspect: 'auto', prompt: 'A character'};
  const resources = {custom: {
    url: 'https://gateway.example/v1/images/generations', format: 'openai', models: [model], model,
  }};
  const statuses = [
    [400, '接口拒绝了请求，请检查所选模型、高级设置与参考图片。'],
    [401, '接口未通过身份验证，请检查 API Key 或重新完成 Google 授权。'],
    [402, '接口拒绝调用，请检查账单或余额。'],
    [403, '接口拒绝调用，请检查模型权限、API 启用状态和账单。'],
    [404, '找不到接口或模型，请检查配置。'],
    [429, '已达到接口速率限制或配额，请稍后再试。'],
  ];
  const languagePairs = [['zh', 'en'], ['en', 'ja'], ['ja', 'zh']];
  const previousLanguage = lang;

  try {
    assert.equal(imageUpstreamErrorMessage(undefined), undefined);
    for (const [status, key] of statuses) {
      for (const [createdLanguage, nextLanguage] of languagePairs) {
        setLanguage(createdLanguage);
        const error = await generateImage(request, resources, null, {
          origin,
          send: async () => new Response(null, {status}),
        }).then(() => assert.fail(`Expected HTTP ${status} to reject`), failure => failure);
        assert.equal(error.status, status);
        assert.equal(error.message, translate(key, undefined, createdLanguage));

        setLanguage(nextLanguage);
        assert.equal(localizeAppError(error), translate(key, undefined, nextLanguage));
      }
    }
  } finally {
    setLanguage(previousLanguage);
  }
});

const fixturePNG = 'iVBORw0KGgoAAAANSUhEUg==';
const referenceFile = name => new File([Uint8Array.from(atob(fixturePNG), char => char.charCodeAt(0))], name, {type: 'image/png'});

function readyImageResource(provider, model, extra = {}) {
  return {[provider]: {key: 'fixture-key', model, models: [model], ...extra}};
}

function imageRequest(provider, model, extra = {}) {
  return {provider, model, aspect: 'auto', prompt: 'A character', ...extra};
}

const base64ImageResponse = count => Response.json({
  data: Array.from({length: count}, () => ({b64_json: fixturePNG})),
});

test('xAI generates base64 output and sends JSON data URI edits', async () => {
  const model = 'grok-imagine-image-2.0';
  const requests = [];
  const resources = readyImageResource('xai', model);
  const result = await generateImage(imageRequest('xai', model, {
    options: {aspectRatio: '16:9', imageSize: '2k', quality: 'medium', n: 2},
  }), resources, null, {
    origin,
    send: async (url, init) => {
      requests.push({url, init});
      return base64ImageResponse(2);
    },
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.x.ai/v1/images/generations');
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer fixture-key');
  assert.equal(requests[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    model, prompt: 'A character', n: 2, aspect_ratio: '16:9', resolution: '2k',
    quality: 'medium', response_format: 'b64_json',
  });
  assert.equal(result.images.length, 2);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].blob.type, 'image/png');

  const reference = referenceFile('one.png');
  const editRequests = [];
  await generateImage(imageRequest('xai', model, {references: [reference]}), resources, null, {
    origin,
    send: async (url, init) => {
      editRequests.push({url, init});
      return base64ImageResponse(1);
    },
  });

  assert.equal(editRequests[0].url, 'https://api.x.ai/v1/images/edits');
  assert.equal(typeof editRequests[0].init.body, 'string');
  const edit = JSON.parse(editRequests[0].init.body);
  assert.deepEqual(edit.image, {url: `data:image/png;base64,${fixturePNG}`, type: 'image_url'});
  assert.equal(edit.aspect_ratio, 'auto');
  assert.equal(edit.resolution, '1k');
  assert.equal(edit.quality, 'auto');
  assert.equal(edit.response_format, 'b64_json');

  const twoReferences = [referenceFile('one.png'), referenceFile('two.png')];
  await generateImage(imageRequest('xai', model, {references: twoReferences}), resources, null, {
    origin,
    send: async (_url, init) => {
      editRequests.push({url: _url, init});
      return base64ImageResponse(1);
    },
  });
  const multipleEdit = JSON.parse(editRequests[1].init.body);
  assert.deepEqual(multipleEdit.images, twoReferences.map(() => ({
    url: `data:image/png;base64,${fixturePNG}`, type: 'image_url',
  })));
  assert.equal(Object.hasOwn(multipleEdit, 'image'), false);
});

test('xAI verification lists only image models and rejects its documented bad-key response', async () => {
  const requested = [];
  const proof = await verifyImageResourceConfig('xai', {key: 'fixture-key'}, {
    origin,
    send: async (url, init) => {
      requested.push({url, init});
      return Response.json({data: [
        {id: 'grok-imagine-image'},
        {id: 'grok-imagine-image-quality'},
        {id: 'grok-imagine-image-2.0'},
        {id: 'grok-2'},
      ]});
    },
  });
  assert.equal(requested[0].url, 'https://api.x.ai/v1/models');
  assert.equal(requested[0].init.headers.Authorization, 'Bearer fixture-key');
  assert.deepEqual(proof.models, ['grok-imagine-image', 'grok-imagine-image-2.0', 'grok-imagine-image-quality']);

  await assert.rejects(verifyImageResourceConfig('xai', {key: 'bad-key'}, {
    origin,
    send: async () => Response.json({code: 'invalid-argument', error: 'Incorrect API key provided.'}, {status: 400}),
  }), error => error.status === 401);
});

test('MiniMax verifies region catalogs and sends base64 generation and subject references', async () => {
  for (const [region, host] of [['intl', 'api.minimax.io'], ['cn', 'api.minimaxi.com']]) {
    const proof = await verifyImageResourceConfig('minimax', {key: 'fixture-key', region}, {
      origin,
      send: async (url, init) => {
        assert.equal(url, `https://${host}/v1/models`);
        assert.equal(init.headers.Authorization, 'Bearer fixture-key');
        const models = [{id: 'image-01'}, {id: 'image-01-live'}, {id: 'text-01'}];
        return region === 'intl' ? Response.json(models) : Response.json({models});
      },
    });
    assert.deepEqual(proof.models, ['image-01', 'image-01-live']);
  }

  const model = 'image-01';
  const resources = readyImageResource('minimax', model, {region: 'cn'});
  const requests = [];
  const result = await generateImage(imageRequest('minimax', model, {
    options: {aspectRatio: '21:9', n: 2},
  }), resources, null, {
    origin,
    send: async (url, init) => {
      requests.push({url, init});
      return Response.json({
        base_resp: {status_code: 0, status_msg: 'success'},
        data: {image_base64: [fixturePNG, fixturePNG]},
        metadata: {success_count: 2, failed_count: 0},
      });
    },
  });

  assert.equal(requests[0].url, 'https://api.minimaxi.com/v1/image_generation');
  assert.equal(requests[0].init.method, 'POST');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer fixture-key');
  assert.equal(requests[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    model, prompt: 'A character', aspect_ratio: '21:9', n: 2,
    prompt_optimizer: false, response_format: 'base64',
  });
  assert.equal(result.images.length, 2);
  assert.equal(result.images[0].blob.type, 'image/png');

  const referenceRequest = [];
  await generateImage(imageRequest('minimax', model, {references: [referenceFile('reference.png')]}), resources, null, {
    origin,
    send: async (url, init) => {
      referenceRequest.push({url, init});
      return Response.json({
        base_resp: {status_code: 0, status_msg: 'success'},
        data: {image_base64: [fixturePNG]}, metadata: {success_count: 1, failed_count: 0},
      });
    },
  });
  assert.equal(referenceRequest[0].url, 'https://api.minimaxi.com/v1/image_generation');
  assert.deepEqual(JSON.parse(referenceRequest[0].init.body).subject_reference, [{
    type: 'character', image_file: `data:image/png;base64,${fixturePNG}`,
  }]);

  let defaultRatio;
  await generateImage(imageRequest('minimax', model), resources, null, {
    origin,
    send: async (_url, init) => {
      defaultRatio = JSON.parse(init.body).aspect_ratio;
      return Response.json({
        base_resp: {status_code: 0, status_msg: 'success'},
        data: {image_base64: [fixturePNG]}, metadata: {success_count: 1, failed_count: 0},
      });
    },
  });
  assert.equal(defaultRatio, '2:3');
});

test('MiniMax reports partial moderation and maps HTTP-200 provider errors', async () => {
  const model = 'image-01';
  const resources = readyImageResource('minimax', model, {region: 'intl'});
  const partial = await generateImage(imageRequest('minimax', model), resources, null, {
    origin,
    send: async () => Response.json({
      base_resp: {status_code: 0, status_msg: 'success'},
      data: {image_base64: [fixturePNG]}, metadata: {success_count: 1, failed_count: 1},
    }),
  });
  assert.equal(partial.images.length, 1);
  assert.ok(partial.warning);
  assert.equal(String(partial.warningCode), '1026');
  assert.equal(partial.warningStatus, undefined);

  for (const [code, status] of [[1002, 429], [1004, 401], [1008, 402], [1026, undefined], [2013, 400], [2049, 401]]) {
    await assert.rejects(generateImage(imageRequest('minimax', model), resources, null, {
      origin,
      send: async () => Response.json({
        base_resp: {status_code: code, status_msg: `fixture error ${code}`},
      }),
    }), error => {
      assert.equal(error.status, status);
      assert.equal(String(error.code), String(code));
      return true;
    });
  }
});

test('Seedream saves without key verification and fans out base64 requests with JSON references', async () => {
  const model = 'doubao-seedream-5-5-261028';
  const saved = resolveImageResourceConfig('seedream', {key: 'fixture-key', model}, {origin});
  assert.equal(saved.model, model);
  const resources = {seedream: saved};
  const requests = [];
  const result = await generateImage(imageRequest('seedream', model, {
    options: {aspectRatio: '16:9', imageSize: '1K', n: 2},
  }), resources, null, {
    origin,
    send: async (url, init) => {
      requests.push({url, init});
      return base64ImageResponse(1);
    },
  });

  assert.equal(requests.length, 2);
  for (const {url, init} of requests) {
    assert.equal(url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer fixture-key');
    assert.equal(init.headers['Content-Type'], 'application/json');
    const body = JSON.parse(init.body);
    assert.deepEqual(body, {
      model, prompt: 'A character', size: body.size,
      response_format: 'b64_json', watermark: false,
    });
    assert.match(body.size, /^\d+x\d+$/);
  }
  assert.deepEqual(result.images.map(image => image.index), [0, 1]);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].blob.type, 'image/png');

  let defaultSize;
  await generateImage(imageRequest('seedream', model), resources, null, {
    origin,
    send: async (_url, init) => {
      defaultSize = JSON.parse(init.body).size;
      return base64ImageResponse(1);
    },
  });
  const [defaultWidth, defaultHeight] = defaultSize.split('x').map(Number);
  assert.ok(Math.abs(defaultWidth / defaultHeight - 2 / 3) < 0.025);
  assert.ok(defaultWidth * defaultHeight >= 921_600 && defaultWidth * defaultHeight <= 1_048_576);

  const references = [referenceFile('one.png'), referenceFile('two.png')];
  const referenceRequests = [];
  await generateImage(imageRequest('seedream', model, {references, options: {outputFormat: 'jpeg'}}), resources, null, {
    origin,
    send: async (url, init) => {
      referenceRequests.push({url, init});
      return base64ImageResponse(1);
    },
  });
  const referenceBody = JSON.parse(referenceRequests[0].init.body);
  assert.deepEqual(referenceBody.image, references.map(() => `data:image/png;base64,${fixturePNG}`));
  assert.equal(referenceBody.output_format, 'jpeg');
});

test('Seedream continues after per-image moderation errors and explains unreadable responses', async () => {
  const model = 'doubao-seedream-5-5-261028';
  const resources = {seedream: resolveImageResourceConfig('seedream', {key: 'fixture-key', model}, {origin})};
  let call = 0;
  const partial = await generateImage(imageRequest('seedream', model, {
    options: {n: 2},
  }), resources, null, {
    origin,
    send: async () => {
      call++;
      return call === 1
        ? Response.json({data: [{error: {code: 'InputTextSensitiveContentDetected', message: 'sensitive prompt'}}]})
        : base64ImageResponse(1);
    },
  });
  assert.equal(call, 2);
  assert.deepEqual(partial.images.map(image => image.index), [1]);
  assert.ok(partial.warning);
  assert.equal(partial.warningCode, 'InputTextSensitiveContentDetected');
  assert.equal(partial.warningStatus, undefined);

  await assert.rejects(generateImage(imageRequest('seedream', model), resources, null, {
    origin,
    send: async () => { throw new TypeError('Failed to fetch'); },
  }), error => {
    assert.match(error.message, /火山方舟/);
    assert.match(error.message, /OpenAI/);
    return true;
  });
});

test('new provider requests stop when caller aborts before transport', async () => {
  const cases = [
    ['xai', 'grok-imagine-image-2.0', {}],
    ['minimax', 'image-01', {region: 'intl'}],
    ['seedream', 'doubao-seedream-5-5-261028', {}],
  ];
  for (const [provider, model, extra] of cases) {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(generateImage(imageRequest(provider, model), readyImageResource(provider, model, extra), null, {
      origin, signal: controller.signal,
      send: () => assert.fail(`${provider} transport ran after abort`),
    }), error => error.name === 'AbortError');
  }
});

test('DashScope catalogs by region and downloads Beijing results without forwarding API keys', async () => {
  const model = 'qwen-image-2.0';
  const regionHosts = [['cn', 'dashscope.aliyuncs.com'], ['intl', 'dashscope-intl.aliyuncs.com']];
  for (const [region, host] of regionHosts) {
    const proof = await verifyImageResourceConfig('dashscope', {key: 'fixture-key', region}, {
      origin,
      send: async (url, init) => {
        assert.equal(url, `https://${host}/compatible-mode/v1/models`);
        assert.equal(init.method, 'GET');
        assert.equal(init.headers.Authorization, 'Bearer fixture-key');
        return Response.json({data: [
          {id: model}, {id: 'qwen-image-edit-plus'}, {id: 'wan2.7-image-pro'},
          {id: 'z-image-turbo'}, {id: 'qwen-text-1.0'},
        ]});
      },
    });
    assert.deepEqual(proof.models, [model, 'qwen-image-edit-plus', 'wan2.7-image-pro', 'z-image-turbo']);
    const config = resolveImageResourceConfig('dashscope', {
      key: 'fixture-key', region, model,
    }, {origin, verification: proof});
    assert.equal(config.region, region);
  }

  const proof = await verifyImageResourceConfig('dashscope', {key: 'fixture-key'}, {
    origin,
    send: async () => Response.json({data: [{id: model}]}),
  });
  const resource = resolveImageResourceConfig('dashscope', {key: 'fixture-key', model}, {origin, verification: proof});
  assert.equal(resource.region, 'cn');
  const generatedURL = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/generated.png';
  const imageBytes = Uint8Array.from(atob(fixturePNG), character => character.charCodeAt(0));
  const requests = [];
  const result = await generateImage({provider: 'dashscope', model, aspect: 'auto', prompt: 'A character'}, {
    dashscope: resource,
  }, null, {
    origin,
    send: async (url, init) => {
      requests.push({url, init});
      if (url === 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation') {
        assert.equal(init.method, 'POST');
        assert.equal(init.headers.Authorization, 'Bearer fixture-key');
        assert.equal(init.headers['Content-Type'], 'application/json');
        const body = JSON.parse(init.body);
        assert.equal(body.model, model);
        assert.equal(body.parameters.watermark, false);
        assert.equal(body.parameters.n, 1);
        const [width, height] = body.parameters.size.split('*').map(Number);
        assert.ok(width * height >= 512 * 512 && width * height <= 2048 * 2048);
        assert.ok(Math.abs(width / height - 2 / 3) < 0.025);
        assert.deepEqual(body.input.messages[0].content, [{text: 'A character'}]);
        return Response.json({output: {choices: [{message: {content: [{image: generatedURL}]}}]}});
      }
      assert.equal(url, generatedURL);
      assert.equal(init.headers?.Authorization, undefined);
      return new Response(imageBytes, {headers: {'Content-Type': 'image/png'}});
    },
  });

  assert.deepEqual(requests.map(({url}) => url), [
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', generatedURL,
  ]);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].blob.type, 'image/png');
});

test('DashScope Singapore result CORS failure explains Beijing result buckets', async () => {
  const model = 'qwen-image-2.0';
  const proof = await verifyImageResourceConfig('dashscope', {key: 'fixture-key', region: 'intl'}, {
    origin,
    send: async () => Response.json({data: [{id: model}]}),
  });
  const resource = resolveImageResourceConfig('dashscope', {key: 'fixture-key', region: 'intl', model}, {
    origin, verification: proof,
  });

  await assert.rejects(generateImage({provider: 'dashscope', model, aspect: 'auto', prompt: 'A character'}, {
    dashscope: resource,
  }, null, {
    origin,
    send: async url => {
      if (url.includes('dashscope-intl.aliyuncs.com/api/v1/services/')) {
        return Response.json({output: {choices: [{message: {content: [{
          image: 'https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/generated.png',
        }]}}]}});
      }
      throw new TypeError('Failed to fetch');
    },
  }), error => {
    assert.equal(error.message, '结果图所在的存储不允许网页读取（多见于新加坡地域）。可改用北京地域的密钥。');
    return true;
  });
});

test('NovelAI key verification unlocks V4.5 generation through bare-image responses', async () => {
  const model = 'nai-diffusion-4-5-full';
  const proof = await verifyImageResourceConfig('novelai', {key: 'fixture-persistent-token'}, {
    origin,
    send: async (url, init) => {
      assert.equal(url, 'https://image.novelai.net/user/subscription');
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.Authorization, 'Bearer fixture-persistent-token');
      return Response.json({tier: 'opus'});
    },
  });
  assert.ok(proof.models.includes(model));
  const resource = resolveImageResourceConfig('novelai', {
    key: 'fixture-persistent-token', model,
  }, {origin, verification: proof});
  const requests = [];
  const imageBytes = Uint8Array.from(atob(fixturePNG), character => character.charCodeAt(0));
  const result = await generateImage({provider: 'novelai', model, aspect: 'auto', prompt: 'A character'}, {
    novelai: resource,
  }, null, {
    origin,
    send: async (url, init) => {
      requests.push({url, init});
      assert.equal(url, 'https://image.novelai.net/ai/generate-image');
      assert.equal(init.headers.Authorization, 'Bearer fixture-persistent-token');
      assert.equal(init.headers['Content-Type'], 'application/json');
      const body = JSON.parse(init.body);
      assert.equal(body.model, model);
      assert.equal(body.action, 'generate');
      assert.equal(body.parameters.params_version, 3);
      assert.equal(body.parameters.width, 832);
      assert.equal(body.parameters.height, 1216);
      assert.equal(body.parameters.n_samples, 1);
      return new Response(imageBytes, {headers: {'Content-Type': 'image/png'}});
    },
  });
  assert.equal(requests.length, 1);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[0].blob.type, 'image/png');
});

test('each provider response reports its metadata before images and final output uses same aggregate', async () => {
  const model = 'gemini-nano-banana-2.1';
  const responses = [];
  const order = [];
  let requests = 0;
  const result = await generateImage({provider: 'gemini', prompt: 'A character', options: {n: '3'}}, {
    gemini: {key: 'fixture-key', models: [model], model},
  }, null, {
    origin,
    onResponse: response => {
      responses.push(response);
      order.push('response');
    },
    onImage: () => order.push('image'),
    send: async () => {
      requests++;
      if (requests === 3) return new Response(null, {status: 429});
      const first = requests === 1;
      return Response.json({
        candidates: [{
          content: {parts: [
            {text: first ? 'First response' : 'Retry response'},
            {inlineData: {data: fixturePNG}},
          ]},
          groundingMetadata: {groundingChunks: [{web: {
            uri: first ? 'https://source-one.example/' : 'https://source-two.example/',
            title: first ? 'S1' : 'S2',
          }}]},
        }],
        usageMetadata: first
          ? {promptTokenCount: 100, candidatesTokenCount: 30, totalTokenCount: 140, cost_usd: 0.04}
          : {promptTokenCount: 80, candidatesTokenCount: 10, totalTokenCount: 100, cost_usd: 0.03},
      });
    },
  });

  assert.deepEqual(order, ['response', 'image', 'response', 'image', 'response']);
  assert.equal(responses.length, 3);
  assert.deepEqual(responses.slice(0, 2).map(response => response.metrics.tokens.total), [140, 100]);
  assert.equal(responses[2].metrics.tokens, undefined);
  assert.equal(result.metrics.tokens.total, 240);
  assert.deepEqual(result.metrics.cost, {value: 0.07, currency: 'USD', source: 'reported', upperBound: false});
  assert.equal(result.metrics.elapsed, responses.reduce((total, response) => total + response.metrics.elapsed, 0));
  assert.equal(result.text, 'First response\n\nRetry response');
  assert.deepEqual(result.sources.map(source => source.url), [
    'https://source-one.example/', 'https://source-two.example/',
  ]);
});

test('parsed provider usage is reported before a linked image download can fail', async () => {
  const model = 'fixture-model';
  const generationURL = 'https://gateway.example/v1/images/generations';
  const imageURL = 'https://images.example/image.png';
  const responses = [];
  const sent = [];

  await assert.rejects(generateImage({provider: 'custom', model, prompt: 'A character'}, {
    custom: {url: generationURL, format: 'openai', models: [model], model},
  }, null, {
    origin,
    onResponse: response => responses.push(response),
    send: async url => {
      sent.push(url);
      if (url === generationURL) {
        return Response.json({data: [{url: imageURL}], usage: {
          input_tokens: 140, output_tokens: 0, total_tokens: 140, cost_usd: 0.04,
        }});
      }
      throw new Error('image download failed');
    },
  }));

  assert.deepEqual(sent, [generationURL, imageURL]);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].metrics.tokens.total, 140);
  assert.deepEqual(responses[0].metrics.cost, {value: 0.04, currency: 'USD', source: 'reported'});
});

test('request failures include local network permission hint only for loopback endpoints', async () => {
  const model = 'fixture-model';
  const request = {provider: 'custom', model, aspect: 'auto', prompt: 'A character'};
  const resources = url => ({custom: {url, format: 'openai', models: [model], model}});
  const failure = url => generateImage(request, resources(url), null, {
    origin, send: async () => { throw new Error('network failure'); },
  });
  const hint = '无法从浏览器直连接口。请检查网络，以及接口是否允许本站跨域访问（CORS）。本机服务还需在浏览器网站设置中允许本站访问本地网络。';
  const localNetworkGuidance = /访问本地网络/;
  for (const url of [
    'http://127.0.0.1:8765/v1/images/generations', 'https://localhost:8765/v1/images/generations',
  ]) {
    await assert.rejects(failure(url), {message: hint});
  }
  await assert.rejects(failure('https://gateway.example/v1/images/generations'), error => {
    assert.match(error.message, /CORS/);
    assert.doesNotMatch(error.message, localNetworkGuidance);
    return true;
  });
});

test('IPv6 loopback endpoints explain how to use the supported IPv4 loopback address', () => {
  const config = (url, extra = {}) => resolveImageResourceConfig('custom', {
    format: 'openai', url, modelsURL: '', editsURL: '', ...extra,
  }, {origin});
  const expected = '不支持 IPv6 回环地址，请改用 127.0.0.1。';

  for (const [url, extra] of [
    ['http://[::1]:8765/v1/images/generations'],
    ['http://[::1]:*/v1/images/generations'],
    ['http://127.0.0.1:8765/v1/images/generations', {modelsURL: 'http://[::1]:8765/v1/models'}],
    ['http://127.0.0.1:8765/v1/images/generations', {editsURL: 'http://[::1]:8765/v1/images/edits'}],
  ]) {
    assert.throws(() => config(url, extra), {message: expected});
  }
  assert.throws(() => config('http://127.0.0.1:8765/v1/images/generations'), {
    message: '请先验证当前接口配置并获取模型。',
  });
});

test('linked image URLs are parsed and cannot make a remote provider fetch local destinations', async t => {
  const model = 'fixture-model';
  const resources = url => ({custom: {url, format: 'openai', models: [model], model}});
  const request = {provider: 'custom', model, aspect: 'auto', prompt: 'A character'};
  const png = Uint8Array.from(atob(fixturePNG), char => char.charCodeAt(0));

  await t.test('rejects loopback, private, and local-name HTTPS results before fetching them', async () => {
    const generationURL = 'https://gateway.example/v1/images/generations';
    const rejectedURLs = [
      'https://127.0.0.1/image.png', 'https://localhost/image.png', 'https://[::1]/image.png',
      'https://127.0.0.2/image.png', 'https://foo.localhost/image.png',
      'https://[::ffff:127.0.0.1]/image.png', 'https://0.0.0.0/image.png',
      'https://192.168.1.1/image.png', 'https://10.0.0.1/image.png', 'https://172.16.0.1/image.png',
      'https://100.64.0.1/image.png', 'https://[fc00::1]/image.png', 'https://[fe80::1]/image.png',
      'https://images.local/image.png',
      'https://169.254.169.254/latest/meta-data', 'https://192.168.0.1/image.png',
      'https://2130706433/image.png', 'https://0x7f000001/image.png',
      'https://moonlight.example/image.png',
    ];
    for (const imageURL of rejectedURLs) {
      const sent = [];
      await assert.rejects(generateImage(request, resources(generationURL), null, {
        origin, send: async url => {
          sent.push(url);
          return Response.json({data: [{url: imageURL}]});
        },
      }));
      assert.deepEqual(sent, [generationURL], imageURL);
    }
  });

  await t.test('remote HTTPS endpoint rejects loopback image URLs without requesting them', async () => {
    const sent = [];
    await assert.rejects(generateImage(request, resources('https://gateway.example/v1/images/generations'), null, {
      origin, send: async url => {
        sent.push(url);
        return Response.json({data: [{url: 'http://127.0.0.1:8765/image.png'}]});
      },
    }), {message: '接口返回了无效的外部图片地址。'});
    assert.deepEqual(sent, ['https://gateway.example/v1/images/generations']);
  });

  await t.test('loopback HTTPS endpoint rejects loopback HTTP image URLs without requesting them', async () => {
    const sent = [];
    await assert.rejects(generateImage(request, resources('https://localhost:8765/v1/images/generations'), null, {
      origin, send: async url => {
        sent.push(url);
        return Response.json({data: [{url: 'http://127.0.0.1:8765/image.png'}]});
      },
    }), {message: '接口返回了无效的外部图片地址。'});
    assert.deepEqual(sent, ['https://localhost:8765/v1/images/generations']);
  });

  await t.test('loopback HTTP endpoint rejects external HTTP image URLs without requesting them', async () => {
    const sent = [];
    await assert.rejects(generateImage(request, resources('http://127.0.0.1:8765/v1/images/generations'), null, {
      origin, send: async url => {
        sent.push(url);
        return Response.json({data: [{url: 'http://images.example/x.png'}]});
      },
    }), {message: '接口返回了无效的外部图片地址。'});
    assert.deepEqual(sent, ['http://127.0.0.1:8765/v1/images/generations']);
  });

  await t.test('remote HTTPS endpoint accepts HTTPS image URLs', async () => {
    const sent = [];
    const result = await generateImage(request, resources('https://gateway.example/v1/images/generations'), null, {
      origin, send: async (url, options) => {
        sent.push(url);
        if (sent.length === 2) {
          assert.equal(options.credentials, 'omit');
          assert.equal(options.referrerPolicy, 'no-referrer');
        }
        return sent.length === 1
          ? Response.json({data: [{url: 'https://images.example/image.png'}]})
          : new Response(png, {headers: {'Content-Type': 'image/png'}});
      },
    });
    assert.deepEqual(sent, [
      'https://gateway.example/v1/images/generations', 'https://images.example/image.png',
    ]);
    assert.equal(result.images.length, 1);
    assert.equal(result.images[0].mime, 'image/png');
  });

  await t.test('loopback HTTP endpoint cannot return HTTP image URLs', async () => {
    const sent = [];
    const generationURL = 'http://127.0.0.1:8765/v1/images/generations';
    await assert.rejects(generateImage(request, resources(generationURL), null, {
      origin, send: async url => {
        sent.push(url);
        return Response.json({data: [{url: 'http://127.0.0.1:8766/image.png'}]});
      },
    }));
    assert.deepEqual(sent, [generationURL]);
  });
});

test('HTTP loopback gateways accept returned images only on their exact configured origin', async t => {
  const model = 'fixture-model';
  const request = {provider: 'custom', model, aspect: 'auto', prompt: 'A character'};
  const png = Uint8Array.from(atob(fixturePNG), char => char.charCodeAt(0));

  for (const gatewayOrigin of ['http://127.0.0.1:8765', 'http://localhost:8765']) {
    await t.test(gatewayOrigin, async () => {
      const generationURL = gatewayOrigin + '/v1/images/generations';
      const imageURL = gatewayOrigin + '/image.png';
      const sent = [];
      const result = await generateImage(request, {custom: {
        url: generationURL, format: 'openai', models: [model], model,
      }}, null, {
        origin,
        send: async url => {
          sent.push(url);
          return sent.length === 1
            ? Response.json({data: [{url: imageURL}]})
            : new Response(png, {headers: {'Content-Type': 'image/png'}});
        },
      });

      assert.deepEqual(sent, [generationURL, imageURL]);
      assert.equal(result.images.length, 1);
      assert.equal(result.images[0].mime, 'image/png');
    });
  }

  for (const [gatewayOrigin, imageURL] of [
    ['http://127.0.0.1:8765', 'http://127.0.0.1:8766/image.png'],
    ['http://127.0.0.1:8765', 'http://localhost:8765/image.png'],
    ['http://127.0.0.1:8765', 'http://[::1]:8765/image.png'],
    ['http://127.0.0.1:8765', 'http://192.168.1.8:8765/image.png'],
  ]) {
    await t.test(`${gatewayOrigin} rejects ${imageURL}`, async () => {
      const generationURL = gatewayOrigin + '/v1/images/generations';
      const sent = [];
      await assert.rejects(generateImage(request, {custom: {
        url: generationURL, format: 'openai', models: [model], model,
      }}, null, {
        origin,
        send: async url => {
          sent.push(url);
          return Response.json({data: [{url: imageURL}]});
        },
      }), error => error.message === '接口返回了无效的外部图片地址。');
      assert.deepEqual(sent, [generationURL]);
    });
  }
});

test('OpenAI reference images go to edits as multipart and streamed images report final usage', async () => {
  const model = 'gpt-image-2.6-flare';
  const partials = [];
  const completed = [];
  const progress = [];
  let requests = 0;
  const result = await generateImage({provider: 'openai', prompt: 'Use both references', references: [referenceFile('one.png'), referenceFile('two.png')],
    options: {n: '2', complexity: 'low', output_format: 'png', partial_images: '1'},
  }, {openai: {key: 'fixture-token', models: [model], model}}, null, {
    origin,
    onPartial: (image, imageIndex, detail) => partials.push({mime: image.mime, imageIndex, detail}),
    onImage: (image, imageIndex) => completed.push({mime: image.mime, imageIndex}),
    onProgress: (requestIndex, requestCount, fraction) => progress.push({requestIndex, requestCount, fraction}),
    send: async (url, request) => {
      assert.equal(url, 'https://api.openai.com/v1/images/edits');
      assert.equal(request.headers['Content-Type'], undefined);
      assert.deepEqual(request.body.getAll('image[]').map(file => file.name), ['one.png', 'two.png']);
      assert.equal(request.body.get('complexity'), 'low');
      assert.equal(request.body.get('stream'), 'true');
      assert.equal(request.body.get('n'), null);
      requests++;
      const events = [
        {type: 'image_edit.partial_image', partial_image_index: 0, b64_json: fixturePNG},
        {type: 'image_edit.completed', b64_json: fixturePNG, usage: {input_tokens: 2, output_tokens: 18}},
      ];
      const stream = new ReadableStream({start(controller) {
        const encoder = new TextEncoder();
        const data = events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('');
        controller.enqueue(encoder.encode(data.slice(0, 17)));
        controller.enqueue(encoder.encode(data.slice(17)));
        controller.close();
      }});
      return new Response(stream, {headers: {'Content-Type': 'text/event-stream'}});
    },
  });
  assert.equal(requests, 2);
  assert.equal(result.images.length, 2);
  assert.deepEqual(partials, [
    {mime: 'image/png', imageIndex: 0, detail: {partialImageIndex: 0}},
    {mime: 'image/png', imageIndex: 1, detail: {partialImageIndex: 0}},
  ]);
  assert.deepEqual(completed, [{mime: 'image/png', imageIndex: 0}, {mime: 'image/png', imageIndex: 1}]);
  assert.deepEqual(progress.filter(({fraction}) => fraction !== null).map(({fraction}) => fraction), [0.25, 0.5, 0.75, 1]);
  assert.equal(result.metrics.tokens.total, 40);
});

test('non-streaming OpenAI batches emit each final image with its own index', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const completed = [];
  const result = await generateImage({provider: 'openai', prompt: 'A character', options: {n: '2'}}, resources, null, {
    origin,
    onImage: (image, index) => completed.push({mime: image.mime, index}),
    send: async (url, request) => {
      assert.equal(url, 'https://api.openai.com/v1/images/generations');
      assert.equal(JSON.parse(request.body).n, 2);
      return Response.json({data: [{b64_json: fixturePNG}, {b64_json: fixturePNG}]});
    },
  });
  assert.equal(result.images.length, 2);
  assert.deepEqual(completed, [{mime: 'image/png', index: 0}, {mime: 'image/png', index: 1}]);
  assert.deepEqual(result.images.map(image => image.index), [0, 1]);
});

test('keeps provider image positions when earlier response entries are unusable', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const completed = [];
  const result = await generateImage({provider: 'openai', prompt: 'A character', options: {n: '2'}}, resources, null, {
    origin,
    onImage: (image, index) => completed.push(index),
    send: async () => Response.json({data: [{b64_json: 'unusable'}, {b64_json: fixturePNG}]}),
  });

  assert.deepEqual(completed, [1]);
  assert.deepEqual(result.images.map(image => image.index), [1]);
});

test('keeps separate frame indices for single-image JSON responses to consecutive streaming requests', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {custom: {
    url: 'https://gateway.example/v1/images/generations', format: 'openai', models: [model], model,
  }};
  const completed = [];
  const requestStarts = [];
  let requests = 0;
  const result = await generateImage({provider: 'custom', prompt: 'A character', options: {n: '2', partial_images: '1'}},
    resources, null, {
      origin,
      onImage: (image, index) => completed.push(index),
      onRequestStart: (index, total) => requestStarts.push([index, total]),
      send: async (url, request) => {
        assert.equal(url, 'https://gateway.example/v1/images/generations');
        assert.equal(JSON.parse(request.body).stream, true);
        assert.equal(JSON.parse(request.body).partial_images, 1);
        requests++;
        return Response.json({data: [{b64_json: fixturePNG}]});
      },
    });

  assert.equal(requests, 2);
  assert.deepEqual(requestStarts, [[0, 2], [1, 2]]);
  assert.deepEqual(completed, [0, 1]);
  assert.deepEqual(result.images.map(image => image.index), [0, 1]);
});

test('offsets consecutive responses by all earlier slots, including trailing gaps', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const completed = [];
  const requestStarts = [];
  const responses = [
    {data: [{b64_json: fixturePNG}, null]},
    {data: [null, {b64_json: fixturePNG}]},
  ];
  const result = await generateImage({provider: 'openai', prompt: 'A character', options: {n: '2', partial_images: '1'}},
    resources, null, {
      origin,
      onImage: (_image, index) => completed.push(index),
      onRequestStart: (index, total) => requestStarts.push([index, total]),
      send: async () => Response.json(responses.shift()),
    });
  assert.deepEqual(requestStarts, [[0, 2], [2, 2]]);
  assert.deepEqual(completed, [0, 3]);
  assert.deepEqual(result.images.map(image => image.index), [0, 3]);
});

test('describes an empty later provider response with a missing-image warning code', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const responses = [{data: [{b64_json: fixturePNG}]}, {data: []}];
  const result = await generateImage({provider: 'openai', prompt: 'A character', options: {n: '2', partial_images: '1'}},
    resources, null, {origin, send: async () => Response.json(responses.shift())});
  assert.deepEqual(result.images.map(image => image.index), [0]);
  assert.equal(result.warningCode, 'missing-image');
});

test('job cancellation relays to streaming fetch and retains completed and partial image callbacks', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const job = new AbortController();
  const partials = [];
  const completed = [];
  let requests = 0;
  const events = values => values.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');

  const pending = generateImage({provider: 'openai', prompt: 'A character', options: {n: '2', partial_images: '2'}}, resources, null, {
    origin,
    signal: job.signal,
    onPartial: (image, index, detail) => {
      partials.push({image, index, detail});
      job.abort();
    },
    onImage: (image, index) => completed.push({image, index}),
    send: async (url, request) => {
      requests++;
      assert.equal(request.signal.aborted, false);
      if (requests === 1) {
        const stream = new ReadableStream({start(controller) {
          controller.enqueue(new TextEncoder().encode(events([
            {type: 'image_generation.completed', b64_json: fixturePNG},
          ])));
          controller.close();
        }});
        return new Response(stream, {headers: {'Content-Type': 'text/event-stream'}});
      }
      const stream = new ReadableStream({start(controller) {
        controller.enqueue(new TextEncoder().encode(events([
          {type: 'image_generation.partial_image', partial_image_index: 0, b64_json: fixturePNG},
        ])));
      }});
      return new Response(stream, {headers: {'Content-Type': 'text/event-stream'}});
    },
  });

  await assert.rejects(pending, error => error.name === 'AbortError');
  assert.equal(requests, 2);
  assert.deepEqual(completed.map(({index}) => index), [0]);
  assert.equal(partials.length, 1);
  assert.equal(partials[0].index, 1);
  assert.equal(partials[0].detail.partialImageIndex, 0);
});

test('abort combination relays reasons and removes fallback listeners on disposal', () => {
  const job = new AbortController();
  const timeout = new AbortController();
  const combined = combineAbortSignals([job.signal, timeout.signal], null);
  const reason = new DOMException('The operation was aborted', 'AbortError');
  job.abort(reason);
  assert.equal(combined.signal.reason, reason);
  combined.dispose();

  const first = new AbortController();
  const second = new AbortController();
  const detached = combineAbortSignals([first.signal, second.signal], null);
  detached.dispose();
  second.abort();
  assert.equal(detached.signal.aborted, false);

  const request = new AbortController();
  const deadline = new AbortController();
  const timed = combineAbortSignals([request.signal, deadline.signal], null);
  const timeoutReason = new DOMException('The operation timed out', 'TimeoutError');
  deadline.abort(timeoutReason);
  assert.equal(timed.signal.reason, timeoutReason);
  timed.dispose();
});

test('job cancellation reaches linked image downloads', async () => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const job = new AbortController();
  const completed = [];
  let requests = 0;
  await assert.rejects(generateImage({provider: 'openai', prompt: 'A character'}, resources, null, {
    origin,
    signal: job.signal,
    onImage: (image, index) => completed.push({image, index}),
    send: async (url, request) => {
      requests++;
      if (requests === 1) return Response.json({data: [
        {b64_json: fixturePNG}, {url: 'https://images.example/image.png'},
      ]});
      assert.equal(request.signal.aborted, false);
      job.abort();
      return new Response(Uint8Array.from(atob(fixturePNG), char => char.charCodeAt(0)));
    },
  }), error => error.name === 'AbortError');
  assert.equal(requests, 2);
  assert.deepEqual(completed.map(({index}) => index), [0]);
});

test('Gemini sends references inline, batches explicit requests, and retains completed results on failure', async () => {
  const model = 'gemini-nano-banana-2.1';
  let requests = 0;
  const result = await generateImage({provider: 'gemini', prompt: 'A character', references: [referenceFile('image.png')],
    options: {n: '3', imageSize: '4K', aspectRatio: '8:1', thinkingLevel: 'MEDIUM', modalities: 'image'},
  }, {gemini: {key: 'fixture-key', models: [model], model}}, null, {
    origin, send: async (url, request) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent');
      const body = JSON.parse(request.body);
      assert.deepEqual(body.generationConfig, {
        responseModalities: ['IMAGE'], imageConfig: {aspectRatio: '8:1', imageSize: '4K'}, thinkingConfig: {thinkingLevel: 'MEDIUM'},
      });
      assert.deepEqual(body.contents[0].parts[1].inlineData, {mimeType: 'image/png', data: fixturePNG});
      requests++;
      if (requests === 3) return new Response(null, {status: 429});
      return Response.json({candidates: [{content: {parts: [{inlineData: {data: fixturePNG}}]}}], usageMetadata: {totalTokenCount: 15}});
    },
  });
  assert.equal(result.images.length, 2);
  assert.equal(result.metrics.tokens.total, 30);
  assert.match(result.warning, /限/);
});

test('Vertex batches preserve completed images and the HTTP status from a later authorization failure', async () => {
  const model = 'gemini-nano-banana-2.1';
  const project = 'fixture-project';
  const clientId = 'fixture.apps.googleusercontent.com';
  const config = {project, clientId, model, models: [model]};
  const authorization = {project, clientId, token: 'fixture-token', expires: Date.now() + 60_000};
  let requests = 0;
  const requestStarts = [];
  const result = await generateImage({provider: 'gemini-oauth', prompt: 'A character', options: {n: '3'}},
    {'gemini-oauth': config}, authorization, {
      origin,
      onRequestStart: (index, total) => requestStarts.push([index, total]),
      send: async (url, request) => {
        assert.equal(request.headers.Authorization, 'Bearer fixture-token');
        if (++requests === 2) {
          const body = new ReadableStream({start: stream => stream.error(new Error('Connection closed'))});
          return new Response(body, {status: 401});
        }
        return Response.json({candidates: [{content: {parts: [{inlineData: {data: fixturePNG}}]}}]});
      },
    });
  assert.equal(requests, 2);
  assert.deepEqual(requestStarts, [[0, 3], [1, 3]]);
  assert.equal(result.images.length, 1);
  assert.match(result.warning, /身份验证/);
  assert.equal(result.warningStatus, 401);
});

test('generation uses longer deadlines and localizes body timeouts for JSON and SSE', async t => {
  const model = 'gpt-image-2.6-flare';
  const resources = {openai: {key: 'fixture-key', models: [model], model}};
  const timeouts = [];
  let controller;
  t.mock.method(AbortSignal, 'timeout', timeout => {
    timeouts.push(timeout);
    controller = new AbortController();
    return controller.signal;
  });

  for (const streaming of [false, true]) {
    await assert.rejects(generateImage({provider: 'openai', prompt: 'A character',
      options: streaming ? {partial_images: '1'} : {},
    }, resources, null, {
      origin,
      send: async (url, request) => {
        assert.equal(request.signal, controller.signal);
        const body = new ReadableStream({pull(stream) {
          controller.abort(new DOMException('The operation timed out', 'TimeoutError'));
          // Browser fetch can expose a generic abort after response headers arrived.
          stream.error(new DOMException('The operation was aborted', 'AbortError'));
        }}, {highWaterMark: 0});
        return new Response(body, {headers: {'Content-Type': streaming ? 'text/event-stream' : 'application/json'}});
      },
    }), {message: '读取接口响应超时。'});
  }
  assert.deepEqual(timeouts, [600_000, 900_000]);
});
