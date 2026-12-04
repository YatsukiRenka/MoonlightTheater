import {t} from '../../ui/i18n.mjs';
import {throwIfAborted} from '../image-stream.mjs';

const authMessage = '接口未通过身份验证，请检查 API Key 或重新完成 Google 授权。';
const moderationMessage = '接口因内容安全规则拒绝了提示词或参考图片。请调整内容后重试。';
const networkMessage = '浏览器无法读取火山方舟的响应：密钥可能无效，或该接口不允许网页直接调用。可改用 OpenAI 兼容的中转服务。';

const baseURL = 'https://ark.cn-beijing.volces.com/api/v3';
const minimumPixels = 921_600;
const tierPixels = Object.freeze({
  '1K': 1024 * 1024,
  '2K': 2048 * 2048,
  '4K': 4096 * 4096,
});
const supportedRatios = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'];

function modelId(model) {
  return String(model || '').split('/').at(-1);
}

function isSeedream40(model) {
  return modelId(model).startsWith('doubao-seedream-4-0');
}

function isSeedream5(model) {
  const id = modelId(model);
  return id.startsWith('doubao-seedream-5-5') || id.startsWith('doubao-seedream-5-0');
}

function maximumPixels(model) {
  if (isSeedream40(model)) return 16_777_216;
  if (modelId(model).startsWith('doubao-seedream-5-5')) return 8_294_400;
  return 4_624_220;
}

export function seedreamDimensions(model, aspectRatio, tier) {
  const targetPixels = tierPixels[tier];
  if (!targetPixels) throw new RangeError('Unsupported Seedream size tier.');
  if (tier === '4K' && !isSeedream40(model)) throw new RangeError('Seedream 4K is available on the 4.0 model only.');
  const ratioText = aspectRatio || '1:1';
  if (!supportedRatios.includes(ratioText)) throw new RangeError('Unsupported Seedream aspect ratio.');
  const [widthRatio, heightRatio] = ratioText.split(':').map(Number);
  const area = Math.min(targetPixels, maximumPixels(model));
  const ratio = widthRatio / heightRatio;
  const width = Math.floor(Math.sqrt(area * ratio) / 8) * 8;
  const height = Math.floor(Math.sqrt(area / ratio) / 8) * 8;
  if (width * height < minimumPixels) throw new RangeError('Seedream output size is below its minimum pixel count.');
  return {width, height};
}

function parseImages(response) {
  const entries = Array.isArray(response?.data) ? response.data : [];
  return entries.map(entry => typeof entry?.b64_json === 'string' ? entry.b64_json : null);
}

function failedEntry(response) {
  const entries = Array.isArray(response?.data) ? response.data : [];
  return entries.find(entry => entry?.error)?.error;
}

export const seedreamImageProvider = {
  identityFields: ['key'],
  resourceName: '火山方舟',
  label: '火山方舟 Seedream（实验性）',
  networkError: networkMessage,
  singleImageRequests: true,

  capabilities(_model, id) {
    const seedream40 = /^doubao-seedream-4-0(?:$|-)/.test(id);
    const seedream5 = /^doubao-seedream-5-(?:5|0)(?:$|-)/.test(id);
    return {
      seedream40, seedream5, supportsMask: false,
      outputFormatField: 'outputFormat',
      ratios: [...supportedRatios],
      imageSizes: seedream40 ? ['1K', '2K', '4K'] : ['1K', '2K'],
      maxReferences: seedream40 ? 14 : 10,
      maxReferenceBytes: 10_000_000,
      maxTotalBytes: (seedream40 ? 14 : 10) * 10_000_000,
      referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    };
  },

  optionFields(caps, {fields, choice, auto, numbers}) {
    return [
      fields('aspectRatio', t('画幅'), caps.ratios.map(value => choice(value, value))),
      fields('imageSize', t('分辨率'), caps.imageSizes.map(value => choice(value, t(value)))),
      fields('n', t('图片数量'), numbers(1, 4)),
      ...(caps.seedream5 ? [fields(caps.outputFormatField, t('输出格式'), [
        auto, choice('png', 'PNG'), choice('jpeg', 'JPEG'),
      ])] : []),
    ];
  },

  generationURL() {
    return baseURL + '/images/generations';
  },

  error(response, status) {
    const details = response?.error ?? response;
    const code = details?.code;
    const message = typeof details?.message === 'string' ? details.message : '';
    const text = String(code || '') + ' ' + message;
    if (/sensitive|moderation|content[_-]?policy/i.test(text)) {
      return {code, messageKey: moderationMessage};
    }
    if (/authentication|unauthorized|invalid.*key/i.test(String(code || '') + ' ' + message)) {
      return {status: 401, code, messageKey: authMessage};
    }
    if (status >= 400 || code) return {status: status >= 400 ? status : 400, code};
    return undefined;
  },

  async generate({resource, model, prompt, options = {}, references = [], referenceDataURLs, signal}, request) {
    const dataURLs = references.length ? await referenceDataURLs() : [];
    const {width, height} = seedreamDimensions(model, options.aspectRatio, options.imageSize || '1K');
    const requestBody = {
      model: model || resource.model,
      prompt,
      size: width + 'x' + height,
      response_format: 'b64_json',
      watermark: false,
    };
    if (dataURLs.length === 1) requestBody.image = dataURLs[0];
    if (dataURLs.length > 1) requestBody.image = dataURLs;
    if (isSeedream5(model) && ['png', 'jpeg'].includes(options.outputFormat)) {
      requestBody.output_format = options.outputFormat;
    }
    throwIfAborted(signal);
    const response = await request({
      url: this.generationURL(resource),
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

    const failureDetails = failedEntry(response);
    const failure = failureDetails ? this.error({error: failureDetails}, 200) ?? {
      status: 400,
      code: failureDetails.code,
    } : undefined;
    return {images: parseImages(response), response, ...(failure && {failure})};
  },
};
