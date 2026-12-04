import assert from 'node:assert/strict';
import {test} from 'node:test';
import {imageAspectMatch, imageCapabilities, imageOptionFields, imageOptionRatio} from './image-options.mjs';
import {
  IMAGE_PREFERENCES_KEY, applyImagePreset, createImagePreferences, deleteImagePreset,
  migrateImagePreferences, mutateImagePreferences, readImagePreferences, readImageSelection, renameImagePreset,
  resolveImagePreference, saveImagePreset, saveImageSelection, selectedImageModel, selectedImageResource,
  setReferenceCharacterPrompt, updateImagePreference,
} from './image-preferences.mjs';

const openAI = (model = 'gpt-image-2.6-sunburst') => imageCapabilities('openai', 'openai', model);
const gemini = (model = 'gemini-nano-banana-2.1') => imageCapabilities('gemini', 'gemini', model);

function memoryStorage(entries = []) {
  const data = new Map(entries);
  return {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
}

test('stale tabs apply option and preset mutations to current storage under the shared lock', async t => {
  const storage = memoryStorage();
  const legacy = {settings: {}};
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let tail = Promise.resolve();
  let acquisitions = 0;
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {locks: {request(name, action) {
    assert.equal(name, IMAGE_PREFERENCES_KEY);
    acquisitions++;
    const next = tail.then(action);
    tail = next.catch(() => {});
    return next;
  }}}});
  t.after(() => Object.defineProperty(globalThis, 'navigator', original));
  const tabA = change => mutateImagePreferences(change, legacy, storage);
  const tabB = change => mutateImagePreferences(change, legacy, storage);
  await Promise.all([tabA(state => saveImagePreset(state, 'Portrait')), tabB(state => saveImagePreset(state, 'Landscape'))]);
  await Promise.all([
    tabA(state => updateImagePreference(state, 'openai:a', 'quality', 'high', openAI())),
    tabB(state => renameImagePreset(state, 'Portrait', 'Headshot')),
    tabB(state => updateImagePreference(state, 'openai:b', 'n', '2', openAI())),
  ]);
  await tabA(state => deleteImagePreset(state, 'Landscape'));
  const latest = readImagePreferences(legacy, storage);
  assert.deepEqual(latest.presets.map(preset => preset.name), ['Headshot']);
  assert.equal(latest.base.quality, 'high');
  assert.equal(latest.base.n, '2');
  assert.equal(acquisitions, 6);
});

test('storage failures keep unacknowledged edits in memory and merge later edits onto them', async () => {
  const initial = createImagePreferences({base: {n: '3', aspectRatio: '1:1'}});
  const data = new Map([[IMAGE_PREFERENCES_KEY, JSON.stringify(initial)]]);
  let failWrites = true;
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (failWrites) throw new Error('quota exceeded');
      data.set(key, value);
    },
  };
  const legacy = {settings: {}};
  const model = 'openai:openai:gpt-image-2.6-sunburst';

  const failed = await mutateImagePreferences(state => updateImagePreference(state, model, 'n', '1', openAI()), legacy, storage);
  assert.equal(failed.saved, false);
  assert.equal(failed.preferences.base.n, '1');
  assert.equal(readImagePreferences(legacy, storage).base.n, '1');

  data.set(IMAGE_PREFERENCES_KEY, JSON.stringify(createImagePreferences({base: {n: '3', aspectRatio: '2:3'}})));
  failWrites = false;
  const saved = await mutateImagePreferences(state => updateImagePreference(state, model, 'quality', 'low', openAI()), legacy, storage);

  assert.equal(saved.saved, true);
  assert.equal(saved.preferences.base.n, '1');
  assert.equal(saved.preferences.base.quality, 'low');
  assert.equal(saved.preferences.base.aspectRatio, '2:3');
  assert.deepEqual(readImagePreferences(legacy, storage), saved.preferences);
});

test('studio reload restores the chosen resource and model, with safe fallbacks after removal', () => {
  const storage = memoryStorage([['moonlight-image-preferences', JSON.stringify({provider: 'openai',
    settings: {legacy: {n: 2}}, aspect: 'portrait'})]]);
  const selection = readImageSelection(storage);
  assert.equal(selection.resourceId, 'openai');
  selection.resourceId = 'gateway-b';
  selection.models['gateway-b'] = 'portrait-model';
  saveImageSelection(selection, storage);
  const reloaded = readImageSelection(storage);
  assert.deepEqual(reloaded.settings, {legacy: {n: 2}});
  assert.equal(reloaded.aspect, 'portrait');
  const resources = [
    {id: 'gateway-a', ready: true, model: 'first', models: ['first']},
    {id: 'gateway-b', ready: true, model: 'second', models: ['second', 'portrait-model']},
  ];
  const selected = selectedImageResource(resources, reloaded.resourceId);
  assert.equal(selected.id, 'gateway-b');
  assert.equal(selectedImageModel(selected, reloaded.models[selected.id]), 'portrait-model');
  assert.equal(selectedImageModel({...selected, models: ['second']}, reloaded.models[selected.id]), 'second');
  assert.equal(selectedImageResource(resources.slice(0, 1), reloaded.resourceId).id, 'gateway-a');
});
test('saved preferences normalize their version and migrate legacy settings into model overrides', () => {
  const legacy = {
    'openai:openai:gpt-image-2': {size: '1024x1536', quality: 'high'},
    'gemini:gemini:gemini-nano-banana-2.1': {aspectRatio: '8:1', imageSize: '4K'},
  };
  const migrated = migrateImagePreferences(null, legacy, 'portrait');

  assert.equal(IMAGE_PREFERENCES_KEY, 'moonlight-image-options-v1');
  assert.equal(migrated.version, 1);
  assert.deepEqual(migrated.base, {size: '1024x1536', aspectRatio: '2:3'});
  assert.deepEqual(migrated.overrides, legacy);

  const updated = migrateImagePreferences({
    version: 1,
    base: {aspectRatio: '3:2'},
    overrides: {'openai:openai:gpt-image-2': {quality: 'low'}},
  }, legacy, 'portrait');
  assert.equal(updated.base.aspectRatio, '3:2');
  assert.deepEqual(updated.overrides['openai:openai:gpt-image-2'], {quality: 'low'});

  const modelKey = 'openai:openai:gpt-image-2';
  const edited = updateImagePreference(migrated, modelKey, 'quality', 'medium', openAI());
  const reloaded = migrateImagePreferences(edited, legacy, 'landscape');
  assert.equal(reloaded.base.quality, 'medium');
  assert.equal(reloaded.overrides[modelKey].quality, undefined);
  assert.equal(reloaded.base.aspectRatio, '2:3');
  assert.deepEqual(createImagePreferences({base: ['invalid'], presets: [null]}), {
    version: 1, referenceCharacterPrompt: true, base: {}, overrides: {}, presets: [],
  });
});

test('reference character prompt defaults on and survives a failed write merged with newer preferences', async () => {
  const initial = createImagePreferences();
  assert.equal(initial.referenceCharacterPrompt, true);
  assert.equal(migrateImagePreferences({version: 1}, {}, '').referenceCharacterPrompt, true);

  const data = new Map([[IMAGE_PREFERENCES_KEY, JSON.stringify(initial)]]);
  let failWrites = true;
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (failWrites) throw new Error('quota exceeded');
      data.set(key, value);
    },
  };
  const legacy = {settings: {}};
  const disabled = await mutateImagePreferences(state => setReferenceCharacterPrompt(state, false), legacy, storage);
  assert.equal(disabled.saved, false);
  assert.equal(readImagePreferences(legacy, storage).referenceCharacterPrompt, false);

  data.set(IMAGE_PREFERENCES_KEY, JSON.stringify(createImagePreferences({base: {n: '3'}})));
  failWrites = false;
  const saved = await mutateImagePreferences(state => updateImagePreference(state,
    'openai:openai:gpt-image-2.6-sunburst', 'quality', 'high', openAI()), legacy, storage);

  assert.equal(saved.saved, true);
  assert.equal(saved.preferences.referenceCharacterPrompt, false);
  assert.equal(saved.preferences.base.n, '3');
  assert.equal(saved.preferences.base.quality, 'high');
});

test('resolution intersects base options with capabilities and clamps to nearest supported values', () => {
  const state = {
    base: {aspectRatio: '8:1', n: '14', quality: 'max', imageSize: '4K'},
    overrides: {'openai:openai:gpt-image-1.5': {quality: 'medium'}},
  };
  const resolved = resolveImagePreference(state, 'openai:openai:gpt-image-1.5', openAI('gpt-image-1.5'));

  assert.equal(resolved.values.size, '1536x1024');
  assert.equal(resolved.values.n, '10');
  assert.equal(resolved.values.quality, 'medium');
  assert.equal('imageSize' in resolved.values, false);
  assert.deepEqual(resolved.adjusted.map(({key}) => key), ['size', 'n', 'imageSize']);
  assert.equal(resolved.adjusted[0].from, '8:1');
  assert.equal(resolved.adjusted[0].to, '1536x1024');
  assert(resolved.adjusted.every(({label}) => label));
});

test('base ratio and size cross provider aliases while model overrides remain authoritative', () => {
  const openAIKey = 'openai:openai:gpt-image-2.6-sunburst';
  const geminiKey = 'gemini:gemini:gemini-nano-banana-2.1';
  let state = updateImagePreference({}, openAIKey, 'size', '1024x1536', openAI());
  let resolved = resolveImagePreference(state, geminiKey, gemini());
  assert.equal(resolved.values.aspectRatio, '2:3');
  assert.equal(imageOptionRatio(gemini(), resolved.values), 2 / 3);

  state = updateImagePreference(state, geminiKey, 'aspectRatio', '16:9', gemini());
  resolved = resolveImagePreference(state, openAIKey, openAI());
  assert.equal(state.base.size, undefined);
  assert.equal(resolved.values.size, '2048x1152');
  assert.equal(imageOptionRatio(openAI(), resolved.values), 16 / 9);

  state = updateImagePreference(state, openAIKey, 'quality', 'high', openAI());
  state = updateImagePreference(state, openAIKey, 'output_format', 'jpeg', openAI());
  const withOverride = resolveImagePreference({
    ...state,
    overrides: {...state.overrides, [openAIKey]: {...state.overrides[openAIKey], quality: 'low'}},
  }, openAIKey, openAI());
  assert.equal(withOverride.values.quality, 'low');
  assert.equal(withOverride.values.output_format, 'jpeg');
});

test('providers without automatic aspect choices default to portrait from their adapter fields', () => {
  const providers = [
    ['seedream', 'doubao-seedream-5-5-261028'],
    ['dashscope', 'qwen-image-2.0-pro'],
    ['minimax', 'image-01'],
  ];

  for (const [provider, model] of providers) {
    const caps = imageCapabilities(provider, provider, model);
    const aspectField = imageOptionFields(caps).find(field => field.key === 'aspectRatio');
    assert.ok(aspectField, `${provider} exposes aspect ratio`);
    assert.equal(aspectField.values.some(([value]) => value === '' || value === 'auto'), false);
    assert.equal(resolveImagePreference({}, `${provider}:${provider}:${model}`, caps).values.aspectRatio, '2:3');
  }

  const minimax = imageCapabilities('minimax', 'minimax', 'image-01');
  const limitedRatios = {...minimax, ratios: ['9:16', '1:1', '3:4']};
  const field = imageOptionFields(limitedRatios).find(option => option.key === 'aspectRatio');
  assert.equal(field.defaultValue, '3:4');
  assert.equal(resolveImagePreference({}, 'minimax:limited-ratios', limitedRatios).values.aspectRatio, '3:4');
});

test('automatic aspect options and NovelAI’s pixel default remain available without saved choices', () => {
  const models = [
    ['openai', 'gpt-image-1', 'size', undefined],
    ['gemini', 'gemini-2.5-flash-image', 'aspectRatio', undefined],
    ['xai', 'grok-imagine-image', 'aspectRatio', undefined],
    ['novelai', 'nai-diffusion-4-5-full', 'size', '832x1216'],
  ];

  for (const [provider, model, field, expected] of models) {
    const caps = imageCapabilities(provider, provider, model);
    const {values} = resolveImagePreference({}, `${provider}:${provider}:${model}`, caps);
    assert.equal(values[field], expected, provider);
  }
});

test('stored aspect choices win, while stored automatic values fall back for fixed providers', () => {
  const provider = 'seedream';
  const model = 'doubao-seedream-5-5-261028';
  const modelKey = `${provider}:${provider}:${model}`;
  const caps = imageCapabilities(provider, provider, model);
  const automaticStorage = memoryStorage([[IMAGE_PREFERENCES_KEY, JSON.stringify({
    version: 1,
    base: {aspectRatio: ''},
  })]]);
  const automatic = readImagePreferences({settings: {}}, automaticStorage);
  assert.equal(resolveImagePreference(automatic, modelKey, caps).values.aspectRatio, '2:3');

  const savedStorage = memoryStorage([[IMAGE_PREFERENCES_KEY, JSON.stringify({
    version: 1,
    base: {aspectRatio: '3:2'},
  })]]);
  const saved = readImagePreferences({settings: {}}, savedStorage);
  assert.equal(resolveImagePreference(saved, modelKey, caps).values.aspectRatio, '3:2');

  const modelOverride = createImagePreferences({
    base: {aspectRatio: '3:2'},
    overrides: {[modelKey]: {aspectRatio: '3:4'}},
  });
  assert.equal(resolveImagePreference(modelOverride, modelKey, caps).values.aspectRatio, '3:4');
});

test('presentation aspect matching can override the no-choice portrait default', () => {
  const modelKey = 'minimax:minimax:image-01';
  const caps = imageCapabilities('minimax', 'minimax', 'image-01');
  let preferences = createImagePreferences();
  assert.equal(resolveImagePreference(preferences, modelKey, caps).values.aspectRatio, '2:3');

  for (const [aspect, expected] of [['square', '1:1'], ['landscape', '3:2'], ['portrait', '2:3']]) {
    const current = resolveImagePreference(preferences, modelKey, caps).values;
    const match = imageAspectMatch(caps, current, aspect);
    assert.deepEqual(match?.option, {key: 'aspectRatio', value: expected});
    preferences = updateImagePreference(preferences, modelKey, match.option.key, match.option.value, caps);
    assert.equal(resolveImagePreference(preferences, modelKey, caps).values.aspectRatio, expected);
  }
});

test('editing a shared value moves it into the base and clears that model legacy override', () => {
  const modelKey = 'gemini:gemini:gemini-nano-banana-2.1';
  const state = migrateImagePreferences(null, {
    [modelKey]: {n: '2', aspectRatio: '1:1', thinkingLevel: 'HIGH'},
  });
  const updated = updateImagePreference(state, modelKey, 'n', '3', gemini());

  assert.equal(updated.base.n, '3');
  assert.equal(updated.overrides[modelKey].n, undefined);
  assert.equal(updated.overrides[modelKey].aspectRatio, '1:1');
  assert.equal(updated.overrides[modelKey].thinkingLevel, 'HIGH');
  assert.equal(resolveImagePreference(updated, modelKey, gemini()).values.n, '3');
});

test('custom dimensions reserve their requested aspect ratio for the pending plate', () => {
  assert.equal(imageOptionRatio(openAI(), {size: 'custom', width: '1024', height: '1536'}), 2 / 3);
  assert.equal(imageOptionRatio(openAI(), {size: '1536x1024'}), 3 / 2);
  assert.equal(imageOptionRatio(gemini(), {aspectRatio: '9:16'}), 9 / 16);
  assert.equal(imageOptionRatio(gemini(), {}), 1);
});

test('model-default results have no fixed ratio, while explicitly square results do', () => {
  assert.equal(imageOptionRatio(openAI(), {size: ''}, null), null);
  assert.equal(imageOptionRatio(gemini(), {aspectRatio: ''}, null), null);
  assert.equal(imageOptionRatio(undefined, {}, null), null);
  assert.equal(imageOptionRatio(openAI(), {size: '1024x1024'}, null), 1);
  assert.equal(imageOptionRatio(gemini(), {aspectRatio: '1:1'}, null), 1);
});

test('custom OpenAI dimensions share their ratio with other providers', () => {
  const openAIKey = 'openai:openai:gpt-image-2.6-sunburst';
  let state = updateImagePreference({}, openAIKey, 'size', 'custom', openAI());
  state = updateImagePreference(state, openAIKey, 'width', 960, openAI());
  state = updateImagePreference(state, openAIKey, 'height', 1536, openAI());

  assert.equal(state.base.aspectRatio, '5:8');
  const resolved = resolveImagePreference(state, 'gemini:gemini:gemini-nano-banana-2.1', gemini());
  assert.equal(resolved.values.aspectRatio, '2:3');
  assert.deepEqual(resolved.adjusted.map(({key}) => key), ['aspectRatio']);

  const oldOpenAI = resolveImagePreference(state, openAIKey, openAI('gpt-image-1.5'));
  assert.equal(oldOpenAI.values.size, '1024x1536');
  assert.deepEqual(oldOpenAI.adjusted.map(({key}) => key), ['size']);
});

test('output formats share equivalent aliases while unsupported base values report once', () => {
  const openAIKey = 'openai:openai:gpt-image-2.6-sunburst';
  const geminiKey = 'gemini:gemini:gemini-nano-banana-2.1';
  const state = {
    base: {output_format: 'jpeg', background: 'transparent', quality: 'high', imageSize: '2K'},
  };
  const inGemini = resolveImagePreference(state, geminiKey, gemini());
  assert.equal(inGemini.values.mimeType, 'image/jpeg');
  assert.equal(inGemini.values.imageSize, '2K');
  assert.deepEqual(inGemini.adjusted.map(({key}) => key), ['background', 'quality']);
  assert(inGemini.adjusted.every(({to, unsupported}) => to === null && unsupported));

  const inOpenAI = resolveImagePreference({base: {mimeType: 'image/jpeg'}}, openAIKey, openAI());
  assert.equal(inOpenAI.values.output_format, 'jpeg');
  assert.deepEqual(inOpenAI.adjusted, []);

  const unsupported = resolveImagePreference({base: {output_format: 'webp'}}, geminiKey, gemini());
  assert.deepEqual(unsupported.adjusted.map(({key}) => key), ['mimeType']);
  assert.equal(unsupported.adjusted[0].to, null);
});

test('blank optional numeric fields and multiline base text stay unchanged', () => {
  const modelKey = 'openai:openai:gpt-image-2.6-sunburst';
  const text = 'Keep exact spacing.\nSecond line.';
  let state = {base: {output_format: 'jpeg', output_compression: ''}};
  state = updateImagePreference(state, modelKey, 'negative_prompt', text, openAI());
  const resolved = resolveImagePreference(state, modelKey, openAI());

  assert.equal(resolved.values.output_compression, '');
  assert.equal(state.base.negative_prompt, text);
});

test('presets save, apply, rename, and delete base plus model overrides', () => {
  const modelKey = 'openai:openai:gpt-image-2.6-sunburst';
  let state = setReferenceCharacterPrompt({}, false);
  state = updateImagePreference(state, modelKey, 'quality', 'high', openAI());
  state = updateImagePreference(state, modelKey, 'output_format', 'webp', openAI());
  state = saveImagePreset(state, '  Print  ');
  assert.equal(state.presets[0].name, 'Print');
  assert.deepEqual(state.presets[0].base, {quality: 'high', output_format: 'webp'});
  assert.deepEqual(state.presets[0].overrides, {});

  let changed = updateImagePreference(state, modelKey, 'quality', 'low', openAI());
  changed = applyImagePreset(changed, 'Print');
  assert.equal(changed.base.quality, 'high');
  assert.equal(changed.base.output_format, 'webp');
  assert.equal(changed.referenceCharacterPrompt, false);

  changed = renameImagePreset(changed, 'Print', 'Print 2');
  assert.equal(changed.presets[0].name, 'Print 2');
  changed = deleteImagePreset(changed, 'Print 2');
  assert.deepEqual(changed.presets, []);
});

test('preset names reject blank, duplicate, and missing targets with translatable error codes', () => {
  const saved = saveImagePreset({}, 'Studio');
  for (const [operation, code] of [
    [() => saveImagePreset(saved, '  '), 'preset-name-required'],
    [() => saveImagePreset(saved, 'Studio'), 'preset-name-exists'],
    [() => renameImagePreset(saved, 'missing', 'New'), 'preset-not-found'],
    [() => renameImagePreset(saved, 'Studio', '  '), 'preset-name-required'],
    [() => renameImagePreset(saveImagePreset(saved, 'Other'), 'Studio', 'Other'), 'preset-name-exists'],
    [() => deleteImagePreset(saved, 'missing'), 'preset-not-found'],
    [() => applyImagePreset(saved, 'missing'), 'preset-not-found'],
  ]) {
    assert.throws(operation, error => error.code === code);
  }
});
