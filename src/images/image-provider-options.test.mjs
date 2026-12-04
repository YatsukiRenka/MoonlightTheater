import assert from 'node:assert/strict';
import {test} from 'node:test';
import {imageCapabilities, imageOptionFields, prepareImageOptions, validateReferenceImages} from './image-options.mjs';
import {applyImagePreset, resolveImagePreference, updateImagePreference} from './image-preferences.mjs';
import {modelPrice, summarizeImageUsage} from './image-usage.mjs';
import {localizeImageJobError} from './image-job-view.mjs';
import {t} from '../ui/i18n.mjs';

const field = (caps, key, hasReferences = false) => imageOptionFields(caps, {}, hasReferences).find(item => item.key === key);

test('PNG and JPEG preferences carry between compatible providers and remain usable after reload', () => {
  const openai = imageCapabilities('openai', 'openai', 'gpt-image-2');
  const gemini = imageCapabilities('gemini-oauth', 'gemini', 'gemini-3.1-flash-image');
  const seedream = imageCapabilities('seedream', 'seedream', 'doubao-seedream-5-0-pro-260628');
  const seedream4 = imageCapabilities('seedream', 'seedream', 'doubao-seedream-4-0-20260415');
  const seedreamKey = 'seedream:doubao-seedream-5-0-pro-260628';
  const fromOpenAI = applyImagePreset({presets: [{name: 'JPEG', base: {output_format: 'jpeg'}}]}, 'JPEG');
  const fromGemini = {base: {mimeType: 'image/png'}};
  assert.deepEqual(resolveImagePreference(fromOpenAI, seedreamKey, seedream).adjusted, []);
  assert.equal(resolveImagePreference(fromOpenAI, seedreamKey, seedream).values.outputFormat, 'jpeg');
  assert.equal(resolveImagePreference(fromGemini, seedreamKey, seedream).values.outputFormat, 'png');
  assert.equal(resolveImagePreference(fromOpenAI, 'seedream:v4', seedream4).values.outputFormat, undefined);

  const updated = updateImagePreference(fromGemini, seedreamKey, 'outputFormat', 'jpeg', seedream);
  const reloaded = JSON.parse(JSON.stringify(updated));
  assert.equal(resolveImagePreference(reloaded, 'openai:gpt-image-2', openai).values.output_format, 'jpeg');
  assert.equal(resolveImagePreference(reloaded, 'gemini:flash', gemini).values.mimeType, 'image/jpeg');
  assert.equal(prepareImageOptions(seedream, resolveImagePreference(reloaded, seedreamKey, seedream).values).outputFormat, 'jpeg');
});

test('old Seedream model overrides still take priority and can be cleared through the drawer', () => {
  const seedream = imageCapabilities('seedream', 'seedream', 'doubao-seedream-5-5-261028');
  const seedreamKey = 'seedream:doubao-seedream-5-5-261028';
  const old = {version: 1, base: {output_format: 'jpeg'}, overrides: {[seedreamKey]: {outputFormat: 'png'}}};
  assert.equal(resolveImagePreference(old, seedreamKey, seedream).values.outputFormat, 'png');

  const updated = updateImagePreference(old, seedreamKey, 'outputFormat', '', seedream);
  assert.equal(resolveImagePreference(updated, seedreamKey, seedream).values.outputFormat, '');
  assert.equal(updated.overrides[seedreamKey], undefined);
});

test('DashScope offers six outputs for Qwen 2.0 and checks edit references before generation', () => {
  const generation = imageCapabilities('dashscope', 'dashscope', 'qwen-image-2.0-pro');
  const edit = imageCapabilities('dashscope', 'dashscope', 'qwen-image-edit-max');
  const file = {type: 'image/webp', size: 10_000_000};

  assert.deepEqual(field(generation, 'n').values.map(([value]) => value), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(field(generation, 'aspectRatio').values.map(([value]) => value), ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16']);
  assert.deepEqual(field(generation, 'imageSize').values.map(([value]) => value), ['1K', '2K']);
  assert.equal(field(generation, 'promptExtend').values[0][0], 'false');
  assert.throws(() => validateReferenceImages([], edit, {requireMinimum: true}));
  assert.doesNotThrow(() => validateReferenceImages([file, file, file], edit, {requireMinimum: true}));
  assert.throws(() => validateReferenceImages([file, file, file, file], edit));
  assert.throws(() => validateReferenceImages([{...file, size: file.size + 1}], edit));
});

test('NovelAI shows the free-size presets, model defaults, preset families, and decimal img2img strength', () => {
  const model = 'nai-diffusion-5-full';
  const key = 'novelai:novelai:' + model;
  const v5 = imageCapabilities('novelai', 'novelai', model);
  const curated = imageCapabilities('novelai', 'novelai', 'nai-diffusion-4-5-curated');
  const sizes = field(v5, 'size').values;
  assert.deepEqual(sizes.map(([value]) => value), [
    '832x1216', '1216x832', '1024x1024', '1024x1536', '1536x1024', '1472x1472', '1088x1920', '1920x1088',
  ]);
  assert.ok(sizes.slice(0, 3).every(([, label]) => !label.includes('Anlas')));
  assert.ok(sizes.slice(3).every(([, label]) => label.includes('Anlas')));
  assert.deepEqual(field(v5, 'ucPresetId').values.map(([value]) => value), ['heavy', 'light', 'furry', 'human', 'none']);
  assert.deepEqual(field(v5, 'qualityPresetId').values.map(([value]) => value), ['standard', 'light', 'none']);
  assert.deepEqual(field(curated, 'ucPreset').values.map(([value]) => value), ['0', '1', '2', '3']);
  assert.deepEqual(field(curated, 'qualityToggle').values.map(([value]) => value), ['true', 'false']);
  assert.equal(resolveImagePreference({}, key, curated).values.scale, 5);
  assert.equal(field(v5, 'strength'), undefined);

  const defaults = resolveImagePreference({}, key, v5, true).values;
  assert.equal(defaults.steps, 28);
  assert.equal(defaults.scale, 7);
  assert.equal(defaults.sampler, 'k_euler_ancestral');
  assert.equal(defaults.strength, 0.7);
  const settings = updateImagePreference({}, key, 'strength', '0.73', v5);
  assert.equal(prepareImageOptions(v5, resolveImagePreference(settings, key, v5, true).values, true).strength, 0.73);
  assert.throws(() => prepareImageOptions(v5, {strength: 0.735}, true));
  const file = {type: 'image/png', size: 1024};
  assert.throws(() => validateReferenceImages([file, file], v5));
});

test('DashScope estimates USD per output and adds the Qwen 3.0 Pro reference charge once per request', () => {
  const model = 'qwen-image-3.0-pro';
  const estimate = options => summarizeImageUsage({}, 'dashscope', modelPrice('dashscope', model, {}, options), 2).cost;
  const withReferences = estimate({resolution: '1K', referenceCount: 2});
  assert.ok(Math.abs(withReferences.value - 0.086) < 1e-9);
  assert.equal(withReferences.currency, 'USD');
  assert.deepEqual(estimate({resolution: '2K'}), {value: 0.15, currency: 'USD', source: 'official'});
  assert.equal(modelPrice('dashscope', 'qwen-image-2.0', {}).perImage, 0.035);
  assert.equal(modelPrice('novelai', 'nai-diffusion-5-full', {}), null);
});

test('the job view keeps NovelAI credit and concurrency errors specific to NovelAI', () => {
  const message = (provider, warningStatus) => localizeImageJobError({
    snapshot: {provider}, result: {warningStatus},
  });
  assert.equal(message('novelai', 402), t('Anlas 不足，或当前账户未开通 NovelAI 订阅。'));
  assert.equal(message('novelai', 429), t('NovelAI 正在处理另一项生图任务，请等待其完成后重试。'));
  assert.equal(message('openai', 429), t('已达到接口速率限制或配额，请稍后再试。'));
});
