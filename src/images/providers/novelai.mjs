import {readNovelAIImages} from './novelai-response.mjs';
import {t} from '../../ui/i18n.mjs';
import {throwIfAborted} from '../image-stream.mjs';

const baseURL = 'https://image.novelai.net';
export const novelaiMaximumReferenceBytes = 10_000_000;
const pngDataURLPrefix = 'data:image/png;base64,';
const authMessage = 'NovelAI API 令牌无效，请检查账户中的持久 API 令牌。';
const anlasMessage = 'Anlas 不足，或当前账户未开通 NovelAI 订阅。';
const busyMessage = 'NovelAI 正在处理另一项生图任务，请等待其完成后重试。';
const referenceMessage = 'NovelAI 参考图需为 JPG、PNG 或 WebP，且不得超过 10 MB。';
const imageDataMessage = 'NovelAI 返回的图片数据无效或过大。';

export const novelaiModels = Object.freeze([
  'nai-diffusion-4-5-full',
  'nai-diffusion-4-5-curated',
  'nai-diffusion-5-full',
  'nai-diffusion-5-full-medium',
  'nai-diffusion-5-curated',
]);

export const novelaiSizes = Object.freeze([
  '832x1216',
  '1216x832',
  '1024x1024',
  '1024x1536',
  '1536x1024',
  '1472x1472',
  '1088x1920',
  '1920x1088',
]);

const freeSizes = Object.freeze([
  '832x1216',
  '1216x832',
  '1024x1024',
]);

export const novelaiAnlasSizes = Object.freeze(
  novelaiSizes.filter(size => !freeSizes.includes(size)),
);

export const novelaiSamplers = Object.freeze([
  'k_dpmpp_2m',
  'k_euler_ancestral',
  'k_euler',
  'k_dpm_2',
  'k_dpmpp_2s_ancestral',
  'k_dpmpp_sde',
  'k_dpm_fast',
  'ddim',
  'k_dpmpp_2m_sde',
]);

const negativePresets = Object.freeze({
  v45Full: Object.freeze({
    heavy: 'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
    light: 'nsfw, lowres, artistic error, scan artifacts, worst quality, bad quality, jpeg artifacts, multiple views, very displeasing, too many watermarks, negative space, blank page',
    furry: 'nsfw, {worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic',
    human: 'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
    none: '',
  }),
  v45Curated: Object.freeze({
    heavy: 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page',
    light: 'blurry, lowres, upscaled, artistic error, scan artifacts, jpeg artifacts, logo, too many watermarks, negative space, blank page',
    human: 'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, bad anatomy, bad hands, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, @_@, mismatched pupils, glowing eyes, negative space, blank page',
    none: '',
  }),
  v5: Object.freeze({
    heavy: 'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
    light: 'nsfw, lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
    furry: 'nsfw, {worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic',
    human: 'nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
    none: '',
  }),
});

let imageCacheHmacKeyPromise;

function modelId(model) {
  return String(model || '').split('/').at(-1);
}

function isV5Model(model) {
  return modelId(model).startsWith('nai-diffusion-5-');
}

function isV5MediumModel(model) {
  return modelId(model) === 'nai-diffusion-5-full-medium';
}

function isFullModel(model) {
  return modelId(model).includes('-full');
}

export function novelaiUndesiredContentPresets(model) {
  if (isV5Model(model) || isFullModel(model)) {
    return ['heavy', 'light', 'furry', 'human', 'none'];
  }
  return ['heavy', 'light', 'human', 'none'];
}

export function novelaiModelDefaults(model) {
  const common = {
    size: novelaiSizes[0],
    scale: isV5Model(model) ? 7 : 5,
    steps: isV5MediumModel(model) ? 14 : 28,
    sampler: 'k_euler_ancestral',
    strength: 0.7,
  };

  if (isV5Model(model)) {
    return {
      ...common,
      ucPresetId: 'heavy',
      qualityPresetId: 'standard',
    };
  }

  return {
    ...common,
    ucPreset: 0,
    qualityToggle: true,
  };
}

function fail(messageKey, cause) {
  const error = new Error(t(messageKey));
  error.messageKey = messageKey;
  if (cause) error.cause = cause;
  return error;
}

function integerOption(options, key, defaultValue, minimum, maximum) {
  const value = Number(options[key] ?? defaultValue);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`NovelAI ${key} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function scaleOption(options, model) {
  const value = Number(options.scale ?? novelaiModelDefaults(model).scale);
  if (!Number.isFinite(value) || value < 0 || value > 10) {
    throw new RangeError('NovelAI scale must be from 0 to 10.');
  }
  return value;
}

function imageDimensions(options) {
  const size = String(options.size || '832x1216');
  if (!novelaiSizes.includes(size)) throw new RangeError('Unsupported NovelAI image size.');
  const [width, height] = size.split('x').map(Number);
  return {width, height};
}

function samplerOption(options) {
  const sampler = String(options.sampler || 'k_euler_ancestral');
  if (!novelaiSamplers.includes(sampler)) throw new RangeError('Unsupported NovelAI sampler.');
  return sampler;
}

function categoryIndex(model, value) {
  const presets = novelaiUndesiredContentPresets(model);
  if (Number.isInteger(value)) return value;
  const text = String(value ?? '0');
  if (/^\d+$/.test(text)) return Number(text);
  return presets.indexOf(text);
}

function selectedPreset(model, options) {
  const defaults = novelaiModelDefaults(model);
  if (isV5Model(model)) {
    const value = isV5MediumModel(model)
      ? defaults.ucPresetId
      : options.ucPresetId ?? options.ucPreset ?? defaults.ucPresetId;
    const text = String(value);
    const presets = novelaiUndesiredContentPresets(model);
    const category = /^\d+$/.test(text) ? presets[Number(text)] : text;
    if (!presets.includes(category)) throw new RangeError('Unsupported NovelAI negative prompt preset.');
    return {ucPresetId: category};
  }

  const index = categoryIndex(model, options.ucPreset ?? defaults.ucPreset);
  if (!Number.isInteger(index) || index < 0 || index >= novelaiUndesiredContentPresets(model).length) {
    throw new RangeError('Unsupported NovelAI negative prompt preset.');
  }
  return {ucPreset: index};
}

function selectedPresetCategory(model, options) {
  const presets = novelaiUndesiredContentPresets(model);
  if (isV5Model(model)) return selectedPreset(model, options).ucPresetId;
  return presets[selectedPreset(model, options).ucPreset];
}

function negativePrompt(model, options, prompt) {
  const category = selectedPresetCategory(model, options);
  const presetGroup = isV5Model(model) ? negativePresets.v5
    : isFullModel(model) ? negativePresets.v45Full
      : negativePresets.v45Curated;
  const tokens = (presetGroup[category] || '').split(',');
  const selectedTokens = String(prompt).includes('nsfw')
    ? tokens.filter(token => token.trim() !== 'nsfw')
    : tokens;
  return selectedTokens.join(',').trim();
}

function qualityParameters(model, options) {
  if (isV5Model(model)) {
    const qualityPresetId = options.qualityPresetId
      ?? (options.qualityToggle === undefined
        ? 'standard'
        : options.qualityToggle === true || options.qualityToggle === 'true' ? 'standard' : 'none');
    if (!['standard', 'light', 'none'].includes(qualityPresetId)) {
      throw new RangeError('Unsupported NovelAI quality preset.');
    }
    return {qualityPresetId};
  }

  const value = options.qualityToggle;
  const qualityToggle = value === undefined
    ? true
    : value === true || value === 'true';
  return {qualityToggle};
}

function qualitySuffix(model, options) {
  if (isV5Model(model)) {
    const quality = qualityParameters(model, options).qualityPresetId;
    if (quality === 'none' || options.qualityToggle === false || options.qualityToggle === 'false') return '';
    if (quality === 'light') return ', very aesthetic, amazing quality, no text';
    return ', very aesthetic, masterpiece, no text';
  }

  if (!qualityParameters(model, options).qualityToggle) return '';
  if (isFullModel(model)) return ', location, very aesthetic, masterpiece, no text';
  return ', location, masterpiece, no text, -0.8::feet::, rating:general';
}

function hasQualitySuffix(prompt, suffix) {
  let base = prompt.split('|')[0].split(' Text:')[0].split(', teXt:')[0];
  base = base.replace(/:[\d.]+$/, '').replace(/\.+$/, '');
  return Boolean(suffix) && base.endsWith(suffix);
}

function applyQualitySuffix(prompt, suffix) {
  if (!suffix || hasQualitySuffix(prompt, suffix)) return prompt;
  const parts = prompt.split('|');
  const textParts = parts[0].split(' Text:');
  parts[0] = textParts.length > 1
    ? textParts[0] + suffix + '. Text:' + textParts.slice(1).join(' Text:')
    : parts[0] + suffix;
  return parts.join('|');
}

function composeNovelAIPrompt(prompt, model, options = {}) {
  return applyQualitySuffix(String(prompt || ''), qualitySuffix(model, options));
}

function randomUint32() {
  const values = new Uint32Array(1);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(values);
  else values[0] = Math.floor(Math.random() * 0xffff_fff8) + 1;
  return values[0] % 0xffff_fff8 + 1;
}

function parseImageDataURL(dataURL) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z\d+/]+={0,2})$/i.exec(String(dataURL));
  if (!match) throw fail(referenceMessage);
  const mimeType = match[1].toLowerCase();
  const base64 = match[2];
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const byteLength = Math.floor(base64.length * 3 / 4) - padding;
  if (byteLength > novelaiMaximumReferenceBytes) throw fail(referenceMessage);

  let binary;
  try {
    binary = atob(base64);
  } catch (cause) {
    throw fail(referenceMessage, cause);
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return {mimeType, base64, blob: new Blob([bytes], {type: mimeType})};
}

async function decodeBitmap(blob) {
  if (typeof globalThis.createImageBitmap === 'function') return globalThis.createImageBitmap(blob);
  if (typeof globalThis.Image !== 'function' || !globalThis.URL?.createObjectURL) {
    throw new Error('Browser cannot decode this reference image.');
  }

  const objectURL = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Browser cannot decode this reference image.'));
      image.src = objectURL;
    });
  } finally {
    URL.revokeObjectURL(objectURL);
  }
}

async function canvasBlob(canvas) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({type: 'image/png'});
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Browser could not encode the reference as PNG.'));
    }, 'image/png');
  });
}

async function pngReference(dataURL, width, height) {
  const source = parseImageDataURL(dataURL);

  let bitmap;
  try {
    bitmap = await decodeBitmap(source.blob);
    if (source.mimeType === 'image/png' && bitmap.width === width && bitmap.height === height) {
      return source.blob;
    }
    let canvas;
    if (typeof globalThis.OffscreenCanvas === 'function') {
      canvas = new OffscreenCanvas(width, height);
    } else if (globalThis.document?.createElement) {
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
    } else {
      throw new Error('Browser cannot convert this reference image to PNG.');
    }

    const context = canvas.getContext('2d');
    if (!context) throw new Error('Browser cannot convert this reference image to PNG.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvasBlob(canvas);
    if (blob.type !== 'image/png') throw new Error('Browser did not return a PNG reference image.');
    if (blob.size > novelaiMaximumReferenceBytes) throw fail(referenceMessage);
    return blob;
  } catch (cause) {
    if (cause?.messageKey === referenceMessage) throw cause;
    throw fail(referenceMessage, cause);
  } finally {
    bitmap?.close?.();
  }
}

function dataURLFromPngBlob(blob) {
  return blob.arrayBuffer().then(buffer => {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    for (let start = 0; start < bytes.length; start += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
    }
    return pngDataURLPrefix + btoa(binary);
  });
}

function imageCacheHmacKey() {
  if (!imageCacheHmacKeyPromise) {
    const crypto = globalThis.crypto;
    if (!crypto?.subtle || !crypto?.getRandomValues) {
      throw new Error('Web Crypto is required for NovelAI V5 image uploads.');
    }
    const secret = crypto.getRandomValues(new Uint8Array(32));
    imageCacheHmacKeyPromise = crypto.subtle.importKey(
      'raw',
      secret,
      {name: 'HMAC', hash: 'SHA-256'},
      false,
      ['sign'],
    );
  }
  return imageCacheHmacKeyPromise;
}

async function imageCacheSecretKey(base64) {
  const key = await imageCacheHmacKey();
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(base64));
  return [...new Uint8Array(signature)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function commonParameters(model, options, imageSize, prompt) {
  const defaults = novelaiModelDefaults(model);
  const count = integerOption(options, 'n', 1, 1, 4);
  const steps = isV5MediumModel(model)
    ? defaults.steps
    : integerOption(options, 'steps', defaults.steps, 1, 50);
  const {width, height} = imageSize;
  const sampler = isV5MediumModel(model) ? defaults.sampler : samplerOption(options);
  const negative = negativePrompt(model, options, prompt);
  const schedule = sampler === 'k_dpm_2' ? 'exponential'
    : ['k_dpmpp_2m', 'k_euler_ancestral', 'k_euler', 'k_dpmpp_2s_ancestral', 'k_dpmpp_sde', 'k_dpmpp_2m_sde'].includes(sampler)
      ? 'karras'
      : undefined;
  return {
    width,
    height,
    scale: scaleOption(options, model),
    sampler,
    steps,
    n_samples: count,
    seed: randomUint32(),
    negative_prompt: negative,
    ...(schedule && {noise_schedule: schedule}),
    prefer_brownian: true,
    add_original_image: false,
    deliberate_euler_ancestral_bug: false,
    legacy: false,
    legacy_v3_extend: false,
    controlnet_strength: 1,
    uncond_scale: 1,
    use_coords: false,
    characterPrompts: [],
    ...(!isV5Model(model) && {
      reference_image_multiple: [],
      reference_information_extracted_multiple: [],
      reference_strength_multiple: [],
    }),
    v4_negative_prompt: {
      caption: {base_caption: negative, char_captions: []},
    },
    v4_prompt: {
      caption: {base_caption: '', char_captions: []},
      use_coords: false,
      use_order: true,
    },
    ...selectedPreset(model, options),
    ...qualityParameters(model, options),
  };
}

function jsonRequest(model, prompt, parameters, action) {
  const body = {
    input: prompt,
    model,
    action,
    parameters: {
      ...parameters,
      params_version: isV5Model(model) ? 4 : 3,
      v4_prompt: {
        ...parameters.v4_prompt,
        caption: {...parameters.v4_prompt.caption, base_caption: prompt},
      },
      v4_negative_prompt: {
        ...parameters.v4_negative_prompt,
        caption: {...parameters.v4_negative_prompt.caption, base_caption: parameters.negative_prompt},
      },
    },
  };

  if (isV5Model(model)) body.parameters.skip_cfg_above_sigma = null;
  return body;
}

function formDataRequest(body, imageBlob) {
  const formData = new FormData();
  if (imageBlob) formData.append('image', imageBlob, 'blob');
  formData.append('request', new Blob([JSON.stringify(body)], {type: 'application/json'}), 'blob');
  return formData;
}

export const novelaiImageProvider = {
  identityFields: ['key'],
  resourceName: 'NovelAI',

  composePrompt(prompt, model, options) {
    return composeNovelAIPrompt(prompt, modelId(model), options);
  },

  capabilities(model) {
    return {
      supportsMask: false,
      defaults: novelaiModelDefaults(model),
      v5: isV5Model(model),
      fixedFields: isV5MediumModel(model) ? ['steps', 'sampler', 'ucPresetId'] : [],
      undesiredContentPresets: novelaiUndesiredContentPresets(model),
      maxReferences: 1, maxReferenceBytes: novelaiMaximumReferenceBytes, maxTotalBytes: novelaiMaximumReferenceBytes,
      decimalReferenceLimits: true,
      referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    };
  },

  optionFields(caps, {fields, range, choice, numbers}, hasReferences) {
    const sizes = novelaiSizes.map(value => {
      const size = value.replace('x', ' × ');
      return choice(value, novelaiAnlasSizes.includes(value) ? t('{size}（消耗 Anlas）', {size}) : size);
    });
    const presetLabels = {heavy: t('强'), light: t('轻'), furry: t('兽人优先'), human: t('人像优先'), none: t('无')};
    const presets = caps.undesiredContentPresets.map((name, index) => choice(caps.v5 ? name : String(index), presetLabels[name]));
    const quality = caps.v5
      ? fields('qualityPresetId', t('质量标签'), [choice('standard', t('标准')), choice('light', t('轻')), choice('none', t('无'))])
      : fields('qualityToggle', t('质量标签'), [choice('true', t('启用')), choice('false', t('停用'))]);
    const withDefault = field => {
      const value = caps.defaults[field.key];
      return {...field, defaultValue: field.values && value !== undefined ? String(value) : value};
    };
    return [
      withDefault(fields('size', t('尺寸与方向'), sizes)),
      ...(!caps.fixedFields?.includes('steps') ? [withDefault(range('steps', t('步数'), 1, 50))] : []),
      withDefault(range('scale', t('引导强度'), 0, 10, 0.1)),
      ...(!caps.fixedFields?.includes('sampler')
        ? [withDefault(fields('sampler', t('采样器'), novelaiSamplers.map(value => choice(value, value))))]
        : []),
      fields('n', t('图片数量'), numbers(1, 4)),
      ...(!caps.fixedFields?.includes(caps.v5 ? 'ucPresetId' : 'ucPreset')
        ? [withDefault(fields(caps.v5 ? 'ucPresetId' : 'ucPreset', t('负面预设'), presets))]
        : []),
      withDefault(quality),
      ...(hasReferences ? [withDefault(range('strength', t('重绘强度'), 0.01, 0.99, 0.01))] : []),
    ];
  },

  verificationURL() {
    return baseURL + '/user/subscription';
  },

  generationURL() {
    return baseURL + '/ai/generate-image';
  },

  async verify({resource}, request) {
    await request({
      url: this.verificationURL(),
      init: {
        method: 'GET',
        headers: {Authorization: 'Bearer ' + resource.key},
      },
    });
    return [...novelaiModels];
  },

  error(response, status) {
    const details = response?.error ?? response;
    const reportedStatus = Number(details?.statusCode ?? status);
    if (reportedStatus === 401) return {status: 401, code: details?.statusCode ?? status, messageKey: authMessage};
    if (reportedStatus === 402) return {status: 402, code: details?.statusCode ?? status, messageKey: anlasMessage};
    if (reportedStatus === 429) return {status: 429, code: details?.statusCode ?? status, messageKey: busyMessage};
    return undefined;
  },

  async generate({resource, model, prompt, promptComposed = false, options = {}, references = [], referenceDataURLs, signal}, request) {
    const selectedModel = modelId(model || resource.model);
    if (!novelaiModels.includes(selectedModel)) throw new RangeError('Unsupported NovelAI model.');
    const requestPrompt = promptComposed
      ? String(prompt || '')
      : composeNovelAIPrompt(prompt, selectedModel, options);
    const size = imageDimensions(options);
    const dataURLs = references.length ? await referenceDataURLs() : [];
    if (dataURLs.length > 1) throw fail(referenceMessage);

    const parameters = commonParameters(selectedModel, options, size, requestPrompt);
    const action = dataURLs.length ? 'img2img' : 'generate';
    let imageBlob;
    if (dataURLs.length) {
      imageBlob = await pngReference(dataURLs[0], size.width, size.height);
      const strength = Number(options.strength ?? 0.7);
      if (!Number.isFinite(strength) || strength < 0.01 || strength > 0.99) {
        throw new RangeError('NovelAI strength must be from 0.01 to 0.99.');
      }
      parameters.strength = strength;
      parameters.noise = 0;
      parameters.extra_noise_seed = parameters.seed;
      if (isV5Model(selectedModel)) {
        const base64 = await dataURLFromPngBlob(imageBlob).then(value => value.slice(pngDataURLPrefix.length));
        parameters.image = 'image';
        parameters.image_cache_secret_key = await imageCacheSecretKey(base64);
      } else {
        parameters.image = await dataURLFromPngBlob(imageBlob).then(value => value.slice(pngDataURLPrefix.length));
      }
    }

    const body = jsonRequest(selectedModel, requestPrompt, parameters, action);
    const multipart = isV5Model(selectedModel);
    throwIfAborted(signal);
    const response = await request({
      url: this.generationURL(resource),
      init: {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + resource.key,
          ...(multipart ? {} : {'Content-Type': 'application/json'}),
        },
        body: multipart ? formDataRequest(body, imageBlob) : JSON.stringify(body),
        signal,
      },
      responseType: 'blob',
    });

    try {
      const images = await readNovelAIImages(response, {signal});
      return {images: images.map(image => image.blob), response: {}};
    } catch (cause) {
      if (signal?.aborted || cause?.name === 'AbortError') throw cause;
      throw fail(imageDataMessage, cause);
    }
  },
};

export const novelaiErrorMessages = Object.freeze({
  auth: authMessage,
  anlas: anlasMessage,
  busy: busyMessage,
  reference: referenceMessage,
  imageData: imageDataMessage,
});
