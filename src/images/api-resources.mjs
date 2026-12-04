import {
  apiResourceEndpoint, clearLegacyImageResources, readImageResources, requestImageResourceJSON,
  resolveImageResourceConfig, ResourceFieldError, validAPIResourceKey,
  verifyAPIResourceCatalogKey, verifyImageResourceConfig,
} from './image-client.mjs';
import {catalogPrice} from './image-usage.mjs';
import {imageProviderAdapters} from './image-providers.mjs';
import {t} from '../ui/i18n.mjs';
import {withWriteLock} from '../history/storage-locks.mjs';
import {throwIfAborted} from './image-stream.mjs';

const registeredProviders = Object.entries(imageProviderAdapters);

export const apiProviderNames = Object.freeze({
  openai: 'OpenAI', gemini: 'Gemini', 'gemini-oauth': 'Gemini · Google OAuth', custom: '自定义接口',
  ...Object.fromEntries(registeredProviders.map(([id, adapter]) => [id, adapter.resourceName])),
});

export const designAPIProviderNames = Object.freeze({
  openai: 'OpenAI',
  gemini: 'Gemini',
  'custom-openai': '自定义（OpenAI 兼容）',
  'custom-gemini': '自定义（Gemini 格式）',
});

const providerLabelKeys = Object.freeze({
  openai: 'OpenAI',
  gemini: 'Gemini',
  'gemini-oauth': 'Gemini（Google OAuth）',
  custom: '自定义接口',
  ...Object.fromEntries(registeredProviders.map(([id, adapter]) => [id, adapter.label ?? adapter.resourceName])),
  'custom-openai': '自定义（OpenAI 兼容）',
  'custom-gemini': '自定义（Gemini 格式）',
});
const legacyProviderLabelKeys = Object.freeze({
  'gemini-oauth': ['Gemini → Google OAuth', 'Gemini (Google OAuth)', 'Gemini（Google OAuth）'],
});
const allProviderNames = Object.freeze({...apiProviderNames, ...designAPIProviderNames});

export function localizedAPIProviderName(provider, translate = t) {
  return translate(providerLabelKeys[provider] || provider);
}

export function canonicalAPIResourceName(name, provider) {
  const canonical = allProviderNames[provider];
  if (!canonical || typeof name !== 'string') return null;
  const aliases = [canonical, providerLabelKeys[provider], ...(legacyProviderLabelKeys[provider] || [])];
  for (const alias of aliases) {
    if (name === alias) return canonical;
    const prefix = alias + ' ';
    if (!name.startsWith(prefix)) continue;
    const suffix = name.slice(prefix.length);
    if (/^(?:[2-9]|[1-9]\d+)$/.test(suffix)) return canonical + ' ' + suffix;
  }
  return null;
}

export function localizedAPIResourceName(row, translate = t) {
  const canonical = canonicalAPIResourceName(row?.name, row?.provider);
  if (!canonical) return row?.name || '';
  const defaultName = allProviderNames[row.provider];
  const name = Object.hasOwn(imageProviderAdapters, row.provider)
    ? translate(defaultName) : localizedAPIProviderName(row.provider, translate);
  const suffix = canonical.slice(defaultName.length).trim();
  return suffix ? translate('{provider} {n}', {provider: name, n: suffix}) : name;
}

export const API_RESOURCES_KEY = 'moonlight-image-resources-v2';
export const DESIGN_API_RESOURCES_KEY = 'moonlight-design-resources-v1';

const imageIdentityFields = {
  openai: ['key'], gemini: ['key'], 'gemini-oauth': ['clientId', 'project'],
  custom: ['format', 'url', 'modelsURL', 'editsURL', 'key'],
};
const designIdentityFields = {
  openai: ['key'],
  gemini: ['key'],
  'custom-openai': ['format', 'url', 'modelsURL', 'key'],
  'custom-gemini': ['format', 'url', 'modelsURL', 'key'],
};
const savedProofs = new WeakMap();
const resourceId = /^[A-Za-z0-9_-]{1,120}$/;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function defaultOrigin() {
  return globalThis.location?.origin || 'http://localhost';
}

export function normalizeAPIResourceConcurrency(value, fallback = 1) {
  const numeric = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(numeric)) {
    const defaultValue = Number(fallback);
    return Math.max(1, Math.min(4, Math.round(Number.isFinite(defaultValue) ? defaultValue : 1)));
  }
  return Math.max(1, Math.min(4, Math.round(numeric)));
}

function validatedProvider(kind, provider) {
  if (typeof provider !== 'string' || !Object.hasOwn(kind.providers, provider)) {
    throw new Error(t('请选择一个有效的接口。'));
  }
}

function resourceName(name, provider, providers) {
  const value = typeof name === 'string' ? name.trim() : '';
  return value || providers[provider];
}

function unusedResourceName(provider, rows, providers) {
  const base = providers[provider];
  const used = new Set(rows.map(row => canonicalAPIResourceName(row.name, provider) || row.name));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(base + ' ' + suffix)) suffix++;
  return base + ' ' + suffix;
}

function savedConfig(kind, provider, raw) {
  const config = {};
  const adapter = kind === imageResourceKind ? imageProviderAdapters[provider] : undefined;
  const fields = adapter?.identityFields ?? kind.identityFields[provider] ?? [];
  for (const field of [...fields, 'model']) {
    if (typeof raw[field] === 'string') config[field] = raw[field];
  }
  if (adapter?.normalizeRegion) config.region = adapter.normalizeRegion(raw.region);
  if (kind === designResourceKind && (provider === 'custom-openai' || provider === 'custom-gemini')) {
    config.format = designResourceFormat(provider);
  }
  if (Array.isArray(raw.models)) config.models = [...new Set(raw.models.filter(model => typeof model === 'string'))];
  if (kind === imageResourceKind && isObject(raw.prices)) {
    const prices = Object.entries(raw.prices).flatMap(([model, rate]) => {
      const price = catalogPrice({currency: rate?.currency, per_image: rate?.perImage,
        input_per_million_tokens: rate?.input, output_per_million_tokens: rate?.output});
      return price ? [[model, price]] : [];
    });
    config.prices = Object.fromEntries(prices);
  }
  return config;
}

function readResourceRows(kind, storage) {
  const raw = storage.getItem(kind.key);
  if (raw === null) {
    if (!kind.readLegacy) return [];
    return Object.entries(readImageResources(storage)).map(([provider, config]) => ({
      id: provider, provider, name: kind.providers[provider], concurrency: 1,
      config: savedConfig(kind, provider, config),
    }));
  }

  let saved;
  try { saved = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(saved)) return [];
  const rows = new Map();
  for (const row of saved) {
    if (!isObject(row) || typeof row.id !== 'string' || !resourceId.test(row.id) || rows.has(row.id)
      || typeof row.provider !== 'string' || !Object.hasOwn(kind.providers, row.provider) || !isObject(row.config)) continue;
    const {id, provider} = row;
    const parsed = {id, provider, name: resourceName(row.name, provider, kind.providers),
      config: savedConfig(kind, provider, row.config)};
    if (kind === imageResourceKind) parsed.concurrency = normalizeAPIResourceConcurrency(row.concurrency);
    rows.set(id, parsed);
  }
  return [...rows.values()];
}

function findTarget(rows, id, provider) {
  if (id === undefined || id === null || id === '') return undefined;
  const row = rows.find(saved => saved.id === id);
  if (!row || row.provider !== provider) {
    throw new Error(t('此接口已移除或类型已变更，请重新打开设置。'));
  }
  return row;
}

function persistResourceRows(kind, storage, rows) {
  const previous = storage.getItem(kind.key);
  try { storage.setItem(kind.key, JSON.stringify(rows)); }
  catch { throw new Error(t('浏览器无法保存本地配置。')); }
  if (!kind.clearLegacy) return;

  try { clearLegacyImageResources(storage); }
  catch (error) {
    try {
      if (previous === null) storage.removeItem(kind.key);
      else storage.setItem(kind.key, previous);
    } catch {}
    throw new Error(t('浏览器无法移除旧版接口配置。'), {cause: error});
  }
}

function validateResourceName(name, previous, provider, rows, providers) {
  const label = (typeof name === 'string' ? name.trim() : '') || previous?.name || unusedResourceName(provider, rows, providers);
  if (label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
    throw new ResourceFieldError('name', '接口名称最多可填写 80 个字符。');
  }
  return label;
}

function makeVerificationProof(kind, provider, verified, context) {
  let proof;
  if (kind === imageResourceKind) {
    proof = Object.freeze(Object.defineProperty({models: verified.models, prices: verified.prices}, 'authorization', {
      value: verified.authorization,
    }));
  } else {
    proof = Object.freeze({models: verified.models});
  }
  savedProofs.set(proof, {...context, kind, provider, verified});
  return proof;
}

async function verifyResource(kind, provider, values, options = {}) {
  validatedProvider(kind, provider);
  const {id, storage = globalThis.localStorage, origin = defaultOrigin()} = options;
  const row = findTarget(readResourceRows(kind, storage), id, provider);
  const verified = await kind.verify(provider, values, {
    ...options,
    previous: row?.config,
    origin,
  });
  return makeVerificationProof(kind, provider, verified, {id: row?.id, origin, storage});
}

async function saveResource(kind, {
  id, provider, name, values, verification, concurrency, metadataOnly, retainModel, shouldWrite,
} = {}, options = {}) {
  validatedProvider(kind, provider);
  const storage = options.storage ?? globalThis.localStorage;
  const origin = options.origin ?? defaultOrigin();
  return withWriteLock(kind.key, () => {
    if (shouldWrite && !shouldWrite()) return;
    const all = readResourceRows(kind, storage);
    const previous = findTarget(all, id, provider);
    const match = savedProofs.get(verification);
    if (verification && (!match || match.kind !== kind || match.storage !== storage || match.origin !== origin
      || match.provider !== provider || match.id !== previous?.id)) {
      throw new Error(t('请先验证当前接口配置并获取模型。'));
    }
    if (retainModel && previous) {
      const model = previous.config.model;
      const manualDesign = kind === designResourceKind && provider.startsWith('custom-') && !match?.verified.draft.modelsURL
        && Boolean(match);
      if (verification && !manualDesign && !verification.models.includes(model)) return;
      values = {...values, model};
    }
    const label = validateResourceName(name, previous, provider, all, kind.providers);
    const config = metadataOnly && previous ? previous.config
      : kind.resolve(provider, values, {previous: previous?.config, origin, verification: match?.verified, retainModel});
    const row = {id: previous?.id ?? kind.newId(), provider, name: label};
    if (kind === imageResourceKind) {
      row.concurrency = normalizeAPIResourceConcurrency(concurrency, previous?.concurrency ?? 1);
    }
    row.config = config;
    const updated = previous ? all.map(saved => saved.id === previous.id ? row : saved) : [...all, row];
    persistResourceRows(kind, storage, updated);
    if (verification) savedProofs.delete(verification);
    return row;
  });
}

async function removeResource(kind, id, {storage = globalThis.localStorage} = {}) {
  return withWriteLock(kind.key, () => {
    const rows = readResourceRows(kind, storage);
    const remaining = rows.filter(row => row.id !== id);
    if (remaining.length === rows.length) return false;
    persistResourceRows(kind, storage, remaining);
    return true;
  });
}

const imageResourceKind = Object.freeze({
  key: API_RESOURCES_KEY,
  providers: apiProviderNames,
  identityFields: imageIdentityFields,
  readLegacy: true,
  clearLegacy: true,
  newId: () => 'api-' + crypto.randomUUID(),
  verify: verifyImageResourceConfig,
  resolve: resolveImageResourceConfig,
});

export function readAPIResources(storage = globalThis.localStorage) {
  return readResourceRows(imageResourceKind, storage);
}

export async function verifyAPIResource(provider, values, options = {}) {
  return verifyResource(imageResourceKind, provider, values, options);
}

export async function saveAPIResource(input, options = {}) {
  return saveResource(imageResourceKind, input, options);
}

export async function removeAPIResource(id, options = {}) {
  return removeResource(imageResourceKind, id, options);
}

export function designResourceFormat(provider) {
  if (provider === 'openai' || provider === 'gemini') return provider;
  if (provider === 'custom-openai') return 'openai';
  if (provider === 'custom-gemini') return 'gemini';
  return null;
}

const designRequestURLs = Object.freeze({
  openai: 'https://api.openai.com/v1/responses',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models/',
});

export function designResourceRequestURL(resource, model, origin = defaultOrigin()) {
  const {provider, config, format} = designResourceParts(resource);
  if (!format || !validAPIResourceKey(config?.key) || !validDesignModel(model, format)) return null;
  if (provider === 'openai') return designRequestURLs.openai;
  if (provider === 'gemini') return designRequestURLs.gemini + encodeURIComponent(model) + ':generateContent';
  if (!validTextEndpoint(config?.url, format, origin)) return null;
  return format === 'openai' ? config.url : config.url.replace('{model}', encodeURIComponent(model));
}

const designCatalogURLs = Object.freeze({
  openai: 'https://api.openai.com/v1/models',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models',
});

function validTextEndpoint(value, format, origin) {
  const url = apiResourceEndpoint(value, origin);
  if (!url) return null;
  if (format === 'openai') return !value.includes('{model}') && /\/chat\/completions\/?$/.test(url.pathname) ? url : null;
  if (format === 'gemini') {
    const path = value.split(/[?#]/, 1)[0];
    return (value.match(/\{model\}/g) || []).length === 1
      && (path.match(/\{model\}/g) || []).length === 1
      && /\/models\/%7Bmodel%7D:generateContent$/i.test(url.pathname) ? url : null;
  }
  return null;
}

function validDesignModel(model, format) {
  const pattern = format === 'openai'
    ? /^[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/
    : /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
  return typeof model === 'string' && model.length <= 128 && pattern.test(model);
}

function validateDesignResource(provider, values, previous, origin) {
  validatedProvider(designResourceKind, provider);
  const input = isObject(values) ? values : {};
  const field = name => typeof input[name] === 'string' ? input[name].trim() : '';
  const enteredKey = field('key');
  const key = enteredKey || previous?.key || '';
  if (!validAPIResourceKey(key)) throw new ResourceFieldError('key', '请填写有效的 API Key。');

  const format = designResourceFormat(provider);
  if (provider === 'openai' || provider === 'gemini') return {key};

  const url = field('url');
  const modelsURL = field('modelsURL');
  const endpoint = validTextEndpoint(url, format, origin);
  if (url.length > 2048 || !endpoint) {
    const message = format === 'gemini'
      ? '请填写包含 models/{model}:generateContent 的外部 Gemini 对话接口地址。'
      : '请填写外部 HTTPS chat/completions 接口或本机回环 HTTP 地址。';
    throw new ResourceFieldError('url', message);
  }
  const oldEndpoint = validTextEndpoint(previous?.url, previous?.format, origin);
  if (!enteredKey && previous?.key
    && (format !== previous.format || endpoint.origin !== oldEndpoint?.origin)) {
    throw new ResourceFieldError('key', '更换自定义接口域名或协议时，请填写该接口的 API Key。');
  }
  if (modelsURL) {
    const catalog = modelsURL.length <= 2048 ? apiResourceEndpoint(modelsURL, origin) : null;
    if (!catalog || catalog.origin !== endpoint.origin) {
      throw new ResourceFieldError('modelsURL', '请填写与对话接口同源的模型列表地址。');
    }
  }
  return {key, format, url, modelsURL};
}

function isDesignIdentityUnchanged(draft, previous, provider) {
  if (!previous) return false;
  return designIdentityFields[provider].every(field => draft[field] === (field === 'modelsURL' ? previous[field] || '' : previous[field]));
}

function resolveDesignResourceConfig(provider, values, {previous, origin = defaultOrigin(), verification, retainModel} = {}) {
  const input = isObject(values) ? values : {};
  const draft = validateDesignResource(provider, input, previous, origin);
  const match = verification?.provider === provider && verification.origin === origin
    && JSON.stringify(verification.draft) === JSON.stringify(draft);
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  let models;
  if (match) {
    models = retainModel && provider.startsWith('custom-') && !draft.modelsURL && validDesignModel(model, draft.format)
      ? [model] : verification.models;
  }
  else if (!verification && isDesignIdentityUnchanged(draft, previous, provider)) models = previous.models;
  if (!Array.isArray(models) || !models.length) {
    throw new Error(t('请先验证当前接口配置并获取模型。'));
  }
  if (!models.includes(model)) throw new ResourceFieldError('model', '请从返回的列表中选择一个模型。');
  return {...draft, models: [...new Set(models)], model};
}

function designResourceParts(resource) {
  const provider = resource?.provider;
  const config = isObject(resource?.config) ? resource.config : resource;
  return {provider, config, format: designResourceFormat(provider)};
}

export function designResourceModelListURL(resource, origin = defaultOrigin()) {
  const {provider, config, format} = designResourceParts(resource);
  if (!format) return null;
  if (provider === 'openai' || provider === 'gemini') return designCatalogURLs[provider];
  const endpoint = validTextEndpoint(config?.url, format, origin);
  const catalog = apiResourceEndpoint(config?.modelsURL, origin);
  return endpoint && catalog && endpoint.origin === catalog.origin ? catalog.href : null;
}

function designModelEntries(response, format) {
  if (format === 'openai') {
    return (Array.isArray(response.data) ? response.data : []).flatMap(row => {
      const id = typeof row === 'string' ? row : row?.id;
      if (!validDesignModel(id, format) || !openAIModelAllowed(id)) return [];
      return [{id, created: Number.isFinite(row?.created) ? row.created : undefined}];
    });
  }
  return (Array.isArray(response.models) ? response.models : []).flatMap(row => {
    const raw = typeof row === 'string' ? row : row?.name;
    const id = typeof raw === 'string' ? raw.replace(/^models\//, '') : '';
    if (!validDesignModel(id, format) || !geminiModelAllowed(row, id)) return [];
    return [{id, created: Number.isFinite(row?.created) ? row.created : undefined}];
  });
}

function openAIModelAllowed(id) {
  return !/(?:^|[-_.])(?:image|audio|speech|transcribe|transcription|embedding|moderation|realtime|search|dall-e|whisper|tts)(?:[-_.]|$)/i.test(id);
}

function geminiModelAllowed(row, id) {
  if (!Array.isArray(row?.supportedGenerationMethods)
    || !row.supportedGenerationMethods.includes('generateContent')) return false;
  const output = row.outputModalities ?? row.output_modalities ?? row.supportedOutputTypes
    ?? row.architecture?.output_modalities;
  if (Array.isArray(output) && output.some(modality => String(modality).toLowerCase() === 'image')) return false;
  return !/^(?:imagen-|gemini-(?:.*-)?(?:image|nano-banana)(?:-|$))/i.test(id);
}

function visibleDesignModelIds(models) {
  const ids = new Set(models.map(model => model.id));
  const datedSnapshots = new Set();
  for (const id of ids) {
    const match = /^(.*)-\d{4}-\d{2}-\d{2}$/.exec(id);
    if (match && ids.has(match[1])) datedSnapshots.add(id);
  }
  const entries = models.filter(model => !datedSnapshots.has(model.id));
  const datedPositions = [];
  const datedEntries = [];
  entries.forEach((model, index) => {
    if (!Number.isFinite(model.created)) return;
    datedPositions.push(index);
    datedEntries.push(model);
  });
  datedEntries.sort((first, second) => second.created - first.created);
  datedPositions.forEach((position, index) => { entries[position] = datedEntries[index]; });
  return entries.slice(0, 200).map(model => model.id);
}

async function fetchDesignCatalog(resource, {origin, send, signal}) {
  const {provider, config, format} = designResourceParts(resource);
  const catalogURL = designResourceModelListURL(resource, origin);
  if (!catalogURL) return [];
  if (!validAPIResourceKey(config?.key)) throw new Error(t('请填写有效的 API Key。'));
  const requestProvider = provider.startsWith('custom-') ? 'custom' : provider;
  const requestResource = provider.startsWith('custom-') ? {...config, format} : config;
  const url = new URL(catalogURL);
  const models = new Map();
  const cursors = new Set();
  for (let page = 0; page < 20; page++) {
    const response = await requestImageResourceJSON(url.href, {headers: {Accept: 'application/json'}}, {
      provider: requestProvider, resource: requestResource, send, signal,
    });
    for (const model of designModelEntries(response, format)) {
      if (!models.has(model.id)) models.set(model.id, model);
    }
    let cursor = '';
    let parameter = '';
    if (format === 'gemini') {
      cursor = response.nextPageToken || '';
      parameter = 'pageToken';
    } else if (response.has_more === true && typeof response.last_id === 'string') {
      cursor = response.last_id;
      parameter = 'after';
    }
    if (!cursor) return visibleDesignModelIds([...models.values()]);
    if (typeof cursor !== 'string' || cursors.has(cursor)) {
      throw new Error(t('无法读取完整模型列表。'));
    }
    cursors.add(cursor);
    url.searchParams.set(parameter, cursor);
  }
  throw new Error(t('无法读取完整模型列表。'));
}

export async function fetchDesignResourceModels(resource, {
  origin = defaultOrigin(), send = globalThis.fetch, signal,
} = {}) {
  throwIfAborted(signal);
  const models = await fetchDesignCatalog(resource, {origin, send, signal});
  throwIfAborted(signal);
  return [...models];
}

async function verifyDesignResourceConfig(provider, values, {
  previous, origin = defaultOrigin(), send = globalThis.fetch, signal,
} = {}) {
  const input = isObject(values) ? values : {};
  const draft = validateDesignResource(provider, input, previous, origin);
  let models;
  if (provider.startsWith('custom-') && !draft.modelsURL) {
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (!validDesignModel(model, draft.format)) throw new ResourceFieldError('model', '请先输入有效的模型名称。');
    models = [model];
  } else {
    models = await fetchDesignCatalog({provider, config: draft}, {origin, send, signal});
  }
  if (!models.length) throw new Error(t('接口未返回可用的对话模型。'));
  if (provider.startsWith('custom-') && draft.modelsURL) {
    const catalogURL = designResourceModelListURL({provider, config: draft}, origin);
    await verifyAPIResourceCatalogKey(catalogURL, {send, signal});
  }
  return {models: Object.freeze(models), draft, provider, origin};
}

const designResourceKind = Object.freeze({
  key: DESIGN_API_RESOURCES_KEY,
  providers: designAPIProviderNames,
  identityFields: designIdentityFields,
  readLegacy: false,
  clearLegacy: false,
  newId: () => 'design-api-' + crypto.randomUUID(),
  verify: verifyDesignResourceConfig,
  resolve: resolveDesignResourceConfig,
});

export function readDesignAPIResources(storage = globalThis.localStorage) {
  return readResourceRows(designResourceKind, storage);
}

export async function verifyDesignAPIResource(provider, values, options = {}) {
  return verifyResource(designResourceKind, provider, values, options);
}

export async function saveDesignAPIResource(input, options = {}) {
  return saveResource(designResourceKind, input, options);
}

export async function removeDesignAPIResource(id, options = {}) {
  return removeResource(designResourceKind, id, options);
}
