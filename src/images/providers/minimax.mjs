const moderationMessage = '接口因内容安全规则拒绝了提示词或参考图片。请调整内容后重试。';
const blockedImageMessage = '接口因内容安全规则拦截了生成结果。请调整提示词或参考图片后重试。';

const defaultModels = ['image-01', 'image-01-live'];
const statusByCode = {1002: 429, 1004: 401, 1008: 402, 2013: 400, 2049: 401};

function host(resource) {
  return resource.region === 'cn' ? 'https://api.minimaxi.com' : 'https://api.minimax.io';
}

function listedModelIds(response) {
  const values = Array.isArray(response)
    ? response
    : Array.isArray(response?.data) ? response.data
      : Array.isArray(response?.data?.models) ? response.data.models
        : Array.isArray(response?.models) ? response.models : [];
  return [...new Set(values
    .map(model => typeof model === 'string' ? model : model?.id)
    .filter(id => typeof id === 'string' && id.startsWith('image-')))];
}

function failedCount(response) {
  const value = Number(response?.metadata?.failed_count);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export const minimaxImageProvider = {
  modelListURL(resource) {
    return host(resource) + '/v1/models';
  },

  generationURL(resource) {
    return host(resource) + '/v1/image_generation';
  },

  async verify({resource}, request) {
    const response = await request({
      url: this.modelListURL(resource),
      init: {method: 'GET', headers: {Authorization: 'Bearer ' + resource.key}},
    });
    const models = listedModelIds(response);
    return models.length ? models : [...defaultModels];
  },

  error(response, status) {
    const code = Number(response?.base_resp?.status_code);
    if (code === 1026) return {code, messageKey: moderationMessage};
    if (Number.isFinite(code) && code !== 0) {
      return {status: statusByCode[code] ?? (status >= 400 ? status : 400), code};
    }
    return undefined;
  },

  async generate({resource, model, prompt, options = {}, references = [], referenceDataURLs, signal}, request) {
    const dataURLs = references.length ? await referenceDataURLs() : [];
    const requestBody = {
      model,
      prompt,
      aspect_ratio: options.aspectRatio || '1:1',
      n: Number(options.n || 1),
      prompt_optimizer: options.promptOptimizer === true || options.promptOptimizer === 'true',
      response_format: 'base64',
    };
    if (dataURLs.length) {
      requestBody.subject_reference = [{type: 'character', image_file: dataURLs[0]}];
    }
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
    const imageData = Array.isArray(response?.data?.image_base64) ? response.data.image_base64 : [];
    const images = imageData.slice(0, requestBody.n).map(value => typeof value === 'string' ? value : null);
    const failure = failedCount(response) ? {code: 1026, messageKey: blockedImageMessage} : undefined;
    return {images, response, ...(failure && {failure})};
  },
};
