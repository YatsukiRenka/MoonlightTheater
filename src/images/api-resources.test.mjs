import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  canonicalAPIResourceName, localizedAPIProviderName, localizedAPIResourceName,
  normalizeAPIResourceConcurrency, readAPIResources, removeAPIResource, saveAPIResource, verifyAPIResource,
} from './api-resources.mjs';
import {t} from '../ui/i18n.mjs';

const origin = 'https://moonlight.example';
const legacy = 'moonlight-image-resources-v1';
const current = 'moonlight-image-resources-v2';
const model = 'gpt-image-2.6-flare';
const alternative = 'gpt-image-2.6-sunburst';

function browserStorage() {
  const values = new Map();
  return {getItem: name => values.get(name) ?? null, setItem: (name, value) => values.set(name, String(value)), removeItem: name => values.delete(name)};
}

function openaiCatalog(expected) {
  return async (url, request) => {
    assert.equal(url, 'https://api.openai.com/v1/models');
    assert.equal(request.headers.Authorization, 'Bearer ' + expected);
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    return Response.json({data: [{id: model}, {id: alternative}]});
  };
}

function proofFor(key, options) {
  return verifyAPIResource('openai', {key}, {...options, send: openaiCatalog(key)});
}

const saveOpenai = (name, key, verification, options) => saveAPIResource({
  provider: 'openai', name, values: {key, model}, verification,
}, options);

test('new image providers keep requested default resource names and translated display labels', () => {
  const translate = (source, params) => t(source, params, 'en');
  const storage = browserStorage();
  const defaults = [
    ['xai', 'xAI'], ['minimax', 'MiniMax'], ['seedream', '火山方舟'],
    ['dashscope', '阿里云百炼'], ['novelai', 'NovelAI'],
  ];
  storage.setItem(current, JSON.stringify(defaults.map(([provider]) => ({
    id: provider, provider, name: '', config: {key: 'fixture-' + provider},
  }))));
  const rows = readAPIResources(storage);
  assert.deepEqual(rows.map(row => [row.provider, localizedAPIResourceName(row, (source, params) => t(source, params, 'zh'))]), defaults);
  assert.deepEqual(rows.map(row => row.config.key), defaults.map(([provider]) => 'fixture-' + provider));

  assert.equal(canonicalAPIResourceName('xAI', 'xai'), 'xAI');
  assert.equal(canonicalAPIResourceName('MiniMax', 'minimax'), 'MiniMax');
  assert.equal(canonicalAPIResourceName('火山方舟', 'seedream'), '火山方舟');
  assert.equal(localizedAPIProviderName('xai', translate), 'xAI (Grok)');
  assert.equal(localizedAPIProviderName('minimax', translate), 'MiniMax');
  assert.equal(localizedAPIProviderName('seedream', translate), 'Volcengine Seedream (experimental)');
  assert.deepEqual(rows.map(row => localizedAPIResourceName(row, translate)), [
    'xAI', 'MiniMax', 'Volcengine Ark', 'Alibaba Cloud Model Studio', 'NovelAI',
  ]);
  assert.equal(localizedAPIResourceName({provider: 'seedream', name: '火山方舟 Seedream（实验性） 2'}, translate), 'Volcengine Ark 2');
});

test('Seedream resource saves selected preset model without browser key verification', async () => {
  const storage = browserStorage();
  const selectedModel = 'doubao-seedream-5-5-261028';
  const row = await saveAPIResource({
    provider: 'seedream', values: {key: 'fixture-seedream-key', model: selectedModel},
  }, {storage, origin});

  assert.equal(row.config.model, selectedModel);
  assert.ok(row.config.models.includes(selectedModel));
  assert.equal(readAPIResources(storage)[0].config.model, selectedModel);
});

test('MiniMax resources normalize old region to intl and require a new key when switching sites', async () => {
  const storage = browserStorage();
  storage.setItem(current, JSON.stringify([
    {id: 'minimax-intl', provider: 'minimax', name: 'MiniMax', config: {key: 'fixture-intl-key', model: 'image-01'}},
    {id: 'minimax-cn', provider: 'minimax', name: 'MiniMax CN', config: {key: 'fixture-cn-key', model: 'image-01', region: 'cn'}},
  ]));
  const rows = readAPIResources(storage);
  assert.deepEqual(rows.map(row => row.config.region), ['intl', 'cn']);

  let sent = false;
  await assert.rejects(verifyAPIResource('minimax', {region: 'cn'}, {
    id: 'minimax-intl', storage, origin,
    send: () => { sent = true; throw new Error('unexpected request'); },
  }), /MiniMax/);
  assert.equal(sent, false);
});

test('DashScope resources default to Beijing, retain the regional key, and require a new key when switching regions', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const model = 'qwen-image-2.0';
  const verify = (values, extra = {}) => verifyAPIResource('dashscope', values, {
    ...options,
    ...extra,
    send: async (url, request) => {
      const host = values.region === 'intl' ? 'dashscope-intl.aliyuncs.com' : 'dashscope.aliyuncs.com';
      assert.equal(url, `https://${host}/compatible-mode/v1/models`);
      assert.equal(request.headers.Authorization, 'Bearer fixture-dashscope-key');
      return Response.json({data: [{id: model}, {id: 'qwen-text-1.0'}]});
    },
  });

  const proof = await verify({key: 'fixture-dashscope-key', model});
  const saved = await saveAPIResource({provider: 'dashscope', values: {key: 'fixture-dashscope-key', model}, verification: proof}, options);
  assert.equal(saved.config.region, 'cn');
  assert.equal(saved.config.key, 'fixture-dashscope-key');
  assert.equal(readAPIResources(storage)[0].config.region, 'cn');

  let requested = false;
  await assert.rejects(verify({region: 'intl'}, {id: saved.id, send: () => {
    requested = true;
    return Response.json({data: [{id: model}]});
  }}), /阿里云百炼/);
  assert.equal(requested, false);

  const regionalProof = await verify({key: 'fixture-dashscope-key', region: 'intl', model}, {id: saved.id});
  const regional = await saveAPIResource({id: saved.id, provider: 'dashscope',
    values: {key: 'fixture-dashscope-key', region: 'intl', model}, verification: regionalProof}, options);
  assert.equal(regional.config.region, 'intl');
});

test('NovelAI verification and saving preserve its model and default resource concurrency', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const model = 'nai-diffusion-4-5-full';
  const key = 'fixture-novelai-persistent-token';
  const proof = await verifyAPIResource('novelai', {key}, {
    ...options,
    send: async (url, request) => {
      assert.equal(url, 'https://image.novelai.net/user/subscription');
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.Authorization, 'Bearer ' + key);
      return Response.json({tier: 'opus'});
    },
  });
  assert.ok(proof.models.includes(model));
  const saved = await saveAPIResource({provider: 'novelai', values: {key, model}, verification: proof}, options);
  assert.equal(saved.config.model, model);
  assert.deepEqual(saved.config.models, proof.models);
  assert.equal(saved.concurrency, 1);
  assert.equal(readAPIResources(storage)[0].concurrency, 1);
  assert.equal(readAPIResources(storage)[0].config.key, key);
});

test('localized default resource names translate numbered and legacy defaults without changing custom names', () => {
  const translate = (source, params = {}) => {
    const labels = {
      OpenAI: 'OpenAI',
      Gemini: 'Gemini',
      'Gemini（Google OAuth）': 'Gemini（Google OAuth）',
      '自定义接口': 'カスタムエンドポイント',
      '{provider} {n}': '{provider} {n}',
    };
    return (labels[source] ?? source).replace(/\{(\w+)\}/g, (match, key) => key in params ? String(params[key]) : match);
  };

  assert.equal(localizedAPIProviderName('custom', translate), 'カスタムエンドポイント');
  assert.equal(localizedAPIResourceName({provider: 'openai', name: 'OpenAI 3'}, translate), 'OpenAI 3');
  assert.equal(localizedAPIResourceName({provider: 'gemini-oauth', name: 'Gemini → Google OAuth 2'}, translate), 'Gemini（Google OAuth） 2');
  assert.equal(localizedAPIResourceName({provider: 'gemini-oauth', name: 'Gemini · Google OAuth'}, translate), 'Gemini（Google OAuth）');
  assert.equal(localizedAPIResourceName({provider: 'custom', name: '自定义接口 2'}, translate), 'カスタムエンドポイント 2');
  assert.equal(localizedAPIResourceName({provider: 'openai', name: 'My Studio'}, translate), 'My Studio');
  assert.equal(canonicalAPIResourceName('Gemini → Google OAuth 2', 'gemini-oauth'), 'Gemini · Google OAuth 2');
  assert.equal(canonicalAPIResourceName('Gemini → Google OAuth 10', 'gemini-oauth'), 'Gemini · Google OAuth 10');
  assert.equal(localizedAPIResourceName({provider: 'gemini-oauth', name: 'Gemini · Google OAuth 10'}, translate), 'Gemini（Google OAuth） 10');
});

test('legacy resource IDs migrate without reviving entries removed from the newer library', async () => {
  const storage = browserStorage();
  storage.setItem(legacy, JSON.stringify({openai: {key: 'fixture-legacy', model, models: [model]},
    'gemini-oauth': {clientId: 'fixture.apps.googleusercontent.com', project: 'fixture-project', token: 'ignore-old-token'}}));
  assert.deepEqual(readAPIResources(storage).map(({id, provider, name}) => ({id, provider, name})), [
    {id: 'openai', provider: 'openai', name: 'OpenAI'},
    {id: 'gemini-oauth', provider: 'gemini-oauth', name: 'Gemini · Google OAuth'},
  ]);
  assert.equal(storage.getItem(current), null);
  assert.equal(await removeAPIResource('gemini-oauth', {storage}), true);
  assert.equal(storage.getItem(legacy), null);
  assert(!storage.getItem(current).includes('ignore-old-token'));
  assert.equal(readAPIResources(storage)[0].config.key, 'fixture-legacy');
  assert.equal(await removeAPIResource('openai', {storage}), true);
  assert.equal(storage.getItem(current), '[]');
  assert.deepEqual(readAPIResources(storage), []);
  assert.equal(await removeAPIResource('openai', {storage}), false);
});

test('resource concurrency defaults for old records, clamps to 1 through 4, and survives edits', async () => {
  const storage = browserStorage();
  storage.setItem(current, JSON.stringify([{id: 'legacy-openai', provider: 'openai', name: '旧接口', config: {
    key: 'fixture-key', model, models: [model],
  }}]));
  assert.equal(readAPIResources(storage)[0].concurrency, 1);
  assert.deepEqual([0, 1, 2.6, 4, 9, 'invalid'].map(value => normalizeAPIResourceConcurrency(value)), [1, 1, 3, 4, 4, 1]);

  const options = {storage, origin};
  const verified = await verifyAPIResource('openai', {}, {...options, id: 'legacy-openai', send: openaiCatalog('fixture-key')});
  const updated = await saveAPIResource({id: 'legacy-openai', provider: 'openai', values: {model}, verification: verified,
    concurrency: 3}, options);
  assert.equal(updated.concurrency, 3);
  const edited = await saveAPIResource({id: updated.id, provider: 'openai', values: {model: alternative}}, options);
  assert.equal(edited.concurrency, 3);
  assert.equal(readAPIResources(storage)[0].concurrency, 3);
});

test('failing to write the new library leaves the old credentials untouched', async () => {
  const stored = browserStorage();
  const legacyData = JSON.stringify({openai: {key: 'fixture-legacy', model, models: [model]}});
  stored.setItem(legacy, legacyData);
  let rejectWrite = true;
  const storage = {...stored, setItem(name, value) {
    if (rejectWrite && name === current) throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    stored.setItem(name, value);
  }};
  const options = {storage, origin};
  const proof = await proofFor('key-new', options);
  await assert.rejects(saveOpenai('新接口', 'key-new', proof, options), /无法保存/);
  assert.equal(storage.getItem(legacy), legacyData);
  assert.equal(storage.getItem(current), null);
  rejectWrite = false;
  await saveOpenai('新接口', 'key-new', proof, options);
  assert.equal(storage.getItem(legacy), null);
  assert.deepEqual(readAPIResources(storage).map(({config}) => config.key), ['fixture-legacy', 'key-new']);
});

test('two resources of one provider retain their own identities, credentials and model lists', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const first = await saveOpenai('个人', 'key-personal', await proofFor('key-personal', options), options);
  const second = await saveOpenai('团队', 'key-team', await proofFor('key-team', options), options);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(readAPIResources(storage).map(row => [row.id, row.name, row.config.key]), [
    [first.id, '个人', 'key-personal'], [second.id, '团队', 'key-team'],
  ]);
  const verifyPersonal = await verifyAPIResource('openai', {}, {...options, id: first.id, send: openaiCatalog('key-personal')});
  assert.deepEqual(verifyPersonal.models, [model, alternative]);
  assert(!JSON.stringify(verifyPersonal).includes('key-personal'));
  const updated = await saveAPIResource({id: second.id, provider: 'openai', name: '团队-新名字', values: {model: alternative}}, options);
  assert.equal(updated.config.key, 'key-team');
  assert.equal(updated.config.model, alternative);
  assert.equal(readAPIResources(storage).find(row => row.id === first.id).config.model, model);
  await assert.rejects(verifyAPIResource('openai', {}, {...options, send: () => assert.fail('new resources cannot reuse a key')}), /API Key/);
  await assert.rejects(verifyAPIResource('gemini', {}, {...options, id: first.id,
    send: () => assert.fail('provider may not change')}), /类型已变更/);
});

test('blank names get unique provider defaults and preserve the selected row name when editing', async () => {
  const storage = browserStorage();
  storage.setItem(legacy, JSON.stringify({openai: {key: 'legacy-key', model, models: [model]}}));
  const options = {storage, origin};
  const second = await saveOpenai(undefined, 'second-key', await proofFor('second-key', options), options);
  const third = await saveOpenai('  ', 'third-key', await proofFor('third-key', options), options);
  assert.deepEqual(readAPIResources(storage).map(row => row.name), ['OpenAI', 'OpenAI 2', 'OpenAI 3']);
  const edit = await saveAPIResource({id: second.id, provider: 'openai', name: '', values: {model: alternative}}, options);
  assert.equal(edit.name, 'OpenAI 2');
  assert.equal(third.name, 'OpenAI 3');
});

test('cannot save unverified credentials, unavailable models, or a proof for another target/origin/storage', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const key = 'test-key';
  await assert.rejects(saveOpenai('未验证', key, undefined, options), /先验证/);
  await assert.rejects(verifyAPIResource('openai', {key}, {...options,
    send: async () => new Response(null, {status: 401}),
  }), /身份验证/);
  assert.equal(storage.getItem(current), null);
  const newProof = await proofFor(key, options);
  assert.equal(storage.getItem(current), null);
  await assert.rejects(saveOpenai('另一个来源', key, newProof, {...options, origin: 'https://other.example'}), /先验证/);
  await assert.rejects(saveOpenai('另一个储存空间', key, newProof, {...options, storage: browserStorage()}), /先验证/);
  await assert.rejects(saveAPIResource({provider: 'openai', values: {model: 'not-listed', key}, verification: newProof}, options), /列表/);
  const first = await saveOpenai('第一条', key, newProof, options);
  await assert.rejects(saveOpenai('同一份新建验证', key, newProof, options), /先验证/);
  const second = await saveOpenai('第二条', key, await proofFor(key, options), options);
  const firstProof = await verifyAPIResource('openai', {}, {...options, id: first.id, send: openaiCatalog(key)});
  await assert.rejects(saveAPIResource({id: second.id, provider: 'openai', values: {model}, verification: firstProof}, options), /先验证/);
  assert.equal((await saveAPIResource({id: first.id, provider: 'openai', values: {model}, verification: firstProof}, options)).id, first.id);
});

test('saved custom secrets are not reused after a domain or protocol change', async () => {
  const storage = browserStorage();
  const options = {storage, origin};
  const values = {url: 'https://gateway.example/v1/images/generations', format: 'openai', key: 'gateway-test-key', model: 'image-any'};
  const proof = await verifyAPIResource('custom', values, {...options, send: async (url, request) => {
    assert.equal(url, 'https://gateway.example/v1/models');
    if (!request.headers) return new Response(null, {status: 401});
    assert.equal(request.headers.Authorization, 'Bearer gateway-test-key');
    return Response.json({data: [{id: values.model, pricing: {currency: 'USD', per_image: 0.25}}]});
  }});
  const row = await saveAPIResource({provider: 'custom', values, verification: proof}, options);
  assert.deepEqual(readAPIResources(storage)[0].config.prices[values.model], {currency: 'USD', perImage: 0.25, source: 'catalog'});
  const swapped = {format: 'openai', url: 'https://new-gateway.example/v1/images/generations', model: values.model};
  for (const next of [swapped, {format: 'gemini', url: 'https://gateway.example/v1/models/{model}:generateContent'}]) {
    await assert.rejects(verifyAPIResource('custom', next, {...options, id: row.id,
      send: () => assert.fail('old stored API key must not be forwarded')}), /域名或协议/);
  }

  const open = await verifyAPIResource('custom', {...swapped, clearKey: true}, {...options, id: row.id,
    send: async (url, request) => {
      assert.equal(url, 'https://new-gateway.example/v1/models');
      assert.deepEqual(request.headers, {});
      return Response.json({data: [{id: values.model}]});
    }});
  const changed = await saveAPIResource({id: row.id, provider: 'custom', values: {...swapped, clearKey: true}, verification: open}, options);
  assert.equal(changed.config.key, '');
  assert.equal(changed.config.url, swapped.url);
});

test('OAuth proof authorization remains available only in memory', async () => {
  const options = {origin, storage: browserStorage()};
  const values = {clientId: 'fixture.apps.googleusercontent.com', project: 'fixture-project', model: 'gemini-nano-banana-2.1'};
  const authorization = {clientId: values.clientId, project: values.project, token: 'opaque-oauth-fixture', expires: Date.now() + 60_000};
  const proof = await verifyAPIResource('gemini-oauth', values, {...options, authorize: async () => authorization,
    send: async (url, request) => {
      assert.equal(request.headers.Authorization, 'Bearer opaque-oauth-fixture');
      return Response.json({publisherModels: [{name: 'publishers/google/models/' + values.model}]});
    }});
  const row = await saveAPIResource({provider: 'gemini-oauth', name: 'Project A', values, verification: proof}, options);
  assert.equal(proof.authorization.token, authorization.token);
  assert(!JSON.stringify(proof).includes(authorization.token));
  assert(!JSON.stringify(row).includes(authorization.token));
  assert(!options.storage.getItem(current).includes(authorization.token));
});

test('concurrent saves coordinate the read/modify/write with Web Locks', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks');
  let queued = Promise.resolve();
  let acquisitions = 0;
  Object.defineProperty(globalThis.navigator, 'locks', {configurable: true, value: {request(name, run) {
    assert.equal(name, current);
    acquisitions++;
    const pending = queued.then(run);
    queued = pending.catch(() => {});
    return pending;
  }}});
  t.after(() => {
    if (original) Object.defineProperty(globalThis.navigator, 'locks', original);
    else delete globalThis.navigator.locks;
  });
  const storage = browserStorage();
  const options = {origin, storage};
  const [personal, team] = await Promise.all([proofFor('key-has-little', options), proofFor('key-has-much', options)]);
  const [first] = await Promise.all([
    saveOpenai('小项目', 'key-has-little', personal, options), saveOpenai('大项目', 'key-has-much', team, options),
  ]);
  assert.equal(readAPIResources(storage).length, 2);
  assert.equal(await removeAPIResource(first.id, options), true);
  assert.equal(readAPIResources(storage).length, 1);
  assert.equal(acquisitions, 3);
});

test('without Web Locks concurrent saves keep both resources and credentials within the tab', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks');
  Object.defineProperty(globalThis.navigator, 'locks', {configurable: true, value: undefined});
  t.after(() => {
    if (original) Object.defineProperty(globalThis.navigator, 'locks', original);
    else delete globalThis.navigator.locks;
  });
  const storage = browserStorage();
  const options = {origin, storage};
  const [personal, team] = await Promise.all([proofFor('personal-key', options), proofFor('team-key', options)]);
  await Promise.all([
    saveOpenai('Personal', 'personal-key', personal, options), saveOpenai('Team', 'team-key', team, options),
  ]);
  assert.deepEqual(readAPIResources(storage).map(row => [row.name, row.config.key]),
    [['Personal', 'personal-key'], ['Team', 'team-key']]);
});
