import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  API_RESOURCES_KEY, DESIGN_API_RESOURCES_KEY, readAPIResources, readDesignAPIResources,
  saveDesignAPIResource, verifyDesignAPIResource,
} from './api-resources.mjs';
import {
  applyImageResourceKey, designKeyReuseVisible, designResourceUsesManualModel,
  imageKeyForDesignResource, imageKeyReuseOptions,
} from './image-settings.mjs';

const imageResources = [
  {id: 'image-openai', provider: 'openai', name: 'Studio OpenAI', config: {key: 'openai-secret'}},
  {id: 'image-gemini', provider: 'gemini', name: 'Studio Gemini', config: {key: 'gemini-secret'}},
  {id: 'image-custom', provider: 'custom', name: 'Gateway', config: {key: 'custom-secret'}},
  {id: 'image-openai-empty', provider: 'openai', name: 'No key', config: {}},
];

test('design key reuse choices include matching saved image resource names and IDs only', () => {
  const choices = imageKeyReuseOptions(imageResources, 'openai');

  assert.deepEqual(choices, [{id: 'image-openai', name: 'Studio OpenAI'}]);
  assert.equal(Object.hasOwn(choices[0], 'config'), false);
  assert.deepEqual(imageKeyReuseOptions(imageResources, 'gemini'), [
    {id: 'image-gemini', name: 'Studio Gemini'},
  ]);
  assert.deepEqual(imageKeyReuseOptions(imageResources, 'custom-openai'), []);
  assert.deepEqual(imageKeyReuseOptions(imageResources, 'custom-gemini'), []);
  assert.deepEqual(imageKeyReuseOptions(imageResources, 'unknown'), []);
  assert.equal(designKeyReuseVisible('design', choices), true);
  assert.equal(designKeyReuseVisible('design', imageKeyReuseOptions(imageResources, 'custom-openai')), false);
  assert.equal(designKeyReuseVisible('image', choices), false);
});

test('key reuse fills only key from selected image resource with matching provider', () => {
  assert.equal(imageKeyForDesignResource(imageResources, 'image-openai', 'openai'), 'openai-secret');
  assert.equal(imageKeyForDesignResource(imageResources, 'image-gemini', 'openai'), '');
  assert.equal(imageKeyForDesignResource(imageResources, 'image-custom', 'openai'), '');
  assert.equal(imageKeyForDesignResource(imageResources, 'image-openai-empty', 'openai'), '');
});

test('a copied image key saves as an independent design resource value', async () => {
  const imageStorage = memoryStorage();
  const designStorage = memoryStorage();
  imageStorage.setItem(API_RESOURCES_KEY, JSON.stringify([{
    id: 'image-openai', provider: 'openai', name: 'Studio OpenAI',
    config: {key: 'copied-key', model: 'gpt-image-1', models: ['gpt-image-1']},
  }]));
  const keyInput = {value: ''};
  const source = readAPIResources(imageStorage);
  assert.equal(applyImageResourceKey(keyInput, source, 'image-openai', 'openai'), true);
  assert.equal(keyInput.value, 'copied-key');

  const origin = 'https://theater.example';
  const values = {
    key: keyInput.value,
    url: 'https://gateway.example/v1/chat/completions',
    modelsURL: '',
    model: 'private-model',
  };
  const verification = await verifyDesignAPIResource('custom-openai', values, {
    storage: designStorage,
    origin,
    send: () => assert.fail('manual model verification must not fetch a catalog'),
  });
  await saveDesignAPIResource({provider: 'custom-openai', values, verification}, {storage: designStorage, origin});

  const changedImageResources = readAPIResources(imageStorage);
  changedImageResources[0].config.key = 'rotated-image-key';
  imageStorage.setItem(API_RESOURCES_KEY, JSON.stringify(changedImageResources));
  assert.equal(readAPIResources(imageStorage)[0].config.key, 'rotated-image-key');
  assert.equal(readDesignAPIResources(designStorage)[0].config.key, 'copied-key');
  assert.equal(designStorage.getItem(DESIGN_API_RESOURCES_KEY).includes('rotated-image-key'), false);
});

test('manual model field applies only to custom design endpoints without a model-list URL', () => {
  assert.equal(designResourceUsesManualModel('custom-openai', ''), true);
  assert.equal(designResourceUsesManualModel('custom-gemini', '  '), true);
  assert.equal(designResourceUsesManualModel('custom-openai', 'https://gateway.example/v1/models'), false);
  assert.equal(designResourceUsesManualModel('openai', ''), false);
  assert.equal(designResourceUsesManualModel('gemini', ''), false);
});

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}
