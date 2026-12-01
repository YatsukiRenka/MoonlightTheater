import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {API_RESOURCES_KEY, DESIGN_API_RESOURCES_KEY, designResourceFormat} from '../images/api-resources.mjs';
import {
  AI_FILL_RESOURCE_CHANGED, aiFillModels, aiFillResources, buildAIFillDefinition, buildAIFillRequest,
  clearAIFillModelCache, parseAIFillResponse, prepareAIFillImage, requestAIFill,
  validateAIFillFile, validateAIFillInput,
} from './ai-fill-client.mjs';
import {nativeEntries, validate} from '../engine/engine.mjs';

const official = validate(JSON.parse(await readFile(new URL('../../library/official.json', import.meta.url), 'utf8')));
const origin = 'https://moonlight.example';
const jpegURL = 'data:image/jpeg;base64,dGVzdA==';

function browserStorage(resources = []) {
  const values = new Map([[DESIGN_API_RESOURCES_KEY, JSON.stringify(resources)]]);
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

function savedResource(id, provider, config) {
  const format = designResourceFormat(provider);
  const model = config.model || (format === 'gemini' ? 'gemini-2.5-pro' : 'gpt-4o');
  return {id, provider, name: id, config: {
    ...config,
    ...(provider.startsWith('custom-') && {format}),
    model,
  }};
}

function responseJSON(value) {
  return Response.json(value);
}

function answerFor(definition) {
  return Object.fromEntries(definition.rows.map(row => [row.id, {id: '', zh: '', en: '', ja: ''}]));
}

function deepTypesAreGemini(schema) {
  assert(!Object.hasOwn(schema, 'additionalProperties'));
  if (schema.type) assert.equal(schema.type, schema.type.toUpperCase());
  for (const child of Object.values(schema.properties || {})) deepTypesAreGemini(child);
}

test('definition follows current library, omits defaults and AI opt-outs, and gives color rows no entry IDs', () => {
  const definition = buildAIFillDefinition(official);
  const expectedRows = official.rows.filter(row => !row.defaultSetting && row.aiFill !== false);
  assert.deepEqual(definition.rows.map(row => row.id), expectedRows.map(row => row.id));
  assert(!definition.rows.some(row => row.defaultSetting));
  assert(!definition.rows.some(row => row.aiFill === false));
  assert.deepEqual(definition.schema.required, expectedRows.map(row => row.id));
  assert.equal(definition.schema.additionalProperties, false);

  for (const row of expectedRows) {
    const ids = definition.schema.properties[row.id].properties.id.enum;
    const expected = row.kind === 'color' ? [''] : ['', ...nativeEntries(official, row.id).map(entry => entry.id)];
    assert.deepEqual(ids, [...new Set(expected)]);
    assert.deepEqual(definition.schema.properties[row.id].required, ['id', 'zh', 'en', 'ja']);
  }

  const palette = nativeEntries(official, 'palette')[0];
  for (const role of ['main', 'sub', 'accent']) assert(definition.catalogue.includes(palette.colors[role].zh));
  assert(definition.catalogue.includes(`${palette.id} = `));
  assert(definition.instruction.includes('配色行先选择三种颜色最接近的现有方案。'));
  assert(definition.instruction.includes('只有没有接近方案时，才写自定义文本'));
  assert(definition.instruction.includes('服装以A为主，B为辅，少量C点缀'));
  assert(definition.instruction.includes('The outfit is mainly A'));
  assert(definition.instruction.includes('服装はAを主役に'));
  assert(definition.instruction.includes('这些句子不受 12 个汉字的限制。'));
  assert(definition.catalogue.includes('hairColor（发色）：使用自定义颜色名称。'));
  deepTypesAreGemini(definition.geminiSchema);
});

test('aiFill false rows are absent from model schema, catalogue, and parsed result', () => {
  const rowId = 'silhouette';
  const profileWithOptOut = validate({
    ...official,
    rows: official.rows.map(row => row.id === rowId ? {...row, aiFill: false} : row),
  });
  const definition = buildAIFillDefinition(profileWithOptOut);

  assert.equal(definition.rows.some(row => row.id === rowId), false);
  assert.equal(Object.hasOwn(definition.schema.properties, rowId), false);
  assert.equal(definition.schema.required.includes(rowId), false);
  assert.equal(definition.catalogue.split('\n').some(line => line.startsWith(rowId)), false);

  const answer = answerFor(definition);
  const result = parseAIFillResponse('chat-completions', {
    choices: [{finish_reason: 'stop', message: {content: JSON.stringify(answer)}}],
  }, definition);
  assert.equal(Object.hasOwn(result, rowId), false);

  answer[rowId] = {id: '', zh: '', en: '', ja: ''};
  assert.throws(() => parseAIFillResponse('chat-completions', {
    choices: [{finish_reason: 'stop', message: {content: JSON.stringify(answer)}}],
  }, definition));
});

test('official AI fill catalogue marks every streak that borrows the palette accent', () => {
  const {catalogue, instruction} = buildAIFillDefinition(official);
  assert.doesNotMatch(catalogue, /[{}]/);
  const lines = catalogue.split('\n');
  for (const entry of [
    'bangs_streak = 刘海有一缕〔配色点缀色〕挑染',
    'inner = 内层为〔配色点缀色〕挑染',
    'tips = 发尾渐变为〔配色点缀色〕',
    'two_tone = 左右双色，一侧为〔配色点缀色〕',
  ]) {
    assert.ok(lines.includes(`  ${entry}`), entry);
  }

  const rule = instruction.split('\n').find(line => line.includes('刘海有一缕粉色挑染'));
  assert.ok(rule, 'instruction gives an example with the observed colour');
  assert.match(rule, /本次回答所选配色的对应颜色/);
  assert.match(rule, /只有图片中看到或描述中提到的颜色与该配色的对应颜色一致时，才填写该条目的 id/);
  assert.match(rule, /否则留空 id，用自定义文本写出实际颜色/);
});

test('catalogue marks declared palette roles in another row and preserves plain entry text', () => {
  const profile = {
    schemaVersion: 2,
    groups: [{id: 'clothes', label: '服装'}],
    rows: [{id: 'outfit', label: '服装', group: 'clothes', draw: 0}],
    pools: {outfit: [{id: 'coat', zh: '短外套'}]},
  };
  assert.equal(buildAIFillDefinition(profile).catalogue, 'outfit（服装）：\n  coat = 短外套');

  const templated = {
    ...profile,
    placeholders: official.placeholders,
    pools: {outfit: [{id: 'coat', zh: '{main}外套、{sub}领口、{accent}纽扣'}]},
  };
  assert.equal(buildAIFillDefinition(templated).catalogue,
    'outfit（服装）：\n  coat = 〔配色主色〕外套、〔配色辅色〕领口、〔配色点缀色〕纽扣');
});

test('legacy palette catalogue falls back to its own Chinese description', async () => {
  const legacy = JSON.parse(await readFile(new URL('../../profile.json', import.meta.url), 'utf8'));
  const definition = buildAIFillDefinition(validate(legacy));
  assert(definition.catalogue.includes('strawberry = 奶白与草莓粉为主，少量深莓红点缀'));
});

test('all three request shapes carry catalogue, strict schema, description, and downscaled JPEG data', () => {
  const definition = buildAIFillDefinition(official);
  const preparedImage = {original: new Blob(['original']), blob: new Blob(['small'], {type: 'image/jpeg'}), dataUrl: jpegURL};
  const description = '蓝色短发，白色制服';

  const responses = buildAIFillRequest({provider: 'openai', resource: {key: 'openai-key'}, model: 'gpt-4o',
    definition, description, image: preparedImage, origin});
  assert.equal(responses.protocol, 'responses');
  assert.equal(responses.url, 'https://api.openai.com/v1/responses');
  assert.equal(responses.body.input[0].role, 'system');
  assert(responses.body.input[0].content.includes(definition.catalogue));
  assert.deepEqual(responses.body.input[1].content[0], {type: 'input_text', text: `角色描述：${description}\n请根据角色描述和可见图片填写设定表。`});
  assert.deepEqual(responses.body.input[1].content[1], {type: 'input_image', image_url: jpegURL});
  assert.deepEqual(responses.body.text.format, {type: 'json_schema', name: 'character_sheet', strict: true, schema: definition.schema});

  const chatURL = 'https://gateway.example:443/v1/chat/completions?tenant=moonlight';
  const chat = buildAIFillRequest({provider: 'custom-openai', resource: {
    format: 'openai', url: chatURL, key: 'custom-openai-key',
  }, model: 'fixture-model', definition, description, image: preparedImage, origin});
  assert.equal(chat.protocol, 'chat-completions');
  assert.equal(chat.url, chatURL);
  assert.deepEqual(chat.body.messages[1].content[1], {type: 'image_url', image_url: {url: jpegURL}});
  assert.deepEqual(chat.body.response_format.json_schema, {name: 'character_sheet', strict: true, schema: definition.schema});

  const gemini = buildAIFillRequest({provider: 'gemini', resource: {key: 'gemini-key'}, model: 'gemini-2.5-pro',
    definition, description, image: preparedImage, origin});
  assert.equal(gemini.protocol, 'gemini');
  assert.equal(gemini.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent');
  assert.deepEqual(gemini.body.contents[0].parts[1], {inlineData: {mimeType: 'image/jpeg', data: 'dGVzdA=='}});
  assert.deepEqual(gemini.body.generationConfig, {responseMimeType: 'application/json', responseSchema: definition.geminiSchema});
  const customGemini = buildAIFillRequest({provider: 'custom-gemini', resource: {
    format: 'gemini', url: 'https://gateway.example/v1beta/models/{model}:generateContent', key: 'custom-gemini-key',
  }, model: 'fixture-model', definition, description, origin});
  assert.equal(customGemini.url, 'https://gateway.example/v1beta/models/fixture-model:generateContent');
});

test('parses Responses, Chat Completions, and Gemini recorded-style responses into row objects', () => {
  const definition = buildAIFillDefinition(official);
  const answer = answerFor(definition);
  const hair = nativeEntries(official, 'hairLength')[0];
  answer.hairLength = {id: hair.id, zh: '', en: '', ja: ''};
  answer.hairColor = {id: '', zh: '银色', en: 'silver', ja: '銀色'};
  const json = JSON.stringify(answer);
  const first = json.slice(0, 28);
  const second = json.slice(28);
  const responses = parseAIFillResponse('responses', {output: [
    {content: [{type: 'reasoning', text: 'ignored'}, {type: 'output_text', text: first}]},
    {content: [{type: 'output_text', text: second}]},
  ]}, definition);
  const chat = parseAIFillResponse('chat-completions', {choices: [{finish_reason: 'stop', message: {content: json}}]}, definition);
  const gemini = parseAIFillResponse('gemini', {candidates: [{finishReason: 'STOP', content: {parts: [{text: first}, {text: second}]}}]}, definition);
  for (const result of [responses, chat, gemini]) {
    assert.deepEqual(result.hairLength, answer.hairLength);
    assert.deepEqual(result.hairColor, answer.hairColor);
    assert.deepEqual(result.outfit, answer.outfit);
  }

  const invalid = {...answer, hairLength: {...answer.hairLength, id: 'not-in-library'}};
  assert.throws(() => parseAIFillResponse('responses', {output: [{content: [{type: 'output_text', text: JSON.stringify(invalid)}]}]}, definition), /设定库不匹配/);
});

test('rejects provider refusal and unfinished responses before parsing their text', () => {
  const definition = buildAIFillDefinition(official);
  const json = JSON.stringify(answerFor(definition));
  const cases = [
    ['responses', {status: 'incomplete', output: [{content: [{type: 'output_text', text: json}]}]}, 'ai-fill-incomplete'],
    ['chat-completions', {choices: [{finish_reason: 'length', message: {content: json}}]}, 'ai-fill-incomplete'],
    ['chat-completions', {choices: [{message: {content: json}}]}, 'ai-fill-incomplete'],
    ['gemini', {candidates: [{finishReason: 'MAX_TOKENS', content: {parts: [{text: json}]}}]}, 'ai-fill-incomplete'],
    ['gemini', {candidates: [{content: {parts: [{text: json}]}}]}, 'ai-fill-incomplete'],
    ['responses', {output: [{content: [{type: 'refusal', refusal: 'blocked'}]}]}, 'ai-fill-refused'],
    ['chat-completions', {choices: [{finish_reason: 'stop', message: {refusal: 'blocked', content: json}}]}, 'ai-fill-refused'],
    ['gemini', {promptFeedback: {blockReason: 'SAFETY'}, candidates: [{finishReason: 'STOP', content: {parts: [{text: json}]}}]}, 'ai-fill-refused'],
  ];

  for (const [protocol, response, code] of cases) {
    assert.throws(() => parseAIFillResponse(protocol, response, definition), error => error.code === code);
  }
  assert.throws(() => parseAIFillResponse('responses', null, definition), /不是有效 JSON/);
});

test('lists only supported resources and loads native OpenAI models with exclusions and pagination', async () => {
  clearAIFillModelCache();
  const resources = [
    savedResource('openai', 'openai', {key: 'fixture-key'}),
    savedResource('gemini', 'gemini', {key: 'gemini-key'}),
    savedResource('oauth', 'gemini-oauth', {clientId: 'fixture.apps.googleusercontent.com', project: 'fixture-project'}),
    savedResource('custom-openai', 'custom-openai', {url: 'https://gateway.example/v1/chat/completions', modelsURL: 'https://gateway.example/v1/models', key: 'custom-openai-key'}),
  ];
  const storage = browserStorage(resources);
  storage.setItem(API_RESOURCES_KEY, JSON.stringify([
    {id: 'image-only', name: 'image-only', provider: 'openai', config: {key: 'image-key'}},
  ]));
  assert.deepEqual(aiFillResources({storage}).map(({id}) => id), ['openai', 'gemini', 'custom-openai']);

  let calls = 0;
  const send = async (url, request) => {
    calls++;
    assert.equal(request.headers.Authorization, 'Bearer fixture-key');
    assert.equal(request.mode, 'cors');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    if (calls === 1) {
      assert.equal(url, 'https://api.openai.com/v1/models');
      return responseJSON({data: [
        {id: 'gpt-4o'}, {id: 'gpt-image-2.6'}, {id: 'gpt-4o-mini-transcribe'},
        {id: 'text-embedding-3-small'}, {id: 'omni-moderation-latest'}, {id: 'gpt-4o-realtime-preview'},
        {id: 'gpt-4o-search-preview'}, {id: 'whisper-1'}, {id: 'dall-e-3'},
      ], has_more: true, last_id: 'gpt-4o'});
    }
    assert.equal(new URL(url).searchParams.get('after'), 'gpt-4o');
    return responseJSON({data: [{id: 'o4-mini'}, {id: 'tts-1'}], has_more: false});
  };

  assert.deepEqual(await aiFillModels('openai', {storage, origin, send}), ['gpt-4o', 'o4-mini']);
  assert.deepEqual(await aiFillModels('openai', {storage, origin, send: () => assert.fail('cache should avoid another fetch')}), ['gpt-4o', 'o4-mini']);
  assert.equal(calls, 2);
});

test('lists OpenAI models newest first, hides snapshots with aliases, and caps the list at 200', async () => {
  clearAIFillModelCache();
  const storage = browserStorage([savedResource('openai', 'openai', {key: 'fixture-key'})]);
  const data = Array.from({length: 205}, (_, index) => ({id: `model-${index}`, created: 1000 + index}));
  data.push(
    {id: 'gpt-5.4-mini-2026-03-17', created: 10000},
    {id: 'gpt-5.4-mini', created: 5000},
  );

  const models = await aiFillModels('openai', {
    storage,
    origin,
    send: async () => responseJSON({data}),
  });

  assert.equal(models.length, 200);
  assert.equal(models[0], 'gpt-5.4-mini');
  assert.equal(models[1], 'model-204');
  assert(models.includes('gpt-5.4-mini'));
  assert(!models.includes('gpt-5.4-mini-2026-03-17'));
});

test('sorts timestamped models while preserving untimestamped model positions', async () => {
  clearAIFillModelCache();
  const storage = browserStorage([savedResource('openai', 'openai', {key: 'fixture-key'})]);
  const models = await aiFillModels('openai', {
    storage,
    origin,
    send: async () => responseJSON({data: [
      {id: 'older', created: 1},
      {id: 'provider-first'},
      {id: 'newer', created: 2},
      {id: 'provider-second'},
    ]}),
  });

  assert.deepEqual(models, ['newer', 'provider-first', 'older', 'provider-second']);
});

test('aborted model lookup is not shared with a reopened dialog', async () => {
  clearAIFillModelCache();
  const storage = browserStorage([savedResource('openai', 'openai', {key: 'fixture-key'})]);
  const firstController = new AbortController();
  let firstStarted;
  const firstRequestStarted = new Promise(resolve => { firstStarted = resolve; });
  let calls = 0;
  const send = async (_url, request) => {
    calls++;
    if (calls === 1) {
      firstStarted();
      return new Promise((_, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true});
      });
    }
    return responseJSON({data: [{id: 'gpt-4o'}]});
  };

  const first = aiFillModels('openai', {storage, origin, send, signal: firstController.signal});
  await firstRequestStarted;
  firstController.abort();
  const reopened = aiFillModels('openai', {storage, origin, send});

  await assert.rejects(first, error => error.name === 'AbortError');
  assert.deepEqual(await reopened, ['gpt-4o']);
  assert.equal(calls, 2);
});

test('Gemini filters image-output models while custom OpenAI and Gemini lists keep every model', async () => {
  clearAIFillModelCache();
  const resources = [
    savedResource('gemini', 'gemini', {key: 'gemini-key'}),
    savedResource('custom-openai', 'custom-openai', {url: 'https://gateway.example/v1/chat/completions', modelsURL: 'https://gateway.example/v1/models', key: 'custom-openai-key'}),
    savedResource('custom-gemini', 'custom-gemini', {url: 'https://gateway.example/v1beta/models/{model}:generateContent', modelsURL: 'https://gateway.example/v1beta/models', key: 'custom-gemini-key'}),
  ];
  const storage = browserStorage(resources);
  let geminiPages = 0;
  const geminiSend = async (url, request) => {
    assert.equal(request.headers['x-goog-api-key'], 'gemini-key');
    if (geminiPages++ === 0) {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models');
      return responseJSON({models: [
        {name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent']},
        {name: 'models/gemini-2.5-flash-image-preview', supportedGenerationMethods: ['generateContent']},
        {name: 'models/gemini-vision-only', supportedGenerationMethods: ['countTokens']},
        {name: 'models/imagen-4', supportedGenerationMethods: ['generateContent']},
        {name: 'models/gemini-text', supportedGenerationMethods: ['generateContent'], outputModalities: ['TEXT']},
        {name: 'models/gemini-output-image', supportedGenerationMethods: ['generateContent'], outputModalities: ['IMAGE']},
      ], nextPageToken: 'page-two'});
    }
    assert.equal(new URL(url).searchParams.get('pageToken'), 'page-two');
    return responseJSON({models: [{name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent']}]});
  };
  assert.deepEqual(await aiFillModels('gemini', {storage, origin, send: geminiSend}), ['gemini-2.5-pro', 'gemini-text', 'gemini-2.5-flash']);

  const customOpenAISend = async url => {
    assert.equal(url, 'https://gateway.example/v1/models');
    return responseJSON({data: [{id: 'gpt-4o'}, {id: 'gpt-image-2.6'}, {id: 'custom-id'}]});
  };
  assert.deepEqual(await aiFillModels('custom-openai', {storage, origin, send: customOpenAISend}), ['gpt-4o', 'custom-id']);

  const customGeminiSend = async url => {
    assert.equal(url, 'https://gateway.example/v1beta/models');
    return responseJSON({models: [
      {name: 'models/gemini-text', created: 1, supportedGenerationMethods: ['generateContent']},
      {name: 'models/gemini-output-image', created: 2, supportedGenerationMethods: ['generateContent'], outputModalities: ['IMAGE']},
    ]});
  };
  assert.deepEqual(await aiFillModels('custom-gemini', {storage, origin, send: customGeminiSend}), ['gemini-text']);
});

test('custom design resources without a model-list URL remain available for typed model IDs', async () => {
  clearAIFillModelCache();
  const storage = browserStorage([savedResource('custom-openai', 'custom-openai', {
    url: 'https://gateway.example/v1/chat/completions', key: 'design-key',
  })]);
  assert.deepEqual(await aiFillModels('custom-openai', {
    storage, origin, send: () => assert.fail('custom resource without a list URL must not fetch'),
  }), []);
});

test('refreshes cached model choices after resource key changes without putting key in cache key', async () => {
  clearAIFillModelCache();
  const storage = browserStorage([savedResource('openai', 'openai', {key: 'first-key'})]);
  const choices = [];
  const send = async (_url, request) => {
    choices.push(request.headers.Authorization);
    return responseJSON({data: [{id: 'gpt-4o'}]});
  };
  await aiFillModels('openai', {storage, origin, send});
  storage.setItem(DESIGN_API_RESOURCES_KEY, JSON.stringify([savedResource('openai', 'openai', {key: 'other-key'})]));
  await aiFillModels('openai', {storage, origin, send});
  assert.deepEqual(choices, ['Bearer first-key', 'Bearer other-key']);
});

test('AI fill sends request to selected resource, maps answer, reports image rejection, and aborts cleanly', async () => {
  const storage = browserStorage([savedResource('openai', 'openai', {key: 'fixture-key'})]);
  const definition = buildAIFillDefinition(official);
  const answer = answerFor(definition);
  answer.hairColor = {id: '', zh: '蓝色', en: 'blue', ja: '青色'};
  const result = await requestAIFill({resourceId: 'openai', model: 'gpt-4o', profile: official,
    description: '蓝发', image: {dataUrl: jpegURL}}, {
    storage, origin,
    send: async (url, request) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(request.headers.Authorization, 'Bearer fixture-key');
      assert.equal(request.method, 'POST');
      assert.equal(JSON.parse(request.body).input[1].content[1].image_url, jpegURL);
      return responseJSON({output: [{content: [{type: 'output_text', text: JSON.stringify(answer)}]}]});
    },
  });
  assert.deepEqual(result.hairColor, answer.hairColor);

  await assert.rejects(requestAIFill({resourceId: 'openai', model: 'gpt-4o', profile: official,
    image: {dataUrl: jpegURL}}, {storage, origin, send: async () => new Response(null, {status: 400})}), /这个模型可能不接受图片/);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(requestAIFill({resourceId: 'openai', model: 'gpt-4o', profile: official,
    description: '蓝发', signal: controller.signal}, {storage, origin, send: () => assert.fail('aborted request must not start')}), error => error.name === 'AbortError');

  const pendingController = new AbortController();
  let started;
  const requestStarted = new Promise(resolve => { started = resolve; });
  const pending = requestAIFill({resourceId: 'openai', model: 'gpt-4o', profile: official,
    description: '蓝发', signal: pendingController.signal}, {
    storage, origin,
    send: (_url, options) => {
      started(options.signal);
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), {once: true}));
    },
  });
  const outboundSignal = await requestStarted;
  pendingController.abort();
  assert.equal(outboundSignal.aborted, true);
  await assert.rejects(pending, error => error.name === 'AbortError');
});

test('AI fill does not send when selected design resource key, endpoint, or saved model changed', async () => {
  const openAIResource = savedResource('openai', 'openai', {key: 'first-key'});
  const storage = browserStorage([openAIResource]);
  const [selectedOpenAI] = aiFillResources({storage, origin});
  storage.setItem(DESIGN_API_RESOURCES_KEY, JSON.stringify([
    savedResource('openai', 'openai', {key: 'rotated-key'}),
  ]));

  await assert.rejects(requestAIFill({
    resourceId: 'openai', model: 'gpt-4o', profile: official, description: '蓝发',
    expectedResourceIdentity: {
      id: selectedOpenAI.id,
      endpointIdentity: selectedOpenAI.endpointIdentity,
      key: selectedOpenAI.key,
      model: selectedOpenAI.model,
    },
  }, {
    storage, origin,
    send: () => assert.fail('changed resource must not receive the fill request'),
  }), error => error.code === AI_FILL_RESOURCE_CHANGED);

  storage.setItem(DESIGN_API_RESOURCES_KEY, JSON.stringify([
    savedResource('openai', 'openai', {key: 'first-key', model: 'gpt-4o-mini'}),
  ]));
  await assert.rejects(requestAIFill({
    resourceId: 'openai', model: 'gpt-4o', profile: official, description: '蓝发',
    expectedResourceIdentity: {
      id: selectedOpenAI.id,
      endpointIdentity: selectedOpenAI.endpointIdentity,
      key: selectedOpenAI.key,
      model: selectedOpenAI.model,
    },
  }, {
    storage, origin,
    send: () => assert.fail('changed saved model must not receive the fill request'),
  }), error => error.code === AI_FILL_RESOURCE_CHANGED);

  storage.setItem(DESIGN_API_RESOURCES_KEY, JSON.stringify([]));
  await assert.rejects(requestAIFill({
    resourceId: 'openai', model: 'gpt-4o', profile: official, description: '蓝发',
    expectedResourceIdentity: {
      id: selectedOpenAI.id,
      endpointIdentity: selectedOpenAI.endpointIdentity,
      key: selectedOpenAI.key,
      model: selectedOpenAI.model,
    },
  }, {
    storage, origin,
    send: () => assert.fail('removed resource must not receive the fill request'),
  }), error => error.code === AI_FILL_RESOURCE_CHANGED);

  const firstCustom = savedResource('custom', 'custom-openai', {
    url: 'https://gateway.example/v1/chat/completions',
    modelsURL: 'https://gateway.example/v1/models', key: 'same-key',
  });
  storage.setItem(DESIGN_API_RESOURCES_KEY, JSON.stringify([firstCustom]));
  const [selectedCustom] = aiFillResources({storage, origin});
  storage.setItem(DESIGN_API_RESOURCES_KEY, JSON.stringify([savedResource('custom', 'custom-openai', {
    url: 'https://other.example/v1/chat/completions',
    modelsURL: 'https://other.example/v1/models', key: 'same-key',
  })]));

  await assert.rejects(requestAIFill({
    resourceId: 'custom', model: 'fixture-model', profile: official, description: '蓝发',
    expectedResourceIdentity: {
      id: selectedCustom.id,
      endpointIdentity: selectedCustom.endpointIdentity,
      key: selectedCustom.key,
      model: selectedCustom.model,
    },
  }, {
    storage, origin,
    send: () => assert.fail('changed endpoint must not receive the fill request'),
  }), error => error.code === AI_FILL_RESOURCE_CHANGED);
});

test('requires a usable resource and at least a picture or description', async () => {
  const emptyStorage = browserStorage([]);
  assert.deepEqual(aiFillResources({storage: emptyStorage, origin}), []);
  await assert.rejects(aiFillModels('missing', {storage: emptyStorage, origin}), /所选接口已不存在/);
  assert.throws(() => validateAIFillInput({}), /选择一张图片或填写简短描述/);
  assert.throws(() => validateAIFillFile(new Blob(['gif'], {type: 'image/gif'})), /请选择有效的 PNG/);
  assert.throws(() => validateAIFillInput({image: new Blob(['gif'], {type: 'image/gif'})}), /请选择有效的 PNG/);
  assert.deepEqual(validateAIFillInput({description: '  蓝色短发  '}), {hasImage: false, description: '蓝色短发'});
  assert.equal(validateAIFillInput({image: new Blob(['image'], {type: 'image/png'})}).hasImage, true);
});

function stubImageBrowser(t, width, height) {
  const encodings = [];
  const drawn = [];
  const created = [];
  const revoked = [];
  const removed = [];
  const context = {
    fillRect: (...args) => drawn.push(['fill', ...args]),
    drawImage: (_image, ...args) => drawn.push(['image', ...args]),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext(type, options) {
      assert.equal(type, '2d');
      assert.deepEqual(options, {alpha: false});
      return context;
    },
    toBlob(callback, type, quality) {
      encodings.push({type, quality, width: this.width, height: this.height});
      callback(new Blob(['jpeg'], {type}));
    },
  };
  const previous = new Map();
  for (const [name, value] of Object.entries({
    Image: class {
      naturalWidth = width;
      naturalHeight = height;
      [Symbol.for('nodejs.util.inspect.custom')]() { return '<IMG>'; }
      decode() { return Promise.resolve(); }
      removeAttribute(name) { removed.push(name); }
    },
    document: {createElement: name => { assert.equal(name, 'canvas'); return canvas; }},
  })) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable: true, value});
  }
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  t.mock.method(URL, 'createObjectURL', file => { created.push(file.type); return 'blob:ai-fill-fixture'; });
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  return {canvas, encodings, drawn, created, revoked, removed};
}

test('prepares original PNG into a bounded JPEG and releases browser resources', async t => {
  const {canvas, encodings, drawn, created, revoked, removed} = stubImageBrowser(t, 2560, 960);
  const original = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0])], {type: 'image/png'});
  const prepared = await prepareAIFillImage(original);
  assert.ok(prepared.original === original);
  assert.equal(prepared.blob.type, 'image/jpeg');
  assert.equal(prepared.dataUrl, `data:image/jpeg;base64,${btoa('jpeg')}`);
  assert.deepEqual(encodings, [{type: 'image/jpeg', quality: 0.85, width: 1024, height: 384}]);
  assert.deepEqual(drawn, [['fill', 0, 0, 1024, 384], ['image', 0, 0, 1024, 384]]);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.deepEqual(created, ['image/png']);
  assert.deepEqual(revoked, ['blob:ai-fill-fixture']);
  assert.deepEqual(removed, ['src']);
});

test('keeps smaller image dimensions and honors abort during image preparation', async t => {
  const {encodings, created, revoked} = stubImageBrowser(t, 300, 400);
  const png = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0])], {type: 'image/png'});
  await prepareAIFillImage(png);
  assert.deepEqual(encodings, [{type: 'image/jpeg', quality: 0.85, width: 300, height: 400}]);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(prepareAIFillImage(png, {signal: controller.signal}), error => error.name === 'AbortError');
  assert.deepEqual(created, ['image/png']);
  assert.deepEqual(revoked, ['blob:ai-fill-fixture']);
});
