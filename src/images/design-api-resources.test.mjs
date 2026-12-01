import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  DESIGN_API_RESOURCES_KEY, designAPIProviderNames, designResourceFormat, designResourceModelListURL,
  designResourceRequestURL, fetchDesignResourceModels, readAPIResources, readDesignAPIResources,
  removeDesignAPIResource, saveDesignAPIResource, verifyDesignAPIResource,
} from './api-resources.mjs';

const origin = 'https://moonlight.example';

function browserStorage() {
  const values = new Map();
  return {
    getItem: name => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, String(value)),
    removeItem: name => values.delete(name),
  };
}

const geminiModel = (name, supportedGenerationMethods = ['generateContent'], outputModalities = ['TEXT']) => ({
  name: 'models/' + name,
  supportedGenerationMethods,
  outputModalities,
});

function catalogResponse(provider) {
  if (provider === 'openai' || provider === 'custom-openai') {
    return Response.json({data: [{id: 'gpt-4.1', created: 1}]});
  }
  return Response.json({models: [geminiModel('gemini-2.5-flash', ['generateContent'])]});
}

function checkedCatalog(provider, key) {
  const format = designResourceFormat(provider);
  return async (url, request) => {
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    assert.equal(request.referrerPolicy, 'no-referrer');
    if (provider.startsWith('custom-') && !request.headers) {
      return Response.json({error: 'authentication required'}, {status: 401});
    }
    if (format === 'openai') assert.equal(request.headers.Authorization, 'Bearer ' + key);
    else assert.equal(request.headers['x-goog-api-key'], key);
    if (provider === 'openai') assert.equal(url, 'https://api.openai.com/v1/models');
    if (provider === 'gemini') assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models');
    if (provider === 'custom-openai') assert.equal(url, 'https://text.example/v1/models');
    if (provider === 'custom-gemini') assert.equal(url, 'https://gemini.example/v1beta/models');
    return catalogResponse(provider);
  };
}

const providerValues = {
  openai: {key: 'fixture-openai-key', model: 'gpt-4.1'},
  gemini: {key: 'fixture-gemini-key', model: 'gemini-2.5-flash'},
  'custom-openai': {
    key: 'fixture-custom-openai-key',
    url: 'https://text.example/v1/chat/completions',
    modelsURL: 'https://text.example/v1/models',
    model: 'gpt-4.1',
  },
  'custom-gemini': {
    key: 'fixture-custom-gemini-key',
    url: 'https://gemini.example/v1beta/models/{model}:generateContent',
    modelsURL: 'https://gemini.example/v1beta/models',
    model: 'gemini-2.5-flash',
  },
};

test('design resources use separate storage and round-trip each supported provider', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  assert.equal(DESIGN_API_RESOURCES_KEY, 'moonlight-design-resources-v1');
  assert.deepEqual(Object.keys(designAPIProviderNames), ['openai', 'gemini', 'custom-openai', 'custom-gemini']);
  storage.setItem('moonlight-image-resources-v2', JSON.stringify([{
    id: 'image-one', provider: 'openai', name: 'Image', config: {key: 'image-key', model: 'gpt-image-1'},
  }]));
  assert.equal(readDesignAPIResources(storage).length, 0);
  assert.equal(readAPIResources(storage)[0].config.key, 'image-key');

  for (const provider of Object.keys(designAPIProviderNames)) {
    const values = providerValues[provider];
    const verification = await verifyDesignAPIResource(provider, values, {
      ...options, send: checkedCatalog(provider, values.key),
    });
    assert.deepEqual(verification.models, [values.model]);
    const saved = await saveDesignAPIResource({provider, values, verification}, options);
    assert.equal(saved.provider, provider);
    assert.equal(saved.config.key, values.key);
    assert.equal(saved.config.model, values.model);
  }

  const resources = readDesignAPIResources(storage);
  assert.equal(resources.length, 4);
  assert.equal(storage.getItem('moonlight-image-resources-v2').includes('fixture-'), false);
  assert(resources.every(row => storage.getItem(DESIGN_API_RESOURCES_KEY).includes(row.config.key)));
  assert.equal(resources.find(row => row.provider === 'custom-openai').config.url,
    'https://text.example/v1/chat/completions');
  assert.equal(resources.find(row => row.provider === 'custom-gemini').config.format, 'gemini');
});

test('design resource validation rejects missing keys, malformed custom endpoints and cross-origin catalogs', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const noRequest = () => assert.fail('invalid input must fail before network access');
  for (const provider of Object.keys(designAPIProviderNames)) {
    await assert.rejects(verifyDesignAPIResource(provider, {...providerValues[provider], key: ''}, {
      ...options, send: noRequest,
    }), /API Key/);
  }
  await assert.rejects(verifyDesignAPIResource('custom-openai', {
    ...providerValues['custom-openai'], url: 'https://text.example/v1/images/generations',
  }, {...options, send: noRequest}));
  await assert.rejects(verifyDesignAPIResource('custom-gemini', {
    ...providerValues['custom-gemini'], url: 'https://gemini.example/v1beta/models/gemini-2.5-flash:generateContent',
  }, {...options, send: noRequest}));
  await assert.rejects(verifyDesignAPIResource('custom-openai', {
    ...providerValues['custom-openai'], modelsURL: 'https://other.example/v1/models',
  }, {...options, send: noRequest}));
  await assert.rejects(verifyDesignAPIResource('custom-gemini', {
    ...providerValues['custom-gemini'], modelsURL: 'https://other.example/v1beta/models',
  }, {...options, send: noRequest}));
});

test('custom providers without model-list URLs accept a typed model without a network request', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const values = {
    key: 'fixture-manual-key',
    url: 'https://manual.example/v1/chat/completions',
    modelsURL: '',
    model: 'private-model-1',
  };
  const verification = await verifyDesignAPIResource('custom-openai', values, {
    ...options, send: () => assert.fail('manual verification must not fetch a model list'),
  });
  assert.deepEqual(verification.models, ['private-model-1']);
  const saved = await saveDesignAPIResource({provider: 'custom-openai', values, verification}, options);
  assert.equal(saved.config.model, 'private-model-1');
  assert.equal(saved.config.modelsURL, '');
  await assert.rejects(verifyDesignAPIResource('custom-openai', {...values, model: ''}, {
    ...options, send: () => assert.fail('invalid manual model must fail before network access'),
  }));

  const geminiValues = {
    key: 'fixture-manual-gemini-key',
    url: 'https://manual-gemini.example/v1beta/models/{model}:generateContent',
    modelsURL: '',
    model: 'gemini-private-1',
  };
  const geminiVerification = await verifyDesignAPIResource('custom-gemini', geminiValues, {
    ...options, send: () => assert.fail('manual verification must not fetch a model list'),
  });
  assert.deepEqual(geminiVerification.models, ['gemini-private-1']);
  const geminiSaved = await saveDesignAPIResource({provider: 'custom-gemini', values: geminiValues,
    verification: geminiVerification}, options);
  assert.equal(geminiSaved.config.model, 'gemini-private-1');
});

test('custom model lists use configured endpoint and filter unusable OpenAI and Gemini models', async () => {
  const openai = {
    provider: 'custom-openai',
    config: {...providerValues['custom-openai'], models: undefined},
  };
  const openaiRows = [
    {id: 'gpt-4.1', created: 1},
    {id: 'gpt-4.1-2025-02-01', created: 4},
    {id: 'gpt-4.1-2025-01-01', created: 3},
    {id: 'gpt-4.5-2025-01-01', created: 2},
    {id: 'gpt-4o-mini', created: 5},
    {id: 'gpt-image-1', created: 10},
    {id: 'gpt-audio', created: 9},
    {id: 'text-embedding-3-large', created: 8},
    {id: 'omni-moderation-latest', created: 7},
    {id: 'gpt-realtime', created: 6},
    {id: 'gpt-4.1-search', created: 11},
    {id: 'invalid?model', created: 12},
  ];
  const openAIModels = await fetchDesignResourceModels(openai, {origin, send: async (url, request) => {
    assert.equal(url, 'https://text.example/v1/models');
    assert.equal(request.headers.Authorization, 'Bearer fixture-custom-openai-key');
    return Response.json({data: openaiRows});
  }});
  assert.deepEqual(openAIModels, ['gpt-4o-mini', 'gpt-4.5-2025-01-01', 'gpt-4.1']);

  const gemini = {provider: 'custom-gemini', config: providerValues['custom-gemini']};
  const geminiModels = await fetchDesignResourceModels(gemini, {origin, send: async (url, request) => {
    assert.equal(url, 'https://gemini.example/v1beta/models');
    assert.equal(request.headers['x-goog-api-key'], 'fixture-custom-gemini-key');
    return Response.json({models: [
      geminiModel('gemini-2.5-flash'),
      geminiModel('gemini-2.5-flash-image', ['generateContent'], ['IMAGE']),
      geminiModel('gemini-2.5-no-content', ['embedContent']),
      geminiModel('imagen-4', ['generateContent']),
    ]});
  }});
  assert.deepEqual(geminiModels, ['gemini-2.5-flash']);
  assert.equal(designResourceModelListURL(openai, origin), 'https://text.example/v1/models');
  assert.equal(designResourceRequestURL(openai, 'gpt-4.1', origin), 'https://text.example/v1/chat/completions');
  assert.equal(designResourceRequestURL(gemini, 'gemini-2.5-flash', origin),
    'https://gemini.example/v1beta/models/gemini-2.5-flash:generateContent');
});

test('model verification proof binds provider, resource identity and origin', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const values = providerValues.openai;
  const proof = await verifyDesignAPIResource('openai', values, {
    ...options, send: checkedCatalog('openai', values.key),
  });
  await assert.rejects(saveDesignAPIResource({provider: 'openai', values}, options));
  await assert.rejects(saveDesignAPIResource({provider: 'gemini', values, verification: proof}, options));
  await assert.rejects(saveDesignAPIResource({provider: 'openai', values, verification: proof}, {
    ...options, origin: 'https://other.example',
  }));
  const row = await saveDesignAPIResource({provider: 'openai', values, verification: proof}, options);
  const updateProof = await verifyDesignAPIResource('openai', {}, {
    ...options, id: row.id, send: checkedCatalog('openai', values.key),
  });
  await assert.rejects(saveDesignAPIResource({provider: 'openai', id: row.id,
    values: {...values, key: 'different-key'}, verification: updateProof}, options));
  assert.equal(await removeDesignAPIResource(row.id, options), true);
  assert.equal(await removeDesignAPIResource(row.id, options), false);
});
