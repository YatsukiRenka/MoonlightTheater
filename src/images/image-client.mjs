import {rasterMime, sanitizeSVG} from './image-file.mjs';
import {catalogPrice, combineImageUsage, modelPrice, summarizeImageUsage} from './image-usage.mjs';
import {imageCapabilities, legacyImageOptions, prepareImageOptions, validateReferenceImages} from './image-options.mjs';
import {imageProviderAdapters, seedreamModels} from './image-providers.mjs';
import {combineAbortSignals, isResponseTimeout, readImageStream, readResponseChunk, throwIfAborted} from './image-stream.mjs';
import {createTimeoutSignal} from '../browser-compat.mjs';
import {requestGoogleToken, validGoogleClientId} from '../cloud/google-oauth.mjs';
import {safeExternalLink, safeReturnedImageURL} from './image-url.mjs';
import {t} from '../ui/i18n.mjs';

const resourceKey = 'moonlight-image-resources-v1';
const adapterIds = Object.keys(imageProviderAdapters);
const resourceIds = ['openai', 'gemini', 'gemini-oauth', 'custom', ...adapterIds];
const projectPattern = /^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{6,20})$/;
const googleScope = 'https://www.googleapis.com/auth/cloud-platform';
const maxResponse = 128 * 1024 * 1024;
const maxCatalogResponse = 20 * 1024 * 1024;
const verifications = new WeakMap();

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const loopbackHost = hostname => ['localhost', '127.0.0.1'].includes(hostname);

function isIPv6LoopbackAddress(value) {
  if (typeof value !== 'string') return false;
  const address = value.trim();
  try {
    if (new URL(address).hostname === '[::1]') return true;
  } catch {}
  return /^https?:\/\/\[::1\](?::[^/?#]*)?(?:[/?#]|$)/i.test(address);
}

export function readImageResources(storage = globalThis.localStorage) {
  const raw = storage.getItem(resourceKey);
  if (!raw) return {};
  let saved;
  try { saved = record(JSON.parse(raw)); } catch { return {}; }
  return Object.fromEntries(resourceIds.filter(id => Object.hasOwn(saved, id)).map(id => [id, record(saved[id])]));
}

export function clearLegacyImageResources(storage) {
  if (storage.getItem(resourceKey) !== null) storage.removeItem(resourceKey);
}

function endpoint(value, origin) {
  if (typeof value !== 'string' || !value || isIPv6LoopbackAddress(value) || /[\\\s\x00-\x1f\x7f]/.test(value)) return null;
  try {
    const url = new URL(value);
    const loopback = loopbackHost(url.hostname);
    if (url.origin === origin || url.username || url.password || url.hash) return null;
    if (url.protocol === 'https:' || (loopback && url.protocol === 'http:')) return url;
  } catch {}
  return null;
}

export function apiResourceEndpoint(value, origin = globalThis.location?.origin || '') {
  return endpoint(value, origin);
}

function validCustom(value, format, origin) {
  const url = endpoint(value, origin);
  if (!url) return false;
  if (format === 'openai') return !value.includes('{model}');
  return format === 'gemini' && value.split('{model}').length === 2
    && /\/models\/(?:\{model\}|%7Bmodel%7D):generateContent$/.test(url.pathname);
}

function validModel(model, format) {
  const pattern = format === 'openai'
    ? /^[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/
    : /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
  return typeof model === 'string' && model.length <= 128 && pattern.test(model);
}

function providerFormat(id, resource) {
  if (id === 'custom') return resource.format;
  return id === 'openai' || adapterIds.includes(id) ? id : 'gemini';
}

const array = value => Array.isArray(value) ? value : [];
function savedModels(id, resource) {
  const models = id === 'seedream' ? [...seedreamModels, resource?.model] : array(resource?.models);
  return [...new Set(models.filter(model => validModel(model, providerFormat(id, resource))))];
}

function modelListURL(resource, origin) {
  const generation = endpoint(resource.url, origin);
  if (!generation) return null;
  if (resource.modelsURL) {
    const catalog = endpoint(resource.modelsURL, origin);
    return catalog?.origin === generation.origin ? catalog : null;
  }
  const suffix = resource.format === 'gemini'
    ? /\/(?:\{model\}|%7Bmodel%7D):generateContent$/
    : /\/images\/generations\/?$/;
  if (!suffix.test(generation.pathname)) return null;
  generation.pathname = generation.pathname.replace(suffix, resource.format === 'gemini' ? '' : '/models');
  return generation;
}

export function imageResourceModelListURL(resource, origin = globalThis.location?.origin || '') {
  return modelListURL(resource, origin)?.href || null;
}

function editURL(resource, origin) {
  const generation = endpoint(resource.url, origin);
  if (!generation) return null;
  if (resource.editsURL) {
    const edit = endpoint(resource.editsURL, origin);
    return edit?.origin === generation.origin ? edit.href : null;
  }
  if (!/\/images\/generations\/?$/.test(generation.pathname)) return null;
  generation.pathname = generation.pathname.replace(/\/generations\/?$/, '/edits');
  return generation.href;
}

function validKey(key) {
  return typeof key === 'string' && Boolean(key) && key.length <= 1024 && !/[^!-~]/.test(key);
}

export function validAPIResourceKey(key) {
  return validKey(key);
}

export class ResourceFieldError extends Error {
  constructor(field, message) {
    super(t(message));
    this.field = field;
  }
}

function validateResource(id, values, previous, origin) {
  const field = name => typeof values[name] === 'string' ? values[name].trim() : '';
  const enteredKey = field('key');
  const key = enteredKey || (id === 'custom' && values.clearKey === true ? '' : previous?.key || '');
  if (id !== 'gemini-oauth' && (id !== 'custom' || key) && !validKey(key)) {
    throw new ResourceFieldError('key', id === 'novelai' ? '请填写 NovelAI 持久 API 令牌。' : '请填写有效的 API Key。');
  }
  if (id === 'minimax' || id === 'dashscope') {
    const dashscope = id === 'dashscope';
    const previousRegion = previous?.region || (dashscope ? 'cn' : 'intl');
    const region = field('region') || previousRegion;
    if (!['intl', 'cn'].includes(region)) {
      throw new ResourceFieldError('region', dashscope ? '请选择有效的阿里云百炼地域。' : '请选择有效的 MiniMax 站点。');
    }
    if (!enteredKey && previous?.key && region !== previousRegion) {
      throw new ResourceFieldError('key', dashscope ? '更换阿里云百炼地域时，请填写该地域的 API Key。' : '更换 MiniMax 站点时，请填写该站点的 API Key。');
    }
    return {key, region};
  }
  if (id === 'gemini-oauth') {
    const clientId = field('clientId');
    const project = field('project');
    if (!validGoogleClientId(clientId)) throw new ResourceFieldError('clientId', '请填写 Google Cloud 的 Web 应用 Client ID。');
    if (!projectPattern.test(project)) throw new ResourceFieldError('project', '请填写有效的 Google Cloud 项目 ID 或项目编号。');
    return {clientId, project};
  }
  if (id === 'custom') {
    const url = field('url');
    const format = field('format');
    const modelsURL = field('modelsURL');
    const editsURL = format === 'openai' ? field('editsURL') : '';
    for (const [name, value] of Object.entries({url, modelsURL, editsURL})) {
      if (isIPv6LoopbackAddress(value)) throw new ResourceFieldError(name, '不支持 IPv6 回环地址，请改用 127.0.0.1。');
    }
    if (format !== 'gemini' && format !== 'openai') {
      throw new ResourceFieldError('format', '请填写外部 HTTPS 接口或本机回环 HTTP 地址。');
    }
    if (url.length > 2048 || !validCustom(url, format, origin)) {
      throw new ResourceFieldError('url', format === 'gemini'
        ? '请填写包含 /models/{model}:generateContent 的外部 Gemini 接口地址。'
        : '请填写外部 HTTPS 接口或本机回环 HTTP 地址。');
    }
    if (key && !enteredKey && (format !== previous?.format || endpoint(url, origin).origin !== endpoint(previous?.url, origin)?.origin)) {
      throw new ResourceFieldError('key', '更换自定义接口域名或协议时，请填写该接口的 API Key，或清除已保存的密钥。');
    }
    const draft = {url, format, key, modelsURL, editsURL};
    if (modelsURL.length > 2048 || !modelListURL(draft, origin)) {
      throw new ResourceFieldError('modelsURL', '请填写与生图接口同源的模型列表地址。');
    }
    if (editsURL && (editsURL.length > 2048 || !editURL(draft, origin))) {
      throw new ResourceFieldError('editsURL', '请填写与生图接口同源的参考图接口地址。');
    }
    return draft;
  }
  return {key};
}

export function resolveImageResourceConfig(provider, values, {previous, origin = location.origin, verification} = {}) {
  if (!resourceIds.includes(provider)) throw new Error(t('请选择一个有效的接口。'));
  const input = record(values);
  const draft = validateResource(provider, input, previous, origin);
  if (provider === 'seedream') {
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (!validModel(model, provider)) throw new ResourceFieldError('model', '请填写有效的模型 ID。');
    return {...draft, models: savedModels(provider, {model}), model, prices: {}};
  }
  const verified = verifications.get(verification);
  let models;
  let prices = {};
  if (verified?.id === provider && verified.origin === origin && JSON.stringify(verified.draft) === JSON.stringify(draft)) {
    models = verification.models;
    prices = verification.prices;
  } else if (!verification && previous
    && Object.entries(draft).every(([name, value]) => value === (name === 'editsURL' ? previous[name] || '' : previous[name]))) {
    models = savedModels(provider, previous);
    prices = previous.prices || {};
  }
  if (!models?.length) throw new Error(t('请先验证当前接口配置并获取模型。'));
  if (!models.includes(input.model)) throw new ResourceFieldError('model', '请从返回的列表中选择一个模型。');
  return {...draft, models, model: input.model, prices};
}

export function currentGoogleToken(authorization, resource) {
  if (authorization && resource?.clientId === authorization.clientId
    && resource?.project === authorization.project && authorization.expires > Date.now()) return authorization.token;
  return '';
}

export function describeImageResources(saved, authorization, origin = location.origin) {
  const oauth = saved['gemini-oauth'] || {};
  const custom = saved.custom || {};
  const format = custom.format || 'openai';
  const customReady = validCustom(custom.url, format, origin) && modelListURL({...custom, format}, origin)
    && (!custom.key || validKey(custom.key));
  const providers = {
    openai: {ready: validKey(saved.openai?.key)},
    gemini: {ready: validKey(saved.gemini?.key)},
    'gemini-oauth': {
      ready: validGoogleClientId(oauth.clientId) && projectPattern.test(oauth.project || ''),
      connected: Boolean(currentGoogleToken(authorization, oauth)),
    },
    custom: {ready: Boolean(customReady), format, supportsReferences: format === 'gemini' || Boolean(editURL(custom, origin))},
  };
  for (const id of adapterIds) providers[id] = {ready: validKey(saved[id]?.key), format: id};
  for (const id of resourceIds) {
    const models = savedModels(id, saved[id]);
    const model = models.includes(saved[id]?.model) ? saved[id].model : '';
    Object.assign(providers[id], {ready: providers[id].ready && Boolean(model), models, model});
  }
  const resources = Object.fromEntries(resourceIds.map(id => [
    id, {
      saved: Boolean(saved[id]), hasSecret: Boolean(saved[id]?.key), ready: providers[id].ready,
      models: providers[id].models, model: providers[id].model, prices: saved[id]?.prices || {},
    },
  ]));
  Object.assign(resources['gemini-oauth'], {clientId: oauth.clientId || '', project: oauth.project || ''});
  Object.assign(resources.custom, {url: custom.url || '', format, modelsURL: custom.modelsURL || '', editsURL: custom.editsURL || ''});
  resources.minimax.region = saved.minimax?.region || 'intl';
  resources.dashscope.region = saved.dashscope?.region || 'cn';
  return {providers, resources, canConfigure: true};
}

export function authorizeGoogle(resource) {
  if (!validGoogleClientId(resource?.clientId) || !projectPattern.test(resource?.project || '')) {
    throw new Error(t('请先保存 Google OAuth 配置。'));
  }
  const {clientId, project} = resource;
  return requestGoogleToken(clientId, googleScope, t('Google 授权未完成，或未授予 Cloud 调用权限。'))
    .then(auth => ({clientId, project, ...auth}));
}

const upstreamMessages = {
  400: '接口拒绝了请求，请检查所选模型、高级设置与参考图片。',
  401: '接口未通过身份验证，请检查 API Key 或重新完成 Google 授权。',
  402: '接口拒绝调用，请检查账单或余额。',
  403: '接口拒绝调用，请检查模型权限、API 启用状态和账单。',
  404: '找不到接口或模型，请检查配置。',
  429: '已达到接口速率限制或配额，请稍后再试。',
};

export function imageUpstreamErrorMessage(status, provider) {
  if (status === undefined || status === null) return undefined;
  const novelaiMessage = provider === 'novelai' ? imageProviderAdapters.novelai.error(undefined, status)?.messageKey : undefined;
  return t(novelaiMessage || upstreamMessages[status] || '接口返回 HTTP {status}。', {status});
}

function upstreamError(status) {
  const error = new Error(imageUpstreamErrorMessage(status));
  error.status = status;
  Object.defineProperty(error, 'message', {
    configurable: true,
    get: () => imageUpstreamErrorMessage(status),
  });
  return error;
}

const catalogTimeout = 20_000;
const downloadTimeout = 180_000;
const generationTimeout = 600_000;
const streamingTimeout = 900_000;

async function outbound(url, options, send, timeout, parentSignal, {allowHTTPError = false, networkError} = {}) {
  const timeoutRequest = createTimeoutSignal(timeout);
  const combined = combineAbortSignals([parentSignal, timeoutRequest.signal]);
  const dispose = () => {
    combined.dispose();
    timeoutRequest.dispose();
  };
  const {signal} = combined;
  let response;
  try {
    throwIfAborted(signal);
    response = await send(url, {
      ...options, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
      redirect: 'error', signal,
    });
  } catch (error) {
    dispose();
    if (isResponseTimeout(error, signal)) throw new Error(t('连接接口超时。'), {cause: error});
    if (signal.aborted) throwIfAborted(signal);
    if (networkError && error instanceof TypeError) throw new Error(t(networkError), {cause: error});
    const message = loopbackHost(new URL(url).hostname)
      ? t('无法从浏览器直连接口。请检查网络，以及接口是否允许本站跨域访问（CORS）。本机服务还需在浏览器网站设置中允许本站访问本地网络。')
      : t('无法从浏览器直连接口。请检查网络，以及接口是否允许本站跨域访问（CORS）。');
    throw new Error(message, {cause: error});
  }
  if (signal.aborted) {
    dispose();
    throwIfAborted(signal);
  }
  if (!response.ok && !allowHTTPError) {
    await response.body?.cancel().catch(() => {});
    dispose();
    throw upstreamError(response.status);
  }
  return {response, signal, dispose};
}

async function boundedBlob(request, limit = maxResponse) {
  const {response, signal} = request;
  let reader;
  try {
    throwIfAborted(signal);
    if (!response.body) throw new Error(t('接口未返回数据。'));
    reader = response.body.getReader();
    let size = 0;
    const chunks = [];
    for (;;) {
      const {value, done} = await readResponseChunk(reader, signal);
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(t('返回的图片数据过大。'));
      }
      chunks.push(value);
    }
    return new Blob(chunks);
  } finally {
    if (reader) reader.releaseLock();
    request.dispose?.();
  }
}

async function readJSON(request, limit) {
  const text = await (await boundedBlob(request, limit)).text();
  try { return JSON.parse(text); } catch { throw new Error(t('接口返回的内容不是有效 JSON。')); }
}

async function readAPIJSON(request, limit) {
  return record(await readJSON(request, limit));
}

function adapterError(failure, httpStatus) {
  if (failure instanceof Error) return failure;
  const status = failure?.status ?? (failure?.messageKey ? undefined : httpStatus);
  const error = failure?.messageKey ? new Error(t(failure.messageKey))
    : status ? upstreamError(status) : missingImageError();
  if (status) error.status = status;
  if (failure?.code) error.code = failure.code;
  return error;
}

function providerTransport(adapter, send, signal, timeout, limit = maxResponse) {
  return async ({url, init, responseType = 'json', detached = false}) => {
    const parentSignal = detached ? undefined : signal;
    const request = await outbound(url, init, send, detached ? catalogTimeout : timeout, parentSignal, {
      allowHTTPError: true, networkError: adapter.networkError,
    });
    const {ok, status} = request.response;
    if (responseType === 'none') {
      try { await request.response.body?.cancel(); }
      finally { request.dispose(); }
      return;
    }
    if (ok && responseType === 'blob') return boundedBlob(request, limit);
    if (!ok) {
      let result;
      try {
        result = await readJSON(request, Math.min(limit, maxCatalogResponse));
      } catch (error) {
        if (request.signal.aborted) throw error;
      }
      throwIfAborted(parentSignal);
      throw adapterError(adapter.error?.(result, status), status);
    }
    const result = await readJSON(request, limit);
    throwIfAborted(parentSignal);
    const failure = adapter.error?.(result, status);
    if (failure) throw adapterError(failure);
    return result;
  };
}

function hasImageOutput(row, id, provider, format) {
  const output = row?.outputModalities ?? row?.output_modalities ?? row?.supportedOutputTypes
    ?? row?.architecture?.output_modalities;
  if (format === 'gemini' && Array.isArray(row?.supportedGenerationMethods)
    && !row.supportedGenerationMethods.includes('generateContent')) return false;
  if (Array.isArray(output) && output.length) return output.some(type => String(type).toLowerCase() === 'image');
  if (provider === 'custom') return true;
  return format === 'openai' ? /^(?:gpt-image-|chatgpt-image-latest$)/.test(id)
    : /^gemini-(?:.*-image(?:-|$)|nano-banana(?:-|$))/.test(id);
}

function pageModels(response, provider, format) {
  if (provider === 'gemini-oauth') {
    return array(response.publisherModels).flatMap(row => {
      const ids = [row?.publisherModelTemplate, row?.versionId, row?.name]
        .map(value => typeof value === 'string' ? value.split('/').at(-1).split('@')[0] : '');
      const id = ids.find(id => id.startsWith('gemini-') && validModel(id, format) && hasImageOutput(row, id, provider, format));
      return id ? [{id, price: catalogPrice(row?.pricing)}] : [];
    });
  }
  const rows = format === 'openai' ? array(response.data) : array(response.models);
  return rows.flatMap(row => {
    const value = typeof row === 'string' ? row : format === 'openai' ? row?.id : row?.name;
    const id = format === 'gemini' && typeof value === 'string' ? value.replace(/^models\//, '') : value;
    return validModel(id, format) && hasImageOutput(row, id, provider, format)
      ? [{id, price: catalogPrice(row?.pricing)}] : [];
  });
}

function providerAuthentication(provider, resource, authorization) {
  if (provider === 'gemini-oauth') {
    const token = currentGoogleToken(authorization, resource);
    if (!token) throw new Error(t('请先完成 Google 授权。'));
    return {Authorization: 'Bearer ' + token};
  }
  if (!resource.key) return {};
  return providerFormat(provider, resource) === 'openai'
    ? {Authorization: 'Bearer ' + resource.key} : {'x-goog-api-key': resource.key};
}

export async function requestImageResourceJSON(url, options, {
  provider, resource, send = globalThis.fetch, signal,
} = {}) {
  const headers = {
    ...providerAuthentication(provider, resource),
    ...(options?.headers || {}),
  };
  const timeout = options?.method === 'POST' ? generationTimeout : catalogTimeout;
  const request = await outbound(url, {...options, headers}, send, timeout, signal);
  return readAPIJSON(request, maxCatalogResponse);
}

export async function verifyAPIResourceCatalogKey(url, {send = globalThis.fetch, signal} = {}) {
  let status;
  try {
    const probe = await outbound(url, {}, send, catalogTimeout, signal);
    try {
      await probe.response.body?.cancel();
    } finally {
      probe.dispose?.();
    }
  } catch (error) {
    status = error.status;
  }
  if (![401, 403].includes(status)) {
    throw new Error(t('此模型列表无法校验网关密钥。请填写需要认证且支持 CORS 的模型列表地址。'));
  }
}

export function combineImageResponses(previous, incoming) {
  const first = record(previous);
  const next = record(incoming);
  const metricEntries = [first.metrics, next.metrics].filter(metrics => metrics && typeof metrics === 'object');
  const usageEntries = metricEntries.filter(metrics => metrics.tokens && typeof metrics.tokens === 'object');
  const usage = usageEntries.length ? combineImageUsage(usageEntries) : {};
  const metrics = metricEntries.length ? {
    ...usage,
    extraCharges: metricEntries.some(entry => entry.extraCharges === true),
    elapsed: metricEntries.reduce((total, entry) => total
      + (Number.isFinite(entry.elapsed) && entry.elapsed > 0 ? entry.elapsed : 0), 0),
  } : undefined;
  const sources = new Map();
  for (const source of [...array(first.sources), ...array(next.sources)]) {
    if (typeof source?.url === 'string' && source.url) sources.set(source.url, source);
  }
  const text = [first.text, next.text]
    .filter(value => typeof value === 'string' && value.length)
    .join('\n\n')
    .slice(0, 5000);

  return {
    ...first,
    ...next,
    ...(metrics && {metrics}),
    text,
    sources: [...sources.values()],
  };
}

function imageVerification(provider, origin, draft, models, prices, authorization) {
  if (!models.size) throw new Error(t('接口未返回可选的生图模型。'));
  const verification = Object.freeze({
    models: Object.freeze([...models].sort((a, b) => a.localeCompare(b, 'en', {numeric: true}))),
    prices: Object.freeze(Object.fromEntries(prices)),
    authorization: provider === 'gemini-oauth' ? authorization : undefined,
  });
  verifications.set(verification, {id: provider, origin, draft});
  return verification;
}

export async function verifyImageResourceConfig(provider, values, {
  previous, origin = location.origin, send = globalThis.fetch,
  authorization, authorize = authorizeGoogle, signal,
} = {}) {
  if (!resourceIds.includes(provider)) throw new Error(t('请选择一个有效的接口。'));
  const draft = validateResource(provider, record(values), previous, origin);
  const format = providerFormat(provider, draft);
  const adapter = adapterIds.includes(provider) ? imageProviderAdapters[provider] : undefined;
  if (adapter) {
    if (!adapter.verify) throw new Error(t('火山方舟不支持网页验证密钥，首次生图时才能确认是否可用。'));
    const request = providerTransport(adapter, send, signal, catalogTimeout, maxCatalogResponse);
    const ids = await adapter.verify({resource: draft}, request);
    const models = new Set(ids.filter(model => validModel(model, format)));
    return imageVerification(provider, origin, draft, models, [], authorization);
  }
  if (provider === 'gemini-oauth' && !currentGoogleToken(authorization, draft)) authorization = await authorize(draft);
  const headers = providerAuthentication(provider, draft, authorization);
  let catalog;
  if (provider === 'openai') catalog = new URL('https://api.openai.com/v1/models');
  else if (provider === 'gemini') catalog = new URL('https://generativelanguage.googleapis.com/v1beta/models');
  else if (provider === 'gemini-oauth') {
    catalog = new URL('https://us-central1-aiplatform.googleapis.com/v1beta1/publishers/google/models');
    headers['x-goog-user-project'] = draft.project;
  } else catalog = modelListURL(draft, origin);
  const models = new Set();
  const prices = new Map();
  const tokens = new Set();
  const firstPage = catalog.href;
  for (;;) {
    const response = await readAPIJSON(await outbound(catalog.href, {headers}, send, catalogTimeout, signal), maxCatalogResponse);
    for (const {id, price} of pageModels(response, provider, format)) {
      models.add(id);
      if (price) prices.set(id, Object.freeze(price));
    }
    const next = response.nextPageToken;
    if (!next) break;
    if (typeof next !== 'string' || tokens.has(next) || tokens.size >= 20) throw new Error(t('无法读取完整模型列表。'));
    tokens.add(next);
    catalog.searchParams.set('pageToken', next);
  }
  if (models.size && provider === 'custom' && draft.key) {
    await verifyAPIResourceCatalogKey(firstPage, {send, signal});
  }
  return imageVerification(provider, origin, draft, models, prices, authorization);
}

function inline(data, output) {
  if (typeof data !== 'string' || data.length < 16 || data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) return null;
  const padding = data.indexOf('=');
  if (padding !== -1 && !/^={1,2}$/.test(data.slice(padding))) return null;
  const mime = rasterMime(atob(data.slice(0, 16)));
  if (mime) return {mime, base64: data};
  const blob = output === 'svg' ? sanitizeSVG(new TextDecoder().decode(Uint8Array.from(atob(data), ch => ch.charCodeAt(0)))) : null;
  return blob ? {mime: blob.type, blob} : null;
}

async function linkedImage(value, origin, send, providerOrigin, signal, networkError) {
  const url = safeReturnedImageURL(value, {origin, providerOrigin});
  if (!url) throw new Error(t('接口返回了无效的外部图片地址。'));
  const request = await outbound(url.href, {}, send, downloadTimeout, signal, {networkError});
  const data = await boundedBlob(request).catch(error => {
    if (networkError && error instanceof TypeError && !request.signal.aborted) {
      throw new Error(t(networkError), {cause: error});
    }
    throw error;
  });
  const mime = rasterMime(String.fromCharCode(...new Uint8Array(await data.slice(0, 12).arrayBuffer())));
  if (!mime) throw new Error(t('外部图片地址没有返回受支持的图片。'));
  return {mime, blob: data.slice(0, data.size, mime)};
}

async function adapterImage(value) {
  if (value instanceof Blob) {
    const prefix = new Uint8Array(await value.slice(0, 12).arrayBuffer());
    const mime = rasterMime(String.fromCharCode(...prefix));
    return mime ? {mime, blob: value.slice(0, value.size, mime)} : null;
  }
  const image = inline(value);
  if (!image) return null;
  const chunks = [];
  for (let start = 0; start < value.length; start += 32768) {
    const decoded = atob(value.slice(start, start + 32768));
    chunks.push(Uint8Array.from(decoded, byte => byte.charCodeAt(0)));
  }
  return {mime: image.mime, blob: new Blob(chunks, {type: image.mime})};
}

async function extractImages(response, format, origin, send, output, providerOrigin, {
  signal, onImage = () => {},
} = {}) {
  if (format === 'openai') {
    const items = array(response.data);
    for (const [index, item] of items.entries()) {
      let image = inline(item?.b64_json, output);
      if (!image && item?.url) image = await linkedImage(item.url, origin, send, providerOrigin, signal);
      if (image) onImage(image, index);
    }
    return items.length;
  }

  let index = 0;
  for (const candidate of array(response.candidates)) {
    for (const part of array(candidate?.content?.parts)) {
      const image = part && !part.thought && inline((part.inlineData || part.inline_data)?.data);
      if (image) onImage(image, index++);
    }
  }
  return index;
}

async function base64File(file, signal) {
  throwIfAborted(signal);
  const bytes = new Uint8Array(await file.arrayBuffer());
  throwIfAborted(signal);
  let raw = '';
  for (let start = 0; start < bytes.length; start += 32768) {
    raw += String.fromCharCode(...bytes.subarray(start, start + 32768));
  }
  return btoa(raw);
}

async function geminiRequest(prompt, references, settings, caps, signal) {
  const {aspectRatio, imageSize, thinkingLevel, modalities, search, mimeType, compressionQuality, personGeneration} = settings;
  const parts = [{text: prompt}];
  for (const file of references) {
    throwIfAborted(signal);
    parts.push({inlineData: {mimeType: file.type, data: await base64File(file, signal)}});
    throwIfAborted(signal);
  }
  const imageConfig = {...(aspectRatio && {aspectRatio}), ...(imageSize && {imageSize}), ...(personGeneration && {personGeneration})};
  if (caps.vertex && mimeType) imageConfig.imageOutputOptions = {mimeType, ...(compressionQuality !== undefined && {compressionQuality})};
  const generationConfig = {responseModalities: modalities === 'image' ? ['IMAGE'] : ['TEXT', 'IMAGE']};
  if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;
  if (thinkingLevel) generationConfig.thinkingConfig = {thinkingLevel};
  if (caps.developer && mimeType) generationConfig.responseFormat = {image: {mimeType: 'IMAGE_JPEG'}};
  const request = {contents: [{role: 'user', parts}], generationConfig};
  if (search) {
    const searchTypes = {...(search !== 'images' && {webSearch: {}}), ...(search !== 'web' && {imageSearch: {}})};
    request.tools = [{googleSearch: search === 'web' ? {} : {searchTypes}}];
  }
  throwIfAborted(signal);
  return JSON.stringify(request);
}

function geminiDetails(response) {
  const text = [];
  const sources = [];
  for (const candidate of array(response.candidates)) {
    for (const part of array(candidate?.content?.parts)) {
      if (!part?.thought && typeof part?.text === 'string') text.push(part.text.slice(0, 2000));
    }
    const grounding = candidate?.groundingMetadata || candidate?.grounding_metadata;
    for (const chunk of array(grounding?.groundingChunks || grounding?.grounding_chunks)) {
      const value = chunk?.image || chunk?.web;
      try {
        const url = safeExternalLink(value.sourceUri ?? value.source_uri ?? value.uri);
        if (url) {
          sources.push({url: url.href, title: String(value.title || url.hostname).slice(0, 160)});
        }
      } catch {}
    }
  }
  return {text: text.join('\n').slice(0, 4000), sources};
}

function countProviderImages(response, format) {
  if (format === 'openai') {
    return array(response.data).filter(item => typeof item?.b64_json === 'string' || typeof item?.url === 'string').length;
  }
  return array(response.candidates).reduce((total, candidate) => total + array(candidate?.content?.parts).filter(part => {
    const data = (part?.inlineData || part?.inline_data)?.data;
    return typeof data === 'string';
  }).length, 0);
}

async function readStreamingImages(request, onPartial, receive, {
  imageIndex, requestIndex, requestCount, partialCount, onProgress,
}) {
  let reportedProgress = 0;
  const report = progress => {
    reportedProgress = Math.max(reportedProgress, progress);
    onProgress(requestIndex + 1, requestCount, (requestIndex + reportedProgress) / requestCount);
  };
  await readImageStream(request, (type, event) => {
    if (type === 'error') throw new Error(t('接口报告流式生图失败。'));
    if (type === 'image_generation.partial_image' || type === 'image_edit.partial_image') {
      const partialImageIndex = Number.isInteger(event.partial_image_index) && event.partial_image_index >= 0
        ? event.partial_image_index : undefined;
      if (partialImageIndex !== undefined && partialCount > 0) {
        report(Math.min(0.95, (partialImageIndex + 1) / (partialCount + 1)));
      }
      const img = inline(event.b64_json);
      if (img) onPartial(img, imageIndex, {partialImageIndex});
    }
    if (type === 'image_generation.completed' || type === 'image_edit.completed') {
      const img = inline(event.b64_json);
      onProgress(requestIndex + 1, requestCount, (requestIndex + 1) / requestCount);
      receive(img ? [img] : [], event, imageIndex);
    }
  }, maxResponse);
}

function missingImageError() {
  return Object.assign(new Error(t('接口未返回可显示的图片，请检查模型或调整提示词。')), {code: 'missing-image'});
}

async function legacyImageRequest({provider, resource, authorization, format, model, prompt, settings, caps, references, editLayer, origin, signal}) {
  const {n, partial_images, ...params} = settings;
  const streaming = Boolean(partial_images);
  const hasReferences = references.length > 0;
  let url;
  if (provider === 'openai') {
    url = 'https://api.openai.com/v1/images/' + (hasReferences ? 'edits' : 'generations');
  } else if (provider === 'gemini') {
    url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
  } else if (provider === 'gemini-oauth') {
    url = 'https://aiplatform.googleapis.com/v1/projects/' + resource.project
      + '/locations/global/publishers/google/models/' + model + ':generateContent';
  } else {
    const customURL = endpoint(resource.url.replace('{model}', model), origin);
    if (!customURL) throw new Error(t('自定义接口必须指向本站以外的地址。'));
    url = format === 'openai' && hasReferences ? editURL(resource, origin) : customURL.href;
    if (!url) throw new Error(t('请先在设置中填写兼容的参考图编辑接口。'));
  }
  const headers = providerAuthentication(provider, resource, authorization);
  let body;
  if (format === 'openai') {
    const payload = {model, prompt, ...params, ...(streaming ? {stream: true, partial_images} : n !== undefined ? {n} : {})};
    if (hasReferences) {
      body = new FormData();
      for (const [key, value] of Object.entries(payload)) body.set(key, String(value));
      for (const file of references) body.append(references.length === 1 ? 'image' : 'image[]', file, file.name || 'reference');
      if (editLayer) {
        const {type, file} = editLayer;
        if (!file || file.type !== 'image/png' || file.size === 0 || file.size >= 4 * 1024 * 1024
          || (type !== 'mask' && !(type === 'markup' && caps.modern))) {
          throw new Error(t('遮罩或标注图需为当前模型支持的 PNG，大小小于 4 MB。'));
        }
        body.set(type, file, file.name || type + '.png');
      }
    } else {
      throwIfAborted(signal);
      body = JSON.stringify(payload);
    }
  } else body = await geminiRequest(prompt, references, params, caps, signal);
  if (typeof body === 'string') headers['Content-Type'] = 'application/json';
  return {url, headers, body};
}

export async function generateImage({provider, model: requestedModel, aspect, prompt, options = {}, references = [], editLayer}, resources, authorization, {
  origin = location.origin, send = globalThis.fetch, signal, onPartial = () => {}, onImage = () => {}, onProgress = () => {},
  onRequestStart = () => {}, onResponse = () => {},
} = {}) {
  const {providers} = describeImageResources(resources, authorization, origin);
  const entry = providers[provider];
  if (!entry?.ready) throw new Error(t('请先在「设置」中配置此接口。'));
  const resource = resources[provider];
  const format = providerFormat(provider, resource);
  const model = requestedModel || entry.model;
  if (!entry.models.includes(model)) throw new Error(t('请从已验证的模型列表中选择。'));
  if (!prompt.trim()) throw new Error(t('请输入 1 到 16000 字符的提示词。'));
  const adapter = adapterIds.includes(provider) ? imageProviderAdapters[provider] : undefined;
  const caps = imageCapabilities(provider, format, model);
  const hasReferences = references.length > 0;
  const legacy = legacyImageOptions(format, aspect);
  const settings = prepareImageOptions(caps, {...legacy, ...options}, hasReferences);
  const finalPrompt = typeof adapter?.composePrompt === 'function'
    ? adapter.composePrompt(prompt, model, settings)
    : prompt;
  if (finalPrompt.length > 16000) throw new Error(t('请输入 1 到 16000 字符的提示词。'));
  const promptLimit = typeof adapter?.promptLimit === 'number'
    ? adapter.promptLimit
    : adapter?.promptLimit?.[model];
  if (promptLimit && [...finalPrompt].length > promptLimit) {
    throw new Error(t('提示词不得超过 {limit} 个字符。', {limit: promptLimit}));
  }
  validateReferenceImages(references, caps, {requireMinimum: true});
  const {n, partial_images, ...params} = settings;
  const streaming = Boolean(partial_images);
  const requestedCount = Number(n || 1);
  const requests = format === 'gemini' || streaming || adapter?.singleImageRequests ? requestedCount : 1;
  const legacyRequest = adapter ? null : await legacyImageRequest({
    provider, resource, authorization, format, model, prompt: finalPrompt, settings, caps, references, editLayer, origin, signal,
  });
  let referenceURLs;
  const referenceDataURLs = async (requestSignal = signal) => {
    if (referenceURLs) {
      throwIfAborted(requestSignal);
      return referenceURLs;
    }
    const dataURLs = [];
    for (const file of references) {
      throwIfAborted(requestSignal);
      dataURLs.push(`data:${file.type};base64,${await base64File(file, requestSignal)}`);
      throwIfAborted(requestSignal);
    }
    referenceURLs = dataURLs;
    return referenceURLs;
  };
  const rate = modelPrice(provider, model, resource.prices, {
    resolution: params.imageSize, aspectRatio: params.aspectRatio, quality: params.quality, referenceCount: references.length,
  });
  const extraCharges = Boolean(params.search || params.output_format === 'svg');
  const images = [];
  let nextImageIndex = 0;
  const responses = [];
  let warning;
  let warningStatus;
  let warningCode;
  let frameError;
  function recordImage(image, imageIndex) {
    const index = Number.isInteger(imageIndex) ? imageIndex : nextImageIndex;
    images.push({...image, index});
    onImage(image, index);
    nextImageIndex = Math.max(nextImageIndex, index + 1);
  }
  function recordResponse(result, imageCount, elapsed) {
    const details = format === 'gemini' ? geminiDetails(result) : {text: '', sources: []};
    const fragment = {
      model,
      metrics: {...summarizeImageUsage(result, format, rate, imageCount), extraCharges, elapsed},
      ...details,
    };
    responses.push(fragment);
    onResponse(fragment);
  }
  function receive(batch, result, firstImageIndex, elapsed) {
    recordResponse(result, batch.length, elapsed);
    const imageIndex = Number.isInteger(firstImageIndex) ? firstImageIndex : nextImageIndex;
    batch.forEach((image, offset) => recordImage(image, imageIndex + offset));
  }
  function recordWarning(error) {
    warning = error.message;
    warningStatus = error.status;
    warningCode = error.code;
  }
  for (let index = 0; index < requests; index++) {
    let request;
    let adapterTimeout;
    let adapterSignal;
    let responseRecorded = false;
    let lastResponseAt;
    try {
      onProgress(index + 1, requests, null);
      throwIfAborted(signal);
      lastResponseAt = performance.now();
      const firstImageIndex = nextImageIndex;
      onRequestStart(firstImageIndex, requests);
      const initialCount = images.length;
      if (adapter) {
        if (provider === 'dashscope' || provider === 'novelai') {
          adapterTimeout = createTimeoutSignal(generationTimeout);
          adapterSignal = combineAbortSignals([signal, adapterTimeout.signal]);
        }
        const requestSignal = adapterSignal?.signal ?? signal;
        const transport = providerTransport(adapter, send, requestSignal, generationTimeout);
        const downloadImage = async (url, networkError, providerURL) => (
          await linkedImage(url, origin, send, new URL(providerURL).origin, requestSignal, networkError)
        ).blob;
        const result = await adapter.generate({
          resource, model, prompt: finalPrompt, promptComposed: Boolean(adapter.composePrompt),
          options: settings, references, referenceDataURLs: () => referenceDataURLs(requestSignal),
          downloadImage, signal: requestSignal,
        }, transport);
        throwIfAborted(requestSignal);
        const slots = result.images.slice(0, adapter.singleImageRequests ? 1 : requestedCount);
        const batch = [];
        for (const [offset, value] of slots.entries()) {
          const image = await adapterImage(value);
          throwIfAborted(requestSignal);
          if (image) batch.push({image, offset});
        }
        recordResponse(record(result.response), batch.length, performance.now() - lastResponseAt);
        responseRecorded = true;
        for (const {image, offset} of batch) recordImage(image, firstImageIndex + offset);
        nextImageIndex = firstImageIndex + (adapter.singleImageRequests ? 1 : slots.length);
        onProgress(index + 1, requests, (index + 1) / requests);
        if (result.failure || !batch.length) {
          const failure = result.failure ? adapterError(result.failure) : missingImageError();
          if (!batch.length && !adapter.singleImageRequests) throw failure;
          if (!batch.length) frameError = failure;
          recordWarning(failure);
        }
        continue;
      }
      const {url, headers, body} = legacyRequest;
      const timeout = streaming ? streamingTimeout : generationTimeout;
      request = await outbound(url, {method: 'POST', headers, body}, send, timeout, signal);
      if (streaming && request.response.headers.get('content-type')?.includes('text/event-stream')) {
        await readStreamingImages(request, onPartial, (batch, result, imageIndex) => {
          const now = performance.now();
          receive(batch, result, imageIndex, now - lastResponseAt);
          lastResponseAt = now;
          responseRecorded = true;
        }, {
          imageIndex: firstImageIndex, requestIndex: index, requestCount: requests, partialCount: Number(partial_images), onProgress,
        });
      } else {
        const result = await readAPIJSON(request);
        const now = performance.now();
        recordResponse(result, countProviderImages(result, format), now - lastResponseAt);
        responseRecorded = true;
        const providerOrigin = new URL(url).origin;
        const slots = await extractImages(result, format, origin, send, params.output_format, providerOrigin, {
          signal,
          onImage: (image, imageIndex) => {
            recordImage(image, firstImageIndex + imageIndex);
          },
        });
        nextImageIndex = firstImageIndex + slots;
        onProgress(index + 1, requests, (index + 1) / requests);
      }
      if (images.length === initialCount) throw missingImageError();
    } catch (error) {
      if (!responseRecorded && Number.isFinite(lastResponseAt)) {
        const elapsed = performance.now() - lastResponseAt;
        const fragment = {model, metrics: {extraCharges, elapsed}, text: '', sources: []};
        responses.push(fragment);
        onResponse(fragment);
      }
      if (signal?.aborted) throwIfAborted(signal);
      if (adapterTimeout?.signal.aborted) throw new Error(t('连接接口超时。'), {cause: error});
      if (!images.length) throw error;
      recordWarning(error);
      break;
    } finally {
      adapterSignal?.dispose();
      adapterTimeout?.dispose();
      request?.dispose?.();
    }
  }
  if (!images.length) throw frameError || missingImageError();
  const summary = responses.reduce((result, response) => combineImageResponses(result, response), {});
  return {model, images, warning, warningStatus, warningCode, text: summary.text, sources: summary.sources,
    metrics: summary.metrics};
}
