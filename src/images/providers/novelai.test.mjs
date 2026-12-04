import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  novelaiAnlasSizes,
  novelaiErrorMessages,
  novelaiImageProvider,
  novelaiMaximumReferenceBytes,
  novelaiModelDefaults,
  novelaiModels,
  novelaiSamplers,
  novelaiSizes,
  novelaiUndesiredContentPresets,
} from './novelai.mjs';
import {imageCapabilities, imageOptionFields} from '../image-options.mjs';
import {resolveImagePreference} from '../image-preferences.mjs';

const pngSignature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function dataURL(mimeType, bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function barePngBlob() {
  return new Blob([pngSignature], {type: 'image/png'});
}

async function generateV5Body(model, options) {
  let config;
  await novelaiImageProvider.generate({
    resource: resource(model),
    model,
    prompt: 'a quiet garden',
    options,
    references: [],
  }, async request => {
    config = request;
    return barePngBlob();
  });
  const requestPart = [...config.init.body.entries()].find(([name]) => name === 'request')[1];
  return JSON.parse(await requestPart.text());
}

function resource(model = 'nai-diffusion-4-5-full') {
  return {key: 'persistent-token', model};
}

test('NovelAI catalogs expose models, sizes, samplers, and model-specific presets', () => {
  assert.deepEqual(novelaiModels, [
    'nai-diffusion-4-5-full',
    'nai-diffusion-4-5-curated',
    'nai-diffusion-5-full',
    'nai-diffusion-5-full-medium',
    'nai-diffusion-5-curated',
  ]);
  assert.deepEqual(novelaiSizes, [
    '832x1216',
    '1216x832',
    '1024x1024',
    '1024x1536',
    '1536x1024',
    '1472x1472',
    '1088x1920',
    '1920x1088',
  ]);
  assert.deepEqual(novelaiAnlasSizes, [
    '1024x1536',
    '1536x1024',
    '1472x1472',
    '1088x1920',
    '1920x1088',
  ]);
  assert.deepEqual(
    novelaiSizes.filter(size => !novelaiAnlasSizes.includes(size)),
    ['832x1216', '1216x832', '1024x1024'],
  );
  assert.deepEqual(novelaiSamplers, [
    'k_dpmpp_2m',
    'k_euler_ancestral',
    'k_euler',
    'k_dpm_2',
    'k_dpmpp_2s_ancestral',
    'k_dpmpp_sde',
    'k_dpm_fast',
    'ddim',
    'k_dpmpp_2m_sde',
  ]);
  assert.deepEqual(novelaiUndesiredContentPresets('nai-diffusion-4-5-full'), [
    'heavy', 'light', 'furry', 'human', 'none',
  ]);
  assert.deepEqual(novelaiUndesiredContentPresets('nai-diffusion-4-5-curated'), [
    'heavy', 'light', 'human', 'none',
  ]);
  assert.deepEqual(novelaiUndesiredContentPresets('nai-diffusion-5-full'), [
    'heavy', 'light', 'furry', 'human', 'none',
  ]);
  assert.deepEqual(novelaiModelDefaults('nai-diffusion-4-5-full'), {
    size: '832x1216',
    scale: 5,
    steps: 28,
    sampler: 'k_euler_ancestral',
    strength: 0.7,
    ucPreset: 0,
    qualityToggle: true,
  });
  assert.deepEqual(novelaiModelDefaults('nai-diffusion-5-full-medium'), {
    size: '832x1216',
    scale: 7,
    steps: 14,
    sampler: 'k_euler_ancestral',
    strength: 0.7,
    ucPresetId: 'heavy',
    qualityPresetId: 'standard',
  });
});

test('NovelAI V5 Full Medium resolves pinned defaults and hides fixed settings in the drawer', () => {
  const model = 'nai-diffusion-5-full-medium';
  const caps = imageCapabilities('novelai', 'novelai', model);
  const fields = imageOptionFields(caps);
  const fieldKeys = fields.map(field => field.key);
  const defaults = resolveImagePreference({}, 'novelai:novelai:' + model, caps, true).values;

  assert.deepEqual(caps.fixedFields, ['steps', 'sampler', 'ucPresetId']);
  assert.equal(caps.defaults.steps, 14);
  assert.equal(caps.defaults.sampler, 'k_euler_ancestral');
  assert.equal(caps.defaults.ucPresetId, 'heavy');
  assert.ok(!fieldKeys.includes('steps'));
  assert.ok(!fieldKeys.includes('sampler'));
  assert.ok(!fieldKeys.includes('ucPresetId'));
  assert.ok(fieldKeys.includes('scale'));
  assert.ok(fieldKeys.includes('n'));
  assert.ok(fieldKeys.includes('qualityPresetId'));
  assert.equal(defaults.steps, undefined);
  assert.equal(defaults.sampler, undefined);
  assert.equal(defaults.ucPresetId, undefined);
  assert.equal(defaults.scale, 7);
  assert.equal(defaults.qualityPresetId, 'standard');
});

test('NovelAI verifies persistent token through subscription and returns built-in models', async () => {
  let call;
  const models = await novelaiImageProvider.verify({resource: resource()}, async config => {
    call = config;
    return {tier: 'opus'};
  });

  assert.equal(call.url, 'https://image.novelai.net/user/subscription');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.headers.Authorization, 'Bearer persistent-token');
  assert.deepEqual(models, novelaiModels);
});

test('NovelAI V4.5 sends JSON img2img request with base64 PNG reference', async t => {
  const originalCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    value: async () => ({width: 1024, height: 1024, close() {}}),
  });
  t.after(() => {
    if (originalCreateImageBitmap) Object.defineProperty(globalThis, 'createImageBitmap', originalCreateImageBitmap);
    else delete globalThis.createImageBitmap;
  });

  const reference = dataURL('image/png', pngSignature);
  let call;
  const result = await novelaiImageProvider.generate({
    resource: resource('nai-diffusion-4-5-curated'),
    model: 'nai-diffusion-4-5-curated',
    prompt: 'a quiet garden',
    options: {
      size: '1024x1024',
      steps: 31,
      scale: 5.4,
      sampler: 'ddim',
      n: 2,
      ucPreset: 'human',
      qualityToggle: true,
      strength: 0.42,
    },
    references: [{}],
    referenceDataURLs: async () => [reference],
  }, async config => {
    call = config;
    return barePngBlob();
  });

  const body = JSON.parse(call.init.body);
  const parameters = body.parameters;
  assert.equal(call.url, 'https://image.novelai.net/ai/generate-image');
  assert.equal(call.responseType, 'blob');
  assert.equal(call.init.headers.Authorization, 'Bearer persistent-token');
  assert.equal(call.init.headers['Content-Type'], 'application/json');
  assert.equal(body.input, 'a quiet garden, location, masterpiece, no text, -0.8::feet::, rating:general');
  assert.equal(body.action, 'img2img');
  assert.equal(body.model, 'nai-diffusion-4-5-curated');
  assert.equal(parameters.params_version, 3);
  assert.equal(parameters.width, 1024);
  assert.equal(parameters.height, 1024);
  assert.equal(parameters.steps, 31);
  assert.equal(parameters.scale, 5.4);
  assert.equal(parameters.sampler, 'ddim');
  assert.equal(parameters.n_samples, 2);
  assert.ok(Number.isInteger(parameters.seed) && parameters.seed >= 1 && parameters.seed <= 0xfffffff8);
  assert.equal(parameters.ucPreset, 2);
  assert.equal(parameters.qualityToggle, true);
  assert.equal(parameters.image, reference.slice(reference.indexOf(',') + 1));
  assert.equal(parameters.strength, 0.42);
  assert.equal(parameters.noise, 0);
  assert.equal(parameters.extra_noise_seed, parameters.seed);
  assert.equal(parameters.noise_schedule, undefined);
  assert.equal(parameters.negative_prompt, 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, bad anatomy, bad hands, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, @_@, mismatched pupils, glowing eyes, negative space, blank page');
  assert.equal(parameters.v4_prompt.caption.base_caption, 'a quiet garden, location, masterpiece, no text, -0.8::feet::, rating:general');
  assert.deepEqual(parameters.v4_prompt.caption.char_captions, []);
  assert.equal(parameters.v4_prompt.use_coords, false);
  assert.equal(parameters.v4_prompt.use_order, true);
  assert.equal(parameters.v4_negative_prompt.caption.base_caption, parameters.negative_prompt);
  assert.equal(result.images.length, 1);
  assert.ok(result.images[0] instanceof Blob);
});

test('NovelAI V5 sends PNG reference part before request JSON part', async () => {
  const originalCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  const originalOffscreenCanvas = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  let bitmapClosed = false;
  let drawImageArguments;

  class CanvasMock {
    constructor(width, height) {
      this.width = width;
      this.height = height;
    }

    getContext() {
      return {drawImage(...args) { drawImageArguments = args; }};
    }

    async convertToBlob({type}) {
      return new Blob([pngSignature], {type});
    }
  }

  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    value: async () => ({width: 24, height: 32, close() { bitmapClosed = true; }}),
  });
  Object.defineProperty(globalThis, 'OffscreenCanvas', {configurable: true, value: CanvasMock});

  try {
    let call;
    const result = await novelaiImageProvider.generate({
      resource: resource('nai-diffusion-5-full'),
      model: 'nai-diffusion-5-full',
      prompt: 'a quiet garden',
      options: {
        size: '1216x832',
        steps: 28,
        scale: 7,
        sampler: 'k_euler_ancestral',
        n: 3,
        ucPresetId: 'furry',
        qualityPresetId: 'light',
        strength: 0.7,
      },
      references: [{}],
      referenceDataURLs: async () => [dataURL('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff]))],
    }, async config => {
      call = config;
      return barePngBlob();
    });

    const entries = [...call.init.body.entries()];
    assert.deepEqual(entries.map(([name]) => name), ['image', 'request']);
    assert.equal(entries[0][1].type, 'image/png');
    assert.equal(entries[0][1].name, 'blob');
    assert.equal(entries[1][1].type, 'application/json');
    assert.equal(entries[1][1].name, 'blob');
    assert.equal(call.init.headers.Authorization, 'Bearer persistent-token');
    assert.equal(call.init.headers['Content-Type'], undefined);
    assert.equal(call.responseType, 'blob');

    const body = JSON.parse(await entries[1][1].text());
    const parameters = body.parameters;
    assert.equal(body.action, 'img2img');
    assert.equal(parameters.params_version, 4);
    assert.equal(parameters.image, 'image');
    assert.match(parameters.image_cache_secret_key, /^[\da-f]{64}$/);
    assert.equal(parameters.width, 1216);
    assert.equal(parameters.height, 832);
    assert.equal(parameters.n_samples, 3);
    assert.equal(parameters.steps, 28);
    assert.ok(Number.isInteger(parameters.seed) && parameters.seed >= 1 && parameters.seed <= 0xfffffff8);
    assert.equal(parameters.ucPresetId, 'furry');
    assert.equal(parameters.qualityPresetId, 'light');
    assert.equal(parameters.strength, 0.7);
    assert.equal(parameters.noise, 0);
    assert.equal(parameters.extra_noise_seed, parameters.seed);
    assert.equal(parameters.noise_schedule, 'karras');
    assert.equal(body.input, 'a quiet garden, very aesthetic, amazing quality, no text');
    assert.equal(parameters.v4_prompt.caption.base_caption, 'a quiet garden, very aesthetic, amazing quality, no text');
    assert.equal(parameters.negative_prompt, 'nsfw, {worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic');
    assert.equal(parameters.v4_negative_prompt.caption.base_caption, parameters.negative_prompt);
    assert.equal(parameters.v4_prompt.use_coords, false);
    assert.equal(parameters.v4_prompt.use_order, true);
    assert.equal(drawImageArguments[0].width, 24);
    assert.equal(drawImageArguments[0].height, 32);
    assert.deepEqual(drawImageArguments.slice(1), [0, 0, 1216, 832]);
    assert.ok(bitmapClosed);
    assert.equal(result.images.length, 1);
    assert.ok(result.images[0] instanceof Blob);
  } finally {
    if (originalCreateImageBitmap) Object.defineProperty(globalThis, 'createImageBitmap', originalCreateImageBitmap);
    else delete globalThis.createImageBitmap;
    if (originalOffscreenCanvas) Object.defineProperty(globalThis, 'OffscreenCanvas', originalOffscreenCanvas);
    else delete globalThis.OffscreenCanvas;
  }
});

test('NovelAI V5 text-only requests remain multipart', async () => {
  let call;
  await novelaiImageProvider.generate({
    resource: resource('nai-diffusion-5-curated'),
    model: 'nai-diffusion-5-curated',
    prompt: 'a quiet garden',
    options: {},
    references: [],
  }, async config => {
    call = config;
    return barePngBlob();
  });

  const entries = [...call.init.body.entries()];
  assert.deepEqual(entries.map(([name]) => name), ['request']);
  assert.equal(entries[0][1].type, 'application/json');
  const body = JSON.parse(await entries[0][1].text());
  assert.equal(body.action, 'generate');
  assert.equal(body.parameters.params_version, 4);
  assert.equal(body.parameters.ucPresetId, 'heavy');
  assert.equal(body.parameters.qualityPresetId, 'standard');
});

test('NovelAI V5 Full Medium sends pinned fixed settings by default', async () => {
  const body = await generateV5Body('nai-diffusion-5-full-medium', {});

  assert.equal(body.parameters.steps, 14);
  assert.equal(body.parameters.sampler, 'k_euler_ancestral');
  assert.equal(body.parameters.ucPresetId, 'heavy');
  assert.equal(body.parameters.qualityPresetId, 'standard');
});

test('NovelAI V5 Full Medium ignores unsupported overrides and keeps editable options', async () => {
  const body = await generateV5Body('nai-diffusion-5-full-medium', {
    size: '1216x832',
    steps: 40,
    scale: 6.3,
    sampler: 'ddim',
    n: 3,
    ucPresetId: 'light',
    qualityPresetId: 'light',
  });

  assert.equal(body.parameters.steps, 14);
  assert.equal(body.parameters.sampler, 'k_euler_ancestral');
  assert.equal(body.parameters.ucPresetId, 'heavy');
  assert.equal(body.parameters.width, 1216);
  assert.equal(body.parameters.height, 832);
  assert.equal(body.parameters.scale, 6.3);
  assert.equal(body.parameters.n_samples, 3);
  assert.equal(body.parameters.qualityPresetId, 'light');
});

test('NovelAI maps token, subscription, and single-generation errors', () => {
  assert.equal(novelaiImageProvider.error({statusCode: 401, message: 'unauthorized'}, 401).messageKey, novelaiErrorMessages.auth);
  assert.equal(novelaiImageProvider.error({statusCode: 402, message: 'no Anlas'}, 402).messageKey, novelaiErrorMessages.anlas);
  assert.equal(novelaiImageProvider.error({statusCode: 429, message: 'busy'}, 429).messageKey, novelaiErrorMessages.busy);
  assert.equal(novelaiImageProvider.error(undefined, 402).messageKey, novelaiErrorMessages.anlas);
  assert.equal(novelaiImageProvider.error(undefined, 429).messageKey, novelaiErrorMessages.busy);
  assert.equal(novelaiImageProvider.error({statusCode: 400, message: 'bad request'}, 400), undefined);
});

test('NovelAI enforces decimal 10 MB reference limit before image decoding', async () => {
  const oversized = 'A'.repeat(Math.ceil(novelaiMaximumReferenceBytes * 4 / 3) + 4);
  let requestCalled = false;
  await assert.rejects(novelaiImageProvider.generate({
    resource: resource(),
    model: 'nai-diffusion-4-5-full',
    prompt: 'a quiet garden',
    options: {},
    references: [{}],
    referenceDataURLs: async () => [`data:image/png;base64,${oversized}`],
  }, async () => {
    requestCalled = true;
    return barePngBlob();
  }), error => error.messageKey === novelaiErrorMessages.reference);
  assert.equal(requestCalled, false);
});

test('NovelAI maps malformed response bytes to one translated error and preserves cancellation', async () => {
  await assert.rejects(novelaiImageProvider.generate({
    resource: resource(),
    model: 'nai-diffusion-4-5-full',
    prompt: 'a quiet garden',
    options: {},
    references: [],
  }, async () => new Blob(['invalid response'])), error => error.messageKey === novelaiErrorMessages.imageData);

  const abortError = new DOMException('Aborted', 'AbortError');
  await assert.rejects(novelaiImageProvider.generate({
    resource: resource(),
    model: 'nai-diffusion-4-5-full',
    prompt: 'a quiet garden',
    options: {},
    references: [],
  }, async () => {
    throw abortError;
  }), error => error === abortError);
});
