import {t} from '../../ui/i18n.mjs';
import {throwIfAborted} from '../image-stream.mjs';

const authMessage = '接口未通过身份验证，请检查 API Key 或重新完成 Google 授权。';
const moderationMessage = '接口因内容安全规则拒绝了提示词或参考图片。请调整内容后重试。';
const baseURL = 'https://api.x.ai/v1';

function isImagine20(model) {
  return String(model || '').split('/').at(-1).startsWith('grok-imagine-image-2.0');
}

function imageModelIds(response) {
  const entries = Array.isArray(response) ? response : Array.isArray(response?.data) ? response.data : [];
  return [...new Set(entries
    .map(model => typeof model?.id === 'string' ? model.id : '')
    .filter(id => /^grok-imagine-image/.test(id)))];
}

function referenceInputs(dataURLs) {
  return dataURLs.map(url => ({url, type: 'image_url'}));
}

function failureFromItem(item) {
  if (!item?.error) return undefined;
  return xaiImageProvider.error({error: item.error}, 200);
}

export const xaiImageProvider = {
  identityFields: ['key'],
  resourceName: 'xAI',
  label: 'xAI（Grok）',

  capabilities(model) {
    const imagine20 = isImagine20(model);
    return {
      imagine20, supportsMask: false,
      ratios: [
        '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3',
        '2:1', '1:2', '19.5:9', '9:19.5', '20:9', '9:20',
        ...(imagine20 ? ['21:9', '5:2'] : []),
      ],
      maxReferences: imagine20 ? 5 : 1,
      maxReferenceBytes: 49 * 1024 * 1024,
      maxTotalBytes: 96 * 1024 * 1024,
      referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    };
  },

  optionFields(caps, {fields, choice, auto, numbers}) {
    return [
      fields('aspectRatio', t('画幅'), [auto, ...caps.ratios.map(value => choice(value, value))]),
      fields('imageSize', t('分辨率'), [choice('1k', t('1K')), choice('2k', t('2K'))]),
      ...(caps.imagine20 ? [fields('quality', t('画质'), [
        choice('auto', t('自动')), choice('low', t('低')), choice('medium', t('中')),
      ])] : []),
      fields('n', t('图片数量'), numbers(1, 10)),
    ];
  },

  modelListURL() {
    return baseURL + '/models';
  },

  generationURL(_resource, hasReferences = false) {
    return baseURL + '/images/' + (hasReferences ? 'edits' : 'generations');
  },

  async verify({resource}, request) {
    const response = await request({
      url: this.modelListURL(resource),
      init: {method: 'GET', headers: {Authorization: 'Bearer ' + resource.key}},
    });
    return imageModelIds(response);
  },

  error(response, status) {
    const details = response?.error;
    const message = typeof details === 'string' ? details : details?.message;
    const code = response?.code ?? details?.code;
    const text = String(code || '') + ' ' + String(message || '');
    if (/sensitive|moderation|content[_-]?policy/i.test(text)) {
      return {code: code ?? status, messageKey: moderationMessage};
    }
    if (/incorrect api key|invalid api key|unauthorized/i.test(text)) return {status: 401, code: code ?? status};
    return undefined;
  },

  async generate({resource, model, prompt, options = {}, references = [], referenceDataURLs, signal}, request) {
    const dataURLs = references.length ? await referenceDataURLs() : [];
    const requestBody = {
      model,
      prompt,
      n: Number(options.n || 1),
      aspect_ratio: options.aspectRatio || 'auto',
      resolution: String(options.imageSize || '1k').toLowerCase(),
      response_format: 'b64_json',
    };
    if (isImagine20(model)) requestBody.quality = options.quality || 'auto';
    if (dataURLs.length === 1) requestBody.image = referenceInputs(dataURLs)[0];
    if (dataURLs.length > 1) requestBody.images = referenceInputs(dataURLs);
    throwIfAborted(signal);
    const response = await request({
      url: this.generationURL(resource, dataURLs.length > 0),
      init: {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + resource.key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal,
      },
    });
    const entries = Array.isArray(response?.data) ? response.data : [];
    const images = entries.map(entry => typeof entry?.b64_json === 'string' ? entry.b64_json : null);
    const failure = entries.map(failureFromItem).find(Boolean);
    return {images, response, ...(failure && {failure})};
  },
};
