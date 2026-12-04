import {t} from '../../ui/i18n.mjs';
import {throwIfAborted} from '../image-stream.mjs';

const BEIJING_ORIGIN = 'https://dashscope.aliyuncs.com';
const SINGAPORE_ORIGIN = 'https://dashscope-intl.aliyuncs.com';
const RESULT_NETWORK_MESSAGE = '结果图所在的存储不允许网页读取（多见于新加坡地域）。可改用北京地域的密钥。';
const MODERATION_MESSAGE = '接口因内容安全规则拒绝了提示词或参考图片。请调整内容后重试。';

const BUILTIN_MODELS = [
  'qwen-image-2.0',
  'qwen-image-2.0-pro',
  'qwen-image-max',
  'qwen-image-edit-plus',
  'qwen-image-edit-max',
  'z-image-turbo',
  'qwen-image-3.0',
  'qwen-image-3.0-pro',
  'wan2.7-image',
  'wan2.7-image-pro',
];

const KNOWN_MODELS = new Set(BUILTIN_MODELS);
const ASYNC_MODELS = new Set([
  'qwen-image-3.0',
  'qwen-image-3.0-pro',
  'wan2.7-image',
  'wan2.7-image-pro',
]);
const ASPECT_RATIOS = {
  '1:1': 1,
  '4:3': 4 / 3,
  '3:4': 3 / 4,
  '3:2': 3 / 2,
  '2:3': 2 / 3,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
};
const MIN_QWEN_PIXELS = 512 * 512;
const MIN_WAN_PIXELS = 768 * 768;
const MAX_2K_PIXELS = 2048 * 2048;

function normalizeRegion(region) {
  return region === 'intl' ? 'intl' : 'cn';
}

function origin(resource) {
  return normalizeRegion(resource?.region) === 'intl' ? SINGAPORE_ORIGIN : BEIJING_ORIGIN;
}

function isAsyncModel(model) {
  return ASYNC_MODELS.has(model);
}

function supportsModel(model) {
  return typeof model === 'string' && (
    KNOWN_MODELS.has(model)
    || /^qwen-image-2\.0(?:-pro)?-\d{4}-\d{2}-\d{2}$/.test(model)
  );
}

function modelIds(response) {
  const rows = Array.isArray(response?.data)
    ? response.data
    : Array.isArray(response?.models) ? response.models
      : Array.isArray(response) ? response : [];
  return [...new Set(rows
    .map(model => typeof model === 'string' ? model : model?.id)
    .filter(id => supportsModel(id)))];
}

function pixelRange(model) {
  return typeof model === 'string' && model.startsWith('wan2.7-image')
    ? {min: MIN_WAN_PIXELS, max: MAX_2K_PIXELS}
    : {min: MIN_QWEN_PIXELS, max: MAX_2K_PIXELS};
}

function nearestRatioAdjustment(width, height, ratio, direction) {
  const candidates = direction === 'down'
    ? [[width - 16, height], [width, height - 16]]
    : [[width + 16, height], [width, height + 16]];
  return candidates
    .filter(([candidateWidth, candidateHeight]) => candidateWidth > 0 && candidateHeight > 0)
    .sort((left, right) => {
      const leftError = Math.abs(Math.log((left[0] / left[1]) / ratio));
      const rightError = Math.abs(Math.log((right[0] / right[1]) / ratio));
      return leftError - rightError;
    })[0];
}

function fitDimensions(width, height, ratio, minPixels, maxPixels) {
  while (width * height > maxPixels) {
    [width, height] = nearestRatioAdjustment(width, height, ratio, 'down');
  }
  while (width * height < minPixels) {
    [width, height] = nearestRatioAdjustment(width, height, ratio, 'up');
  }
  return {width, height};
}

function normalizedCount(value, maxImages) {
  const parsed = Number(value);
  const count = Number.isInteger(parsed) ? parsed : 1;
  return Math.min(maxImages, Math.max(1, count));
}

function contentImages(response, allChoices = false) {
  const choices = Array.isArray(response?.output?.choices) ? response.output.choices : [];
  const selectedChoices = allChoices ? choices : choices.slice(0, 1);
  return selectedChoices.flatMap(choice => {
    const content = choice?.message?.content;
    return Array.isArray(content)
      ? content.map(item => item?.image).filter(image => typeof image === 'string')
      : [];
  });
}

function statusOf(task) {
  return task?.output?.task_status ?? task?.task_status;
}

function abortReason(signal) {
  return signal?.reason instanceof Error
    ? signal.reason
    : new DOMException('The operation was aborted', 'AbortError');
}

function waitForPoll(delay, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.round(delay));
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

function cancelTask(taskId, resource, request) {
  try {
    Promise.resolve(request({
      url: origin(resource) + '/api/v1/tasks/' + encodeURIComponent(taskId) + '/cancel',
      init: {
        method: 'POST',
        headers: {Authorization: 'Bearer ' + resource.key},
      },
      responseType: 'none',
      detached: true,
    })).catch(() => {});
  } catch {
    // Cancellation is best-effort. Keep the original abort result.
  }
}

async function pollTask(taskId, resource, request, signal) {
  let delay = 500;
  try {
    while (true) {
      await waitForPoll(delay, signal);
      const task = await request({
        url: origin(resource) + '/api/v1/tasks/' + encodeURIComponent(taskId),
        init: {
          method: 'GET',
          headers: {Authorization: 'Bearer ' + resource.key},
          signal,
        },
      });
      if (signal?.aborted) throw abortReason(signal);
      const status = statusOf(task);
      if (status === 'SUCCEEDED') return {task, status};
      if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
        return {task, status};
      }
      delay = Math.min(delay * 1.5, 5000);
    }
  } catch (error) {
    if (signal?.aborted) cancelTask(taskId, resource, request);
    throw error;
  }
}

async function downloadImages(urls, downloadImage, resource, model, signal) {
  if (urls.length === 0) return {images: [], failure: undefined};
  if (typeof downloadImage !== 'function') {
    throw new TypeError('DashScope image downloads require downloadImage');
  }
  const requestURL = dashscopeImageProvider.generationURL(resource, false, model);
  const images = [];
  let failure;
  for (const url of urls) {
    try {
      const image = await downloadImage(url, RESULT_NETWORK_MESSAGE, requestURL);
      if (signal?.aborted) throw abortReason(signal);
      images.push(image);
    } catch (error) {
      if (signal?.aborted) throw error;
      failure ??= error;
      images.push(null);
    }
  }
  if (failure && images.every(image => image === null)) throw failure;
  return {images, failure};
}

export function dashscopeModelCapabilities(model) {
  const editModel = model === 'qwen-image-edit-plus' || model === 'qwen-image-edit-max';
  const qwen20Model = typeof model === 'string' && model.startsWith('qwen-image-2.0');
  const qwen30Model = typeof model === 'string' && model.startsWith('qwen-image-3.0');
  const wanModel = typeof model === 'string' && model.startsWith('wan2.7-image');

  let maxImages = 4;
  if (qwen20Model || qwen30Model) maxImages = 6;
  if (model === 'z-image-turbo') maxImages = 1;

  let minReferences = 0;
  let maxReferences = 0;
  if (editModel) {
    minReferences = 1;
    maxReferences = 3;
  } else if (qwen20Model || qwen30Model) {
    maxReferences = 3;
  } else if (wanModel) {
    maxReferences = 9;
  }

  return {maxImages, minReferences, maxReferences};
}

export function dashscopeDimensions(model, aspectRatio, tier) {
  const ratio = ASPECT_RATIOS[aspectRatio] ?? ASPECT_RATIOS['1:1'];
  const {min, max} = pixelRange(model);
  const is2K = String(tier).toUpperCase() === '2K';
  const targetPixels = Math.min(max, Math.max(min, is2K ? MAX_2K_PIXELS : 1024 * 1024));
  const width = Math.max(16, Math.round(Math.sqrt(targetPixels * ratio) / 16) * 16);
  const height = Math.max(16, Math.round(Math.sqrt(targetPixels / ratio) / 16) * 16);
  return fitDimensions(width, height, ratio, min, max);
}

export const dashscopeImageProvider = {
  identityFields: ['key', 'region'],
  resourceName: '阿里云百炼',
  normalizeRegion,
  promptLimit: {'z-image-turbo': 800, 'wan2.7-image': 5000, 'wan2.7-image-pro': 5000},

  capabilities(model) {
    const modelCaps = dashscopeModelCapabilities(model);
    return {
      ...modelCaps, supportsMask: false,
      ratios: Object.keys(ASPECT_RATIOS),
      imageSizes: ['1K', '2K'],
      maxReferenceBytes: 10_000_000, maxTotalBytes: modelCaps.maxReferences * 10_000_000,
      decimalReferenceLimits: true,
      referenceMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    };
  },

  optionFields(caps, {fields, choice, numbers}) {
    return [
      fields('aspectRatio', t('画幅'), caps.ratios.map(value => choice(value, value))),
      fields('imageSize', t('分辨率'), caps.imageSizes.map(value => choice(value, t(value)))),
      fields('n', t('图片数量'), numbers(1, caps.maxImages)),
      fields('promptExtend', t('提示词扩写'), [choice('false', t('停用')), choice('true', t('启用'))]),
    ];
  },

  modelListURL(resource) {
    return origin(resource) + '/compatible-mode/v1/models';
  },

  generationURL(resource, _compatibilityMode = false, model) {
    const path = isAsyncModel(model)
      ? '/api/v1/services/aigc/image-generation/generation'
      : '/api/v1/services/aigc/multimodal-generation/generation';
    return origin(resource) + path;
  },

  async verify({resource}, request) {
    const response = await request({
      url: this.modelListURL(resource),
      init: {method: 'GET', headers: {Authorization: 'Bearer ' + resource.key}},
    });
    const models = modelIds(response);
    return models.length ? models : [...BUILTIN_MODELS];
  },

  error(response, status) {
    const taskStatus = statusOf(response);
    if (status < 400 && (taskStatus === 'FAILED' || taskStatus === 'CANCELED' || taskStatus === 'UNKNOWN')) {
      return undefined;
    }
    const code = response?.output?.code ?? response?.code ?? response?.error?.code;
    if (code === 'InvalidApiKey' || code === 'invalid_api_key' || status === 401) return {status: 401, code};
    if (code === 'DataInspectionFailed') {
      return {code, messageKey: MODERATION_MESSAGE};
    }
    if (status === 429) return {status: 429, code};
    if (status >= 400) return {status, code};
    if (code) return {status: 400, code};
    return undefined;
  },

  async generate({resource, model, prompt, options = {}, references = [], referenceDataURLs, downloadImage, signal}, request) {
    const capabilities = dashscopeModelCapabilities(model);
    const dataURLs = references.length ? await referenceDataURLs() : [];
    const dimensions = dashscopeDimensions(model, options.aspectRatio || '1:1', options.imageSize || '1K');
    const messageContent = [
      ...dataURLs.map(image => ({image})),
      {text: prompt},
    ];
    const requestBody = {
      model,
      input: {messages: [{role: 'user', content: messageContent}]},
      parameters: {
        n: normalizedCount(options.n, capabilities.maxImages),
        size: dimensions.width + '*' + dimensions.height,
        prompt_extend: options.promptExtend === true || options.promptExtend === 'true',
        watermark: false,
      },
    };
    const asyncModel = isAsyncModel(model);
    throwIfAborted(signal);
    const generationResponse = await request({
      url: this.generationURL(resource, false, model),
      init: {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + resource.key,
          'Content-Type': 'application/json',
          ...(asyncModel && {'X-DashScope-Async': 'enable'}),
        },
        body: JSON.stringify(requestBody),
        signal,
      },
    });

    let response = generationResponse;
    if (asyncModel) {
      const taskId = generationResponse?.output?.task_id;
      if (!taskId) {
        return {images: [], response: generationResponse, failure: {status: 400, code: 'MissingTaskId'}};
      }
      const result = await pollTask(taskId, resource, request, signal);
      response = result.task;
      if (result.status !== 'SUCCEEDED') {
        const failure = this.error(response, 400) ?? {
          status: 400,
          code: response?.output?.code ?? result.status,
        };
        return {images: [], response, failure};
      }
    }

    const isAsyncResponse = asyncModel;
    const urls = contentImages(response, isAsyncResponse)
      .slice(0, requestBody.parameters.n);
    if (urls.length === 0 && (response?.code || response?.output?.code)) {
      return {images: [], response, failure: this.error(response, 400)};
    }
    const downloaded = await downloadImages(urls, downloadImage, resource, model, signal);
    return {
      images: downloaded.images,
      response,
      ...(downloaded.failure && {failure: downloaded.failure}),
    };
  },
};
