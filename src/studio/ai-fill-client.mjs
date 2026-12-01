import {designResourceFormat, designResourceRequestURL, fetchDesignResourceModels, readDesignAPIResources} from '../images/api-resources.mjs';
import {nativeEntries, localizedText, rowsFor} from '../engine/engine.mjs';
import {requestImageResourceJSON} from '../images/image-client.mjs';
import {isSafeHistoryImage} from '../images/image-file.mjs';
import {imageEndpointIdentity, sameImageEndpoint} from '../images/image-jobs.mjs';
import {throwIfAborted} from '../images/image-stream.mjs';
import {t} from '../ui/i18n.mjs';

const allowedPictureTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const modelCache = new Map();
export const AI_FILL_RESOURCE_CHANGED = 'ai-fill-resource-changed';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];

const AI_FILL_SYSTEM_INSTRUCTION = [
  '你要为一位动画角色填写角色设定表，每一行描述一件事。',
  '当某个条目吻合时，填写它的 id，并把自定义文本留空。',
  '当没有条目吻合，或条目只描述了角色的一部分（例如两个发饰，或列表中没有的服装）时，留空 id，并用最多 12 个汉字写出该行内容。zh、en、ja 三种语言的意思必须相同。',
  '配色行先选择三种颜色最接近的现有方案。只有没有接近方案时，才写自定义文本，并将 A、B、C 替换为颜色名称，各用一种语言写成完整句子，分别表达“服装以A为主，B为辅，少量C点缀”“The outfit is mainly A, with B as a secondary colour and a little C as an accent”“服装はAを主役に、Bを添え、Cを少量アクセントにする”。这些句子不受 12 个汉字的限制。',
  '含〔配色主色〕、〔配色辅色〕或〔配色点缀色〕的条目使用本次回答所选配色的对应颜色。只有图片中看到或描述中提到的颜色与该配色的对应颜色一致时，才填写该条目的 id；否则留空 id，用自定义文本写出实际颜色，例如“刘海有一缕粉色挑染”。',
  '每行只写该行自己的内容，不要写属于其他行的内容。',
  '图片中看不见且描述中没有提到的内容全部留空，不要猜。图片裁切时，发长选择可见部分支持的最接近条目。',
  '发色和瞳色始终用自定义文本，并写成以“色”结尾的纯颜色名称。',
  '描述与图片不一致时，以描述为准。',
  '按给定的 JSON Schema 为目录中的每一行返回对象。',
].join('\n');

function imageClientResource(saved) {
  if (!saved.provider.startsWith('custom-')) return saved;
  return {
    ...saved,
    provider: 'custom',
    config: {...saved.config, format: designResourceFormat(saved.provider)},
  };
}

export function aiFillResources({storage = globalThis.localStorage} = {}) {
  return readDesignAPIResources(storage).map(saved => ({
    id: saved.id,
    provider: saved.provider,
    name: saved.name,
    format: designResourceFormat(saved.provider),
    model: saved.config.model || '',
    endpointIdentity: imageEndpointIdentity(imageClientResource(saved)),
    key: saved.config.key || '',
  }));
}

function resourceChangedError() {
  return Object.assign(new Error(t('所选接口配置已更改，请重新提交。')), {code: AI_FILL_RESOURCE_CHANGED});
}

function savedResource(resourceId, storage, expectedIdentity) {
  const saved = readDesignAPIResources(storage).find(resource => resource.id === resourceId);
  if (!saved) {
    if (expectedIdentity) throw resourceChangedError();
    throw new Error(t('所选接口已不存在或已不支持 AI 填写，请重新选择。'));
  }
  const compatible = imageClientResource(saved);
  if (expectedIdentity && (
    expectedIdentity.id !== saved.id
    || !sameImageEndpoint(expectedIdentity.endpointIdentity, compatible)
    || expectedIdentity.key !== (saved.config.key || '')
    || expectedIdentity.model !== (saved.config.model || '')
  )) throw resourceChangedError();
  return saved;
}

function modelCacheKey(saved) {
  const {id, provider, config} = saved;
  let keyHash = 2166136261;
  for (let index = 0; index < (config.key || '').length; index++) {
    keyHash = Math.imul(keyHash ^ config.key.charCodeAt(index), 16777619);
  }
  return [id, provider, config.format || '', config.url || '', config.modelsURL || '',
    config.key?.length || 0, keyHash >>> 0].join('\n');
}

export async function aiFillModels(resourceId, {
  storage = globalThis.localStorage,
  origin = globalThis.location?.origin,
  send = globalThis.fetch,
  signal,
} = {}) {
  throwIfAborted(signal);
  const saved = savedResource(resourceId, storage);
  const key = modelCacheKey(saved);
  const cached = modelCache.get(key);
  if (cached) return [...cached];

  const models = await fetchDesignResourceModels(saved, {origin, send, signal});
  throwIfAborted(signal);
  modelCache.set(key, models);
  return [...models];
}

export function clearAIFillModelCache() {
  modelCache.clear();
}

function outputSchema(profile, rows) {
  const properties = {};
  for (const row of rows) {
    const entries = row.kind === 'color' ? [] : list(nativeEntries(profile, row.id));
    const ids = [...new Set(entries.map(entry => entry?.id).filter(id => typeof id === 'string'))];
    Object.defineProperty(properties, row.id, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: {
        type: 'object',
        properties: {
          id: {type: 'string', enum: ['', ...ids]},
          zh: {type: 'string'},
          en: {type: 'string'},
          ja: {type: 'string'},
        },
        required: ['id', 'zh', 'en', 'ja'],
        additionalProperties: false,
      },
    });
  }
  return {type: 'object', properties, required: rows.map(row => row.id), additionalProperties: false};
}

function geminiSchema(schema) {
  const result = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties') continue;
    if (key === 'type' && typeof value === 'string') result.type = value.toUpperCase();
    else if (key === 'properties' && isRecord(value)) {
      result.properties = Object.fromEntries(Object.entries(value).map(([id, child]) => [id, geminiSchema(child)]));
    } else result[key] = value;
  }
  return result;
}

const palettePlaceholderMarks = {main: '〔配色主色〕', sub: '〔配色辅色〕', accent: '〔配色点缀色〕'};

function catalogueEntryText(profile, text) {
  if (!profile.placeholders) return text;
  return text.replace(/\{(main|sub|accent)\}/g, (token, role) =>
    Object.hasOwn(profile.placeholders, role) ? palettePlaceholderMarks[role] : token);
}

function catalogueRow(profile, row, rows) {
  const label = localizedText(row.label, 'zh');
  if (row.kind === 'color') return `${row.id}（${label}）：使用自定义颜色名称。`;

  const entries = list(nativeEntries(profile, row.id));
  if (row.kind === 'palette') {
    const fallbackRows = rows.filter(candidate => candidate.kind === 'color' && candidate.source === row.id);
    const palettes = entries.map(entry => {
      const colorNames = ['main', 'sub', 'accent'].map(role => {
        const value = entry.colors?.[role];
        if (typeof value === 'string') return value;
        if (typeof value?.zh === 'string') return value.zh;
        const colorRow = fallbackRows.find(candidate => candidate.collection === role || candidate.id === role);
        return colorRow && nativeEntries(profile, colorRow.id, {[row.id]: entry.id})?.[0]?.zh || '';
      }).filter(Boolean);
      const text = colorNames.length ? colorNames.join(' / ') : entry.zh || '';
      return `${entry.id} = ${catalogueEntryText(profile, text)}`;
    });
    return `${row.id}（${label}）：\n${palettes.map(value => `  ${value}`).join('\n')}`;
  }
  const lines = entries.map(entry => `  ${entry.id} = ${catalogueEntryText(profile, entry.zh || '')}`);
  return `${row.id}（${label}）：\n${lines.join('\n')}`;
}

export function buildAIFillDefinition(profile) {
  const rows = rowsFor(profile).filter(row => !row.defaultSetting && row.aiFill !== false);
  const schema = outputSchema(profile, rows);
  const catalogue = rows.map(row => catalogueRow(profile, row, rows)).join('\n');
  return Object.freeze({rows, schema, geminiSchema: geminiSchema(schema), catalogue,
    instruction: `${AI_FILL_SYSTEM_INSTRUCTION}\n\n设定库目录：\n${catalogue}`});
}

function imageDataURL(image) {
  if (typeof image?.dataUrl === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image.dataUrl)) {
    return image.dataUrl;
  }
  return '';
}

export function validateAIFillFile(file) {
  if (!(file instanceof Blob) || !allowedPictureTypes.has(file.type) || !file.size) {
    throw new Error(t('请选择有效的 PNG、JPEG 或 WebP 图片。'));
  }
  return file;
}

export function validateAIFillInput({image, description = ''} = {}) {
  const preparedImage = Boolean(imageDataURL(image));
  const selectedFile = image instanceof Blob && allowedPictureTypes.has(image.type) && Boolean(image.size);
  const hasImage = preparedImage || selectedFile;
  const hasDescription = typeof description === 'string' && Boolean(description.trim());
  if (image && !hasImage) throw new Error(t('请选择有效的 PNG、JPEG 或 WebP 图片。'));
  if (!hasImage && !hasDescription) throw new Error(t('至少选择一张图片或填写简短描述。'));
  return {hasImage, description: hasDescription ? description.trim() : ''};
}

function userText(description) {
  return `角色描述：${description || '未提供'}\n请根据角色描述和可见图片填写设定表。`;
}

export function buildAIFillRequest({provider, resource, model, definition, description = '', image,
  origin = globalThis.location?.origin} = {}) {
  const input = validateAIFillInput({image, description});
  if (image && !imageDataURL(image)) throw new TypeError('AI fill image must be prepared before request');
  if (typeof model !== 'string' || !model.trim()) throw new Error(t('请先选择助手模型或输入模型 ID。'));
  const text = userText(input.description);
  const imageUrl = imageDataURL(image);
  const format = designResourceFormat(provider);
  const protocol = format === 'gemini' ? 'gemini' : provider === 'openai' ? 'responses' : 'chat-completions';
  const schema = definition?.schema;
  if (!schema || typeof definition.instruction !== 'string') throw new TypeError('AI fill definition is required');

  let body;
  if (protocol === 'responses') {
    const content = [{type: 'input_text', text}];
    if (imageUrl) content.push({type: 'input_image', image_url: imageUrl});
    body = {
      model: model.trim(),
      input: [
        {role: 'system', content: definition.instruction},
        {role: 'user', content},
      ],
      text: {format: {type: 'json_schema', name: 'character_sheet', strict: true, schema}},
    };
  } else if (protocol === 'chat-completions') {
    const content = [{type: 'text', text}];
    if (imageUrl) content.push({type: 'image_url', image_url: {url: imageUrl}});
    body = {
      model: model.trim(),
      messages: [
        {role: 'system', content: definition.instruction},
        {role: 'user', content},
      ],
      response_format: {type: 'json_schema', json_schema: {name: 'character_sheet', strict: true, schema}},
    };
  } else {
    const parts = [{text}];
    if (imageUrl) parts.push({inlineData: {mimeType: 'image/jpeg', data: imageUrl.slice(imageUrl.indexOf(',') + 1)}});
    body = {
      contents: [{role: 'user', parts}],
      systemInstruction: {parts: [{text: definition.instruction}]},
      generationConfig: {responseMimeType: 'application/json', responseSchema: definition.geminiSchema},
    };
  }
  return {protocol, url: designResourceRequestURL({provider, config: resource}, model.trim(), origin), body};
}

function providerResponseError(protocol, response) {
  let refused = false;
  let unfinished = false;
  if (protocol === 'responses') {
    refused = list(response?.output).some(item => list(item?.content).some(part => part?.type === 'refusal'));
    unfinished = response?.status === 'incomplete';
  } else if (protocol === 'chat-completions') {
    const choice = list(response?.choices)[0];
    refused = Boolean(choice?.message?.refusal);
    unfinished = Boolean(choice && choice.finish_reason !== 'stop');
  } else {
    const candidate = list(response?.candidates)[0];
    const blockReason = response?.promptFeedback?.blockReason;
    refused = Boolean(blockReason && !String(blockReason).endsWith('_UNSPECIFIED'));
    unfinished = Boolean(candidate && candidate.finishReason !== 'STOP');
  }

  if (refused) return Object.assign(new Error(t('模型拒绝了这次请求。')), {code: 'ai-fill-refused'});
  if (unfinished) return Object.assign(new Error(t('回答被截断，请重试或改用其他模型。')), {code: 'ai-fill-incomplete'});
  return null;
}

function responseText(protocol, response) {
  if (protocol === 'responses') {
    return list(response.output).flatMap(item => list(item?.content))
      .filter(item => item?.type === 'output_text' && typeof item.text === 'string')
      .map(item => item.text).join('');
  }
  if (protocol === 'chat-completions') {
    return typeof response.choices?.[0]?.message?.content === 'string' ? response.choices[0].message.content : '';
  }
  return list(response.candidates?.[0]?.content?.parts)
    .filter(part => typeof part?.text === 'string').map(part => part.text).join('');
}

function invalidResponse() {
  return new Error(t('AI 填写返回了与设定库不匹配的内容，请重试。'));
}

export function parseAIFillResponse(protocol, response, definition) {
  const providerError = providerResponseError(protocol, response);
  if (providerError) throw providerError;
  let answer;
  try { answer = JSON.parse(responseText(protocol, response)); }
  catch { throw new Error(t('接口返回的内容不是有效 JSON。')); }
  if (!isRecord(answer)) throw invalidResponse();
  const rowIds = definition.rows.map(row => row.id);
  if (Object.keys(answer).length !== rowIds.length || rowIds.some(id => !Object.hasOwn(answer, id))) {
    throw invalidResponse();
  }
  const result = {};
  for (const row of definition.rows) {
    const item = answer[row.id];
    if (!isRecord(item) || Object.keys(item).length !== 4
      || !['id', 'zh', 'en', 'ja'].every(key => typeof item[key] === 'string')) throw invalidResponse();
    const allowed = definition.schema.properties[row.id].properties.id.enum;
    if (!allowed.includes(item.id)) throw invalidResponse();
    Object.defineProperty(result, row.id, {
      value: {id: item.id, zh: item.zh, en: item.en, ja: item.ja},
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export async function requestAIFill({
  resourceId, model, profile, description = '', image, signal, expectedResourceIdentity,
}, {
  storage = globalThis.localStorage,
  origin = globalThis.location?.origin,
  send = globalThis.fetch,
} = {}) {
  const input = validateAIFillInput({image, description});
  throwIfAborted(signal);
  const saved = savedResource(resourceId, storage, expectedResourceIdentity);
  const compatible = imageClientResource(saved);
  const definition = buildAIFillDefinition(profile);
  const request = buildAIFillRequest({
    provider: saved.provider,
    resource: saved.config,
    model,
    definition,
    description: input.description,
    image,
    origin,
  });
  if (!request.url) throw new Error(t('所选接口已不存在或已不支持 AI 填写，请重新选择。'));
  try {
    const response = await requestImageResourceJSON(request.url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify(request.body),
    }, {provider: compatible.provider, resource: compatible.config, send, signal});
    return parseAIFillResponse(request.protocol, response, definition);
  } catch (error) {
    if (input.hasImage && error.status === 400) {
      throw Object.assign(new Error(t('这个模型可能不接受图片，请换一个助手模型，或只用文字描述。'), {cause: error}), {status: 400});
    }
    throw error;
  }
}

function awaitWithAbort(promise, signal) {
  if (!signal) return promise;
  throwIfAborted(signal);
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      try { throwIfAborted(signal); } catch (error) { reject(error); }
    };
    signal.addEventListener('abort', onAbort, {once: true});
  });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

function encodeJPEG(canvas, quality) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(t('浏览器无法生成 JPEG 图片。'))), 'image/jpeg', quality);
    } catch (error) { reject(error); }
  });
}

function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export async function prepareAIFillImage(file, {signal} = {}) {
  throwIfAborted(signal);
  validateAIFillFile(file);
  if (!file.size || !await isSafeHistoryImage(file)) throw new Error(t('请选择有效的 PNG、JPEG 或 WebP 图片。'));

  const image = new Image();
  const url = URL.createObjectURL(file);
  let canvas;
  try {
    image.decoding = 'async';
    image.src = url;
    try { await awaitWithAbort(image.decode(), signal); }
    catch (error) {
      throwIfAborted(signal);
      throw new Error(t('请选择有效的 PNG、JPEG 或 WebP 图片。'), {cause: error});
    }
    throwIfAborted(signal);
    if (!image.naturalWidth || !image.naturalHeight) throw new Error(t('无法读取历史图片的尺寸。'));

    const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', {alpha: false});
    if (!context) throw new Error(t('浏览器无法处理这张图片。'));
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    const blob = await awaitWithAbort(encodeJPEG(canvas, 0.85), signal);
    throwIfAborted(signal);
    if (blob.type !== 'image/jpeg' || !blob.size) throw new Error(t('浏览器无法生成 JPEG 图片。'));
    const dataUrl = `data:image/jpeg;base64,${base64(await blob.arrayBuffer())}`;
    return {original: file, blob, dataUrl};
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
