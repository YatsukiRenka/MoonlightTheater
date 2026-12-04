import {t} from '../ui/i18n.mjs';
import {imageProviderAdapters} from './image-providers.mjs';
const fields = (key, label, values) => ({key, label, values});
const range = (key, label, min, max, step = 1) => ({key, label, min, max, step});
const choice = (value, label) => [value, label];
const baseRatios = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9'];
const legacySizes = {portrait: '1024x1536', square: '1024x1024', landscape: '1536x1024'};
const legacyRatios = {portrait: '2:3', square: '1:1', landscape: '3:2'};
const pixelSizeFormat = format => format === 'openai' || format === 'novelai';
const transparentBackground = 'transparent';

export function requestsTransparentBackground(options) {
  return options?.background === transparentBackground;
}

function commonOptions() {
  const auto = choice('', t('模型默认'));
  const levels = {low: t('低'), medium: t('中'), high: t('高'), xhigh: t('超高'), max: t('最高'), minimal: t('最少')};
  const levelOptions = ids => [auto, ...ids.map(id => choice(id, levels[id]))];
  const numbers = (min, max) => Array.from({length: max - min + 1}, (_, i) => choice(String(i + min), String(i + min)));
  const formats = [choice('', t('默认')), choice('png', 'PNG'), choice('jpeg', 'JPEG'), choice('webp', 'WebP')];
  const backgrounds = [auto, choice('opaque', t('不透明'))];
  const standardSizes = [auto, choice('1024x1024', t('方图') + ' · 1024 x 1024'), choice('1024x1536', t('竖图') + ' · 1024 x 1536'), choice('1536x1024', t('横图') + ' · 1536 x 1024')];
  const largerSizes = [choice('2048x2048', t('方图') + ' · 2048 x 2048'), choice('2048x1152', t('横图') + ' · 2048 x 1152'), choice('1152x2048', t('竖图') + ' · 1152 x 2048'), choice('3840x2160', t('横图') + ' · 3840 x 2160'), choice('2160x3840', t('竖图') + ' · 2160 x 3840')];
  return {auto, levelOptions, numbers, formats, backgrounds, standardSizes, largerSizes};
}

export function legacyImageOptions(format, aspect) {
  if (!Object.hasOwn(legacySizes, aspect)) return {};
  return format === 'openai' ? {size: legacySizes[aspect]} : {aspectRatio: legacyRatios[aspect]};
}

function sizeDimensions(value) {
  if (typeof value !== 'string') return undefined;
  const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*$/i);
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

export function imageOptionRatio(caps, values = {}, fallback = 1) {
  const ratio = value => {
    if (typeof value !== 'string') return undefined;
    const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/);
    if (!match) return undefined;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? width / height : undefined;
  };
  const custom = Number(values.width) / Number(values.height);
  if (values.size === 'custom' && Number.isFinite(custom) && custom > 0) return custom;
  const [width, height] = sizeDimensions(values.size) ?? [];
  const sizeRatio = width > 0 && height > 0 ? width / height : undefined;
  const aspectRatio = ratio(values.aspectRatio);
  return (pixelSizeFormat(caps?.format) ? sizeRatio ?? aspectRatio : aspectRatio ?? sizeRatio) ?? fallback;
}

function aspectOf(ratio) {
  if (!Number.isFinite(ratio)) return undefined;
  if (ratio === 1) return 'square';
  return ratio > 1 ? 'landscape' : 'portrait';
}

function withPortraitDefault(caps, field) {
  if (field.key !== 'aspectRatio'
    || !field.values || field.values.some(([value]) => value === '' || value === 'auto')) return field;

  const portrait = legacyRatios.portrait;
  const target = imageOptionRatio(caps, {aspectRatio: portrait});
  let defaultValue;
  let nearestDistance = Infinity;
  for (const [value] of field.values) {
    if (value === portrait) return {...field, defaultValue: value};
    const ratio = imageOptionRatio(caps, {aspectRatio: value}, NaN);
    if (aspectOf(ratio) !== 'portrait') continue;
    const distance = Math.abs(Math.log(ratio / target));
    if (distance >= nearestDistance) continue;
    nearestDistance = distance;
    defaultValue = value;
  }
  return defaultValue === undefined ? field : {...field, defaultValue};
}

export function imageAspectMatch(caps, values, aspect) {
  if (!caps || !Object.hasOwn(legacySizes, aspect)) return null;
  const pixels = pixelSizeFormat(caps.format);
  const key = pixels ? 'size' : 'aspectRatio';
  const selected = pixels ? {size: values.size, width: values.width, height: values.height} : {aspectRatio: values.aspectRatio};
  const currentAspect = aspectOf(imageOptionRatio(caps, selected, NaN));
  if (currentAspect === aspect) return null;

  const field = imageOptionFields(caps, values).find(field => field.key === key);
  const candidates = (field?.values ?? []).map(([value]) => value)
    .filter(value => aspectOf(imageOptionRatio(caps, {[key]: value}, NaN)) === aspect);
  let value;
  if (pixels) {
    let smallestArea = Infinity;
    for (const candidate of candidates) {
      const [width, height] = sizeDimensions(candidate);
      const area = width * height;
      if (area >= smallestArea) continue;
      value = candidate;
      smallestArea = area;
    }
  } else {
    const standard = legacyRatios[aspect];
    value = candidates.includes(standard) ? standard : candidates[0];
  }
  return {currentAspect, option: value === undefined ? undefined : {key, value}};
}

export function imageCapabilities(provider, format, model) {
  const id = (model || '').split('/').at(-1).replace(/-(?:preview(?:-\d{2}-\d{2})?|\d{4}-\d{2}-\d{2})$/, '');
  const providerId = Object.hasOwn(imageProviderAdapters, provider) ? provider : format;
  if (Object.hasOwn(imageProviderAdapters, providerId)) {
    return {format: providerId, provider: providerId, ...imageProviderAdapters[providerId].capabilities(model, id)};
  }
  if (format === 'openai') {
    const modern = /^gpt-image-2\.[56]-(?:sunburst|flare)$/.test(id);
    const v26 = modern && id.startsWith('gpt-image-2.6');
    return {
      format, modern, v26, flexible: modern || id === 'gpt-image-2',
      fidelity: id === 'gpt-image-1.5', maxReferences: 16,
      maxReferenceBytes: 49 * 1024 * 1024, maxTotalBytes: 96 * 1024 * 1024,
    };
  }
  const banana21 = id === 'gemini-nano-banana-2.1';
  const flash = id === 'gemini-3.1-flash-image';
  const lite = id === 'gemini-3.1-flash-lite-image';
  const pro = id === 'gemini-3-pro-image';
  const known = banana21 || flash || lite || pro || id === 'gemini-2.5-flash-image';
  return {
    format, known, vertex: provider === 'gemini-oauth', developer: provider === 'gemini',
    imageSizes: flash ? ['512', '1K', '2K', '4K'] : banana21 || pro ? ['1K', '2K', '4K'] : [],
    ratios: [...baseRatios, '21:9', ...((banana21 || flash || lite) ? ['1:4', '4:1', '1:8', '8:1'] : [])],
    thinking: banana21 ? ['minimal', 'medium', 'high'] : flash || lite ? ['minimal', 'high'] : [],
    search: banana21 || flash ? ['web', 'images', 'both'] : pro ? ['web'] : [],
    maxReferences: banana21 || flash || pro || lite ? 14 : 3,
    maxReferenceBytes: 14 * 1024 * 1024, maxTotalBytes: 14 * 1024 * 1024,
  };
}

export function imageOptionFields(caps, settings = {}, hasReferences = false) {
  const {auto, levelOptions, numbers, formats, backgrounds, standardSizes, largerSizes} = commonOptions();
  if (Object.hasOwn(imageProviderAdapters, caps.format)) {
    const helpers = {fields, range, choice, auto, numbers};
    return imageProviderAdapters[caps.format].optionFields(caps, helpers, hasReferences, settings)
      .map(field => withPortraitDefault(caps, field));
  }
  const out = [];
  if (caps.format === 'openai') {
    const output = settings.output_format;
    const svg = output === 'svg' && caps.v26 && !hasReferences;
    const gif = output === 'gif' && caps.v26;
    const raster = !svg && !gif;
    const compressed = output === 'jpeg' || output === 'webp';
    const sizes = caps.flexible ? [...standardSizes, ...largerSizes, choice('custom', t('自定义尺寸'))] : standardSizes;
    out.push(fields('size', t('尺寸与方向'), sizes));
    if (caps.flexible && settings.size === 'custom') {
      out.push(range('width', t('宽度（像素）'), 16, 3840, 16), range('height', t('高度（像素）'), 16, 3840, 16));
    }
    out.push(fields('quality', t('画质'), levelOptions(['low', 'medium', 'high', ...(caps.modern ? ['xhigh', 'max'] : [])])));
    if (caps.v26) out.push(fields('complexity', t('复杂度'), levelOptions(['low', 'medium', 'high'])));
    if (!svg) out.push(fields('n', t('图片数量'), numbers(1, 10)));
    out.push(fields('output_format', t('输出格式'), [...formats, ...(caps.v26 ? [choice('gif', t('GIF 动图')), ...(!hasReferences ? [choice('svg', t('SVG 矢量'))] : [])] : [])]));
    if (!svg) out.push(fields('background', t('背景'), [...backgrounds, ...(raster && output !== 'jpeg' ? [choice(transparentBackground, t('透明'))] : [])]));
    out.push(fields('moderation', t('内容审核'), [auto, choice('low', t('较宽松'))]));
    if (compressed) out.push(range('output_compression', t('压缩质量（0–100）'), 0, 100));
    if (raster) out.push(fields('partial_images', t('流式预览张数'), [choice('', t('关闭')), ...numbers(1, 3)]));
    if (gif) out.push(range('frame_count', t('动图帧数（默认 9）'), 2, 16), range('frame_duration_ms', t('每帧毫秒（默认 200）'), 20, 2000, 10));
    if (hasReferences && caps.fidelity) out.push(fields('input_fidelity', t('参考图保真度'), levelOptions(['low', 'high'])));
    return out;
  }
  out.push(fields('aspectRatio', t('画幅'), [auto, ...caps.ratios.map(value => choice(value, value))]));
  if (caps.imageSizes.length) out.push(fields('imageSize', t('分辨率'), [auto, ...caps.imageSizes.map(value => choice(value, value))]));
  if (caps.thinking.length) out.push(fields('thinkingLevel', t('思考档位'), levelOptions(caps.thinking).map(([value, label]) => [value.toUpperCase(), label])));
  out.push(fields('n', t('生图请求次数'), numbers(1, 4)));
  if (caps.known) out.push(fields('modalities', t('返回内容'), [choice('', t('图文')), choice('image', t('仅图片'))]));
  if (caps.search.length && (caps.vertex || caps.developer)) {
    const searchNames = {web: t('网页'), images: t('图片'), both: t('网页与图片')};
    out.push(fields('search', t('Google 搜索辅助'), [choice('', t('关闭')), ...caps.search.map(value => choice(value, searchNames[value]))]));
  }
  if (caps.known && caps.developer) out.push(fields('mimeType', t('输出格式'), [auto, choice('image/jpeg', 'JPEG')]));
  if (caps.known && caps.vertex) {
    out.push(fields('mimeType', t('输出格式'), [auto, choice('image/png', 'PNG'), choice('image/jpeg', 'JPEG')]));
    if (settings.mimeType === 'image/jpeg') out.push(range('compressionQuality', t('JPEG 压缩质量（0–100）'), 0, 100));
    out.push(fields('personGeneration', t('人像生成'), [auto, choice('ALLOW_ALL', t('允许人像')), choice('ALLOW_ADULT', t('仅成人')), choice('ALLOW_NONE', t('禁止人像'))]));
  }
  return out;
}

export function prepareImageOptions(caps, settings, hasReferences) {
  const normalized = {};
  for (const field of imageOptionFields(caps, settings, hasReferences)) {
    const selected = settings[field.key];
    const value = field.key === 'aspectRatio' && (selected === undefined || selected === '')
      ? field.defaultValue : selected;
    if (value === undefined || value === '') continue;
    if (field.values) {
      if (field.values.some(([option]) => option === String(value))) normalized[field.key] = String(value);
    } else {
      const number = Number(value);
      const steps = (number - field.min) / field.step;
      if (!Number.isFinite(number) || number < field.min || number > field.max || Math.abs(steps - Math.round(steps)) > 1e-9) {
        throw new Error(t('{label}需在 {min} 到 {max} 之间，步长为 {step}。', {label: field.label, min: field.min, max: field.max, step: field.step}));
      }
      normalized[field.key] = number;
    }
  }
  if (caps.format !== 'openai') return normalized;
  if (normalized.size === 'custom') {
    const {width, height} = normalized;
    const pixels = width * height;
    if (!width || !height || Math.max(width, height) > 3 * Math.min(width, height)
      || (normalized.output_format !== 'gif' && (pixels < 655360 || pixels > 8294400))) {
      throw new Error(t('自定义尺寸需要两边都是 16 的倍数，比例在 1:3 到 3:1 之间。静态图还需满足 655,360 至 8,294,400 像素。'));
    }
    normalized.size = width + 'x' + height;
  }
  delete normalized.width;
  delete normalized.height;
  for (const key of ['n', 'partial_images']) if (key in normalized) normalized[key] = Number(normalized[key]);
  return normalized;
}

export function validateReferenceImages(files, caps, {requireMinimum = false} = {}) {
  const minimum = caps.minReferences ?? 0;
  if (requireMinimum && files.length < minimum) {
    throw new Error(t('当前模型至少需要 {n} 张参考图。', {n: minimum}));
  }
  if (files.length > caps.maxReferences) throw new Error(t('当前模型最多可添加 {n} 张参考图。', {n: caps.maxReferences}));
  let total = 0;
  const allowedTypes = caps.referenceMimeTypes ?? ['image/png', 'image/jpeg', 'image/webp'];
  for (const file of files) {
    if (!allowedTypes.includes(file.type) || file.size === 0) {
      throw new Error(caps.format === 'minimax'
        ? t('参考图需为有效的 PNG 或 JPEG 文件。')
        : t('参考图需为有效的 PNG、JPEG 或 WebP 文件。'));
    }
    if (file.size > caps.maxReferenceBytes) {
      const decimal = caps.format === 'seedream' || caps.decimalReferenceLimits;
      const maxMegabytes = Math.ceil(caps.maxReferenceBytes / (decimal ? 1_000_000 : 1048576));
      throw new Error(decimal
        ? t('参考图单张不得超过 {n} MB。', {n: maxMegabytes})
        : t('参考图单张需小于 {n} MB。', {n: maxMegabytes}));
    }
    total += file.size;
  }
  if (total > caps.maxTotalBytes) {
    const unit = caps.decimalReferenceLimits ? 1_000_000 : 1048576;
    throw new Error(t('参考图总大小需在 {n} MB 以内。', {n: Math.floor(caps.maxTotalBytes / unit)}));
  }
}
