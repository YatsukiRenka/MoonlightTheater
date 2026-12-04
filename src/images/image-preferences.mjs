import {imageOptionFields, legacyImageOptions} from './image-options.mjs';
import {t} from '../ui/i18n.mjs';
import {withWriteLock} from '../history/storage-locks.mjs';

export const IMAGE_PREFERENCES_KEY = 'moonlight-image-options-v1';
const selectionKey = 'moonlight-image-preferences';
const pendingPreferences = new WeakMap();
const unavailableStorage = {};

function preferencesStorageKey(storage) {
  return storage && (typeof storage === 'object' || typeof storage === 'function') ? storage : unavailableStorage;
}

function storedRecord(storage, key) {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
}

function browserStorage(name) {
  try { return globalThis[name]; } catch { return undefined; }
}

export function readImageSelection(storage = browserStorage('sessionStorage')) {
  const saved = storedRecord(storage, selectionKey);
  const models = saved?.models && typeof saved.models === 'object' && !Array.isArray(saved.models) ? saved.models : {};
  return {
    resourceId: typeof saved?.resourceId === 'string' ? saved.resourceId : typeof saved?.provider === 'string' ? saved.provider : '',
    models: Object.fromEntries(Object.entries(models).filter(([, value]) => typeof value === 'string')),
    settings: saved?.settings && typeof saved.settings === 'object' ? saved.settings : {},
    aspect: saved?.aspect,
  };
}

export function saveImageSelection({resourceId, models}, storage = browserStorage('sessionStorage')) {
  try {
    storage.setItem(selectionKey, JSON.stringify({...storedRecord(storage, selectionKey), resourceId, models}));
  } catch {}
}

export function selectedImageResource(rows, preferred) {
  return rows.find(row => row.id === preferred) ?? rows.find(row => row.ready) ?? rows[0];
}

export function selectedImageModel(resource, preferred) {
  const models = resource?.ready ? resource.models ?? [] : [];
  if (models.includes(preferred)) return preferred;
  return models.includes(resource?.model) ? resource.model : models[0] ?? '';
}

export function readImagePreferences(legacy, storage = browserStorage('localStorage')) {
  const persisted = persistedImagePreferences(legacy, storage);
  const pending = pendingPreferences.get(preferencesStorageKey(storage));
  return pending ? mergePendingPreferences(pending.base, pending.preferences, persisted) : persisted;
}

export function mutateImagePreferences(change, legacy, storage = browserStorage('localStorage')) {
  return withWriteLock(IMAGE_PREFERENCES_KEY, () => {
    const key = preferencesStorageKey(storage);
    const persisted = persistedImagePreferences(legacy, storage);
    const pending = pendingPreferences.get(key);
    const current = pending ? mergePendingPreferences(pending.base, pending.preferences, persisted) : persisted;
    const preferences = change(current);
    try {
      storage.setItem(IMAGE_PREFERENCES_KEY, JSON.stringify(preferences));
      pendingPreferences.delete(key);
      return {preferences, saved: true};
    } catch {
      pendingPreferences.set(key, {base: persisted, preferences});
      return {preferences, saved: false};
    }
  });
}

function persistedImagePreferences(legacy, storage) {
  return migrateImagePreferences(storedRecord(storage, IMAGE_PREFERENCES_KEY), legacy.settings, legacy.aspect);
}

function mergeChangedOptions(base, changed, latest) {
  const result = {...latest};
  for (const key of new Set([...Object.keys(base), ...Object.keys(changed)])) {
    if (Object.is(base[key], changed[key]) && Object.hasOwn(base, key) === Object.hasOwn(changed, key)) continue;
    if (Object.hasOwn(changed, key)) result[key] = changed[key];
    else delete result[key];
  }
  return result;
}

function mergeChangedOverrides(base, changed, latest) {
  const result = {...latest};
  for (const model of new Set([...Object.keys(base), ...Object.keys(changed)])) {
    if (Object.is(base[model], changed[model]) && Object.hasOwn(base, model) === Object.hasOwn(changed, model)) continue;
    if (!Object.hasOwn(changed, model)) {
      delete result[model];
      continue;
    }
    const merged = mergeChangedOptions(base[model] ?? {}, changed[model] ?? {}, latest[model] ?? {});
    if (Object.keys(merged).length) result[model] = merged;
    else delete result[model];
  }
  return result;
}

function mergeChangedPresets(base, changed, latest) {
  const before = new Map(base.map(preset => [preset.name, preset]));
  const after = new Map(changed.map(preset => [preset.name, preset]));
  const result = new Map(latest.map(preset => [preset.name, preset]));
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(name);
    const next = after.get(name);
    if (JSON.stringify(previous) === JSON.stringify(next)) continue;
    if (next) result.set(name, next);
    else result.delete(name);
  }
  return [...result.values()];
}

function mergePendingPreferences(base, changed, latest) {
  return {
    version: latest.version,
    referenceCharacterPrompt: base.referenceCharacterPrompt === changed.referenceCharacterPrompt
      ? latest.referenceCharacterPrompt : changed.referenceCharacterPrompt,
    base: mergeChangedOptions(base.base, changed.base, latest.base),
    overrides: mergeChangedOverrides(base.overrides, changed.overrides, latest.overrides),
    presets: mergeChangedPresets(base.presets, changed.presets, latest.presets),
  };
}

// Older Seedream presets and model overrides use outputFormat.
const outputFormatKeys = ['output_format', 'mimeType', 'outputFormat'];
const sharedFields = new Set([
  ...outputFormatKeys,
  'aspectRatio', 'background', 'count', 'height', 'imageSize', 'n', 'negativePrompt', 'negative_prompt',
  'quality', 'seed', 'size', 'width',
]);
const formatForMime = {'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', '': ''};
const mimeForFormat = {png: 'image/png', jpeg: 'image/jpeg', '': ''};
const qualityOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function optionRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = {};
  for (const [key, option] of Object.entries(value)) {
    if (key && (typeof option === 'string' || typeof option === 'number' || typeof option === 'boolean')) {
      record[key] = option;
    }
  }
  return record;
}

function modelRecords(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const records = {};
  for (const [key, options] of Object.entries(value)) {
    if (key && options && typeof options === 'object' && !Array.isArray(options)) {
      records[key] = optionRecord(options);
    }
  }
  return records;
}

function presetRecords(value) {
  if (!Array.isArray(value)) return [];
  return value.flatMap(preset => {
    if (!preset || typeof preset.name !== 'string' || !preset.name.trim()) return [];
    return [{
      name: preset.name.trim(),
      base: optionRecord(preset.base),
      overrides: modelRecords(preset.overrides),
    }];
  });
}

export function createImagePreferences(value = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    version: 1,
    referenceCharacterPrompt: source.referenceCharacterPrompt !== false,
    base: optionRecord(source.base),
    overrides: modelRecords(source.overrides),
    presets: presetRecords(source.presets),
  };
}

export function migrateImagePreferences(saved, legacySettings = {}, legacyAspect = '') {
  const current = createImagePreferences(saved);
  const migrated = saved?.version === 1;
  const legacy = migrated ? {} : modelRecords(legacySettings);
  const overrides = {...legacy};
  for (const [key, options] of Object.entries(current.overrides)) {
    overrides[key] = {...legacy[key], ...options};
  }
  let base = current.base;
  if (!migrated && typeof legacyAspect === 'string' && legacyAspect
    && !Object.hasOwn(base, 'aspectRatio') && !Object.hasOwn(base, 'size')) {
    base = {
      ...base,
      ...legacyImageOptions('openai', legacyAspect),
      ...legacyImageOptions('gemini', legacyAspect),
    };
  }
  return {...current, base, overrides};
}

function ratioNumber(value) {
  if (typeof value !== 'string') return undefined;
  const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)\s*$/i);
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : undefined;
}

function ratioText(value) {
  const ratio = ratioNumber(value);
  if (!ratio) return '';
  const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)\s*$/i);
  const width = Number(match[1]);
  const height = Number(match[2]);
  const divisor = greatestCommonDivisor(width, height);
  return divisor ? `${width / divisor}:${height / divisor}` : `${ratio}:1`;
}

function greatestCommonDivisor(left, right) {
  let a = Math.round(left * 1000);
  let b = Math.round(right * 1000);
  while (b) [a, b] = [b, a % b];
  return a / 1000;
}

function valuesByKey(caps, values, hasReferences) {
  return new Map(imageOptionFields(caps, values, hasReferences).map(field => [field.key, field]));
}

function nearestNumericOption(value, options) {
  const number = Number(value);
  const candidates = options.map(([option]) => [option, Number(option)]).filter(([, candidate]) => Number.isFinite(candidate));
  if (!Number.isFinite(number) || !candidates.length) return undefined;
  return candidates.reduce((nearest, candidate) => Math.abs(candidate[1] - number) < Math.abs(nearest[1] - number) ? candidate : nearest)[0];
}

function sizeDimensions(value) {
  if (typeof value !== 'string') return undefined;
  const match = value.match(/^\s*(\d+)\s*x\s*(\d+)\s*$/i);
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

function optionScale(value) {
  if (typeof value !== 'string') return Number(value);
  const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*(k)?\s*$/i);
  if (!match) return Number.NaN;
  const number = Number(match[1]);
  return match[2] ? number * 1024 : number;
}

function closestChoice(value, options, key) {
  const optionValues = options.map(([option]) => option);
  const exact = optionValues.find(option => String(option) === String(value));
  if (exact !== undefined) return exact;

  if (key === 'size') {
    const target = sizeDimensions(String(value));
    if (target) {
      const candidates = options.flatMap(([option]) => {
        const dimensions = sizeDimensions(option);
        return dimensions ? [{option, dimensions}] : [];
      });
      if (candidates.length) {
        const [width, height] = target;
        return candidates.reduce((nearest, candidate) => {
          const [candidateWidth, candidateHeight] = candidate.dimensions;
          const distance = Math.hypot(Math.log(width / candidateWidth), Math.log(height / candidateHeight));
          return distance < nearest.distance ? {...candidate, distance} : nearest;
        }, {...candidates[0], distance: Number.POSITIVE_INFINITY}).option;
      }
    }
  }

  const ratio = ratioNumber(String(value));
  if (ratio) {
    const candidates = options.flatMap(([option]) => {
      const candidateRatio = ratioNumber(String(option)) ?? (sizeDimensions(String(option))?.[0] / sizeDimensions(String(option))?.[1]);
      return Number.isFinite(candidateRatio) ? [{option, ratio: candidateRatio}] : [];
    });
    if (candidates.length) {
      return candidates.reduce((nearest, candidate) => {
        const distance = Math.abs(Math.log(ratio / candidate.ratio));
        return distance < nearest.distance ? {...candidate, distance} : nearest;
      }, {...candidates[0], distance: Number.POSITIVE_INFINITY}).option;
    }
  }

  if (key === 'imageSize') {
    const target = optionScale(String(value));
    const candidates = options.flatMap(([option]) => {
      const scale = optionScale(option);
      return Number.isFinite(scale) ? [{option, scale}] : [];
    });
    if (Number.isFinite(target) && candidates.length) {
      return candidates.reduce((nearest, candidate) => {
        return Math.abs(target - candidate.scale) < Math.abs(target - nearest.scale) ? candidate : nearest;
      }).option;
    }
  }

  if (key === 'quality' || key === 'thinkingLevel') {
    const target = qualityOrder.indexOf(String(value).toLowerCase());
    if (target >= 0) {
      const candidates = options.flatMap(([option]) => {
        const index = qualityOrder.indexOf(String(option).toLowerCase());
        return index < 0 ? [] : [{option, index}];
      });
      if (candidates.length) {
        return candidates.reduce((nearest, candidate) => Math.abs(target - candidate.index) < Math.abs(target - nearest.index) ? candidate : nearest).option;
      }
    }
  }

  const numeric = nearestNumericOption(value, options);
  if (numeric !== undefined) return numeric;
  return optionValues.find(option => option === '') ?? optionValues[0];
}

function clampRange(value, field) {
  if (value === '') return '';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return field.min;
  const steps = Math.round((numeric - field.min) / field.step);
  const rounded = field.min + steps * field.step;
  const precision = (String(field.step).split('.')[1] || '').length;
  return Math.max(field.min, Math.min(field.max, Number(rounded.toFixed(precision))));
}

function dimensionForRatio(caps, ratio, values, hasReferences) {
  const fields = valuesByKey(caps, values, hasReferences);
  const size = fields.get('size');
  if (!size?.values) return undefined;
  const choices = size.values.filter(([value]) => sizeDimensions(value));
  const numericRatio = ratioNumber(ratio);
  if (!numericRatio || !choices.length) return undefined;
  return choices.reduce((nearest, [value]) => {
    const [width, height] = sizeDimensions(value);
    const distance = Math.abs(Math.log(numericRatio / (width / height)));
    return distance < nearest.distance ? {value, distance} : nearest;
  }, {value: choices[0][0], distance: Number.POSITIVE_INFINITY}).value;
}

function outputFormatKey(caps) {
  return caps.outputFormatField ?? (caps.format === 'openai' ? 'output_format' : 'mimeType');
}

function translateOutputFormat(options, target) {
  if (Object.hasOwn(options, target)) return options[target];
  for (const key of outputFormatKeys) {
    if (!Object.hasOwn(options, key)) continue;
    const value = options[key];
    if (target === 'mimeType') return Object.hasOwn(mimeForFormat, value) ? mimeForFormat[value] : undefined;
    if (key !== 'mimeType') return value;
    if (Object.hasOwn(formatForMime, value)) return formatForMime[value];
  }
  return undefined;
}

function aliasOptions(values, overrides, caps, hasReferences) {
  const result = {...values};
  if (Object.hasOwn(result, 'count') && !Object.hasOwn(result, 'n')) result.n = result.count;
  if (Object.hasOwn(result, 'aspectRatio')) result.aspectRatio = ratioText(String(result.aspectRatio)) || result.aspectRatio;

  const formatKey = outputFormatKey(caps);
  const formatOptions = outputFormatKeys.some(key => Object.hasOwn(overrides, key)) ? overrides : values;
  const format = translateOutputFormat(formatOptions, formatKey);
  for (const key of outputFormatKeys) delete result[key];
  if (format !== undefined) result[formatKey] = format;
  if (caps.format !== 'openai' && !Object.hasOwn(result, 'aspectRatio') && result.size && result.size !== 'custom') {
    result.aspectRatio = ratioText(String(result.size));
  }
  if (['openai', 'novelai'].includes(caps.format) && result.aspectRatio
    && (!Object.hasOwn(result, 'size') || (result.size === 'custom' && !caps.flexible))) {
    const size = dimensionForRatio(caps, result.aspectRatio, result, hasReferences);
    if (size) result.size = size;
  }
  return result;
}

function adjustmentFor(field, value, next) {
  return {key: field.key, from: value, to: next, label: field.label};
}

function presetError(code) {
  return Object.assign(new Error(code), {code});
}

function adjustmentLabel(key) {
  const labels = {
    aspectRatio: '画幅', background: '背景', count: '图片数量', height: '尺寸与方向', imageSize: '分辨率',
    mimeType: '输出格式', n: '图片数量', negativePrompt: '负面提示词', negative_prompt: '负面提示词',
    output_format: '输出格式', outputFormat: '输出格式', quality: '画质', seed: '随机种子', size: '尺寸与方向', width: '尺寸与方向',
  };
  return labels[key] ? t(labels[key]) : '';
}

function isMeaningfulBaseValue(key, value) {
  if (value === undefined || value === null || value === '') return false;
  return !(['count', 'n'].includes(key) && Number(value) === 1);
}

function droppedBaseAdjustments(base, overrides, caps, fields, values, adjusted) {
  const supported = new Map(fields.map(field => [field.key, field]));
  const sizeKey = ['openai', 'novelai'].includes(caps.format) ? 'size' : 'aspectRatio';
  const aliases = {aspectRatio: sizeKey, count: 'n', size: sizeKey};
  const alreadyAdjusted = new Set(adjusted.map(item => item.key));
  const dropped = [];
  for (const [key, value] of Object.entries(base)) {
    if (!sharedFields.has(key) || !isMeaningfulBaseValue(key, value)) continue;
    if ((key === 'width' || key === 'height')
      && (caps.format !== 'openai' || (base.size === 'custom' && alreadyAdjusted.has('size')))) continue;
    const outputFormat = outputFormatKeys.includes(key);
    const target = outputFormat ? outputFormatKey(caps) : aliases[key] ?? key;
    const aliasKeys = key === 'size' || key === 'aspectRatio' ? ['size', 'aspectRatio']
      : outputFormat ? outputFormatKeys
        : key === 'count' || key === 'n' ? ['count', 'n'] : [key];
    const overridden = aliasKeys.some(alias => Object.hasOwn(overrides, alias));
    const applied = supported.has(target) && Object.hasOwn(values, target);
    if (overridden || applied || alreadyAdjusted.has(target)) continue;
    dropped.push({key: target, from: value, to: null, label: adjustmentLabel(key), unsupported: true});
    alreadyAdjusted.add(target);
  }
  return dropped;
}

export function resolveImagePreference(value, modelKey, caps, hasReferences = false) {
  const state = createImagePreferences(value);
  if (!caps || typeof modelKey !== 'string' || !modelKey) return {values: {}, adjusted: []};

  const modelOverrides = state.overrides[modelKey] ?? {};
  const source = {...state.base, ...modelOverrides};
  const merged = aliasOptions(source, modelOverrides, caps, hasReferences);
  const adjusted = [];
  if (['openai', 'novelai'].includes(caps.format) && source.aspectRatio && merged.size
    && (!source.size || (source.size === 'custom' && !caps.flexible))) {
    const requestedRatio = ratioNumber(String(source.aspectRatio));
    const dimensions = sizeDimensions(merged.size);
    const resolvedRatio = dimensions ? dimensions[0] / dimensions[1] : undefined;
    if (requestedRatio && Number.isFinite(resolvedRatio) && Math.abs(requestedRatio - resolvedRatio) > 0.0001) {
      const field = imageOptionFields(caps, merged, hasReferences).find(item => item.key === 'size');
      adjusted.push({key: 'size', from: source.aspectRatio, to: merged.size, label: field?.label ?? ''});
    }
  }
  let fields = [];
  for (let pass = 0; pass < 2; pass++) {
    fields = imageOptionFields(caps, merged, hasReferences);
    let changed = false;
    for (const field of fields) {
      if (!Object.hasOwn(merged, field.key) || merged[field.key] === undefined) continue;
      const current = merged[field.key];
      if (field.key === 'aspectRatio' && current === '' && field.defaultValue !== undefined) continue;
      let next = current;
      if (field.values) next = closestChoice(current, field.values, field.key);
      else if (Number.isFinite(field.min) && Number.isFinite(field.max) && Number.isFinite(field.step)) next = clampRange(current, field);
      if (String(next) !== String(current)) {
        merged[field.key] = next;
        adjusted.push(adjustmentFor(field, current, next));
        changed = true;
      }
    }
    if (!changed) break;
  }

  fields = imageOptionFields(caps, merged, hasReferences);
  adjusted.push(...droppedBaseAdjustments(state.base, modelOverrides, caps, fields, merged, adjusted));
  const supported = new Set(fields.map(field => field.key));
  const values = Object.fromEntries(Object.entries(merged).filter(([key]) => supported.has(key)));
  for (const {key, defaultValue} of fields) {
    if (defaultValue !== undefined && (values[key] === undefined || values[key] === '')) {
      values[key] = defaultValue;
    }
  }
  if (Object.hasOwn(values, 'count') && !Object.hasOwn(values, 'n')) values.n = values.count;
  delete values.count;
  return {values, adjusted};
}

export function updateImagePreference(value, modelKey, field, option, caps) {
  const state = createImagePreferences(value);
  if (typeof modelKey !== 'string' || !modelKey || typeof field !== 'string' || !field) return state;

  const overrides = {...state.overrides, [modelKey]: {...(state.overrides[modelKey] ?? {})}};
  const base = {...state.base};
  const shared = sharedFields.has(field);
  if (outputFormatKeys.includes(field)) {
    for (const key of outputFormatKeys) {
      delete base[key];
      delete overrides[modelKey][key];
    }
    base[field === 'outputFormat' ? 'output_format' : field] = option;
  } else if (shared) {
    base[field] = option;
    delete overrides[modelKey][field];
    if (field === 'count') {
      base.n = option;
      delete overrides[modelKey].n;
    } else if (field === 'n') {
      delete overrides[modelKey].count;
    } else if (field === 'size') {
      base.aspectRatio = option === '' ? '' : ratioText(String(option)) || base.aspectRatio;
    } else if (field === 'aspectRatio') {
      base.aspectRatio = ratioText(String(option)) || option;
      if (caps?.format !== 'openai') delete base.size;
      delete overrides[modelKey].size;
    } else if (field === 'width' || field === 'height') {
      const width = field === 'width' ? option : (overrides[modelKey].width ?? base.width);
      const height = field === 'height' ? option : (overrides[modelKey].height ?? base.height);
      if ((overrides[modelKey].size ?? base.size) === 'custom' && Number(width) > 0 && Number(height) > 0) {
        base.aspectRatio = ratioText(`${width}x${height}`);
      }
    }
  } else {
    overrides[modelKey][field] = option;
  }

  if (!Object.keys(overrides[modelKey]).length) delete overrides[modelKey];
  return {...state, base, overrides};
}

export function setReferenceCharacterPrompt(value, enabled) {
  return {...createImagePreferences(value), referenceCharacterPrompt: enabled === true};
}

export function saveImagePreset(value, name) {
  const state = createImagePreferences(value);
  const label = typeof name === 'string' ? name.trim() : '';
  if (!label) throw presetError('preset-name-required');
  if (state.presets.some(item => item.name === label)) throw presetError('preset-name-exists');
  const preset = {name: label, base: {...state.base}, overrides: modelRecords(state.overrides)};
  return {...state, presets: [...state.presets, preset]};
}

export function renameImagePreset(value, oldName, newName) {
  const state = createImagePreferences(value);
  const name = typeof newName === 'string' ? newName.trim() : '';
  const index = state.presets.findIndex(item => item.name === oldName);
  if (!name) throw presetError('preset-name-required');
  if (index < 0) throw presetError('preset-not-found');
  if (state.presets.some(item => item.name === name && item.name !== oldName)) throw presetError('preset-name-exists');
  const presets = [...state.presets];
  presets[index] = {...presets[index], name};
  return {...state, presets};
}

export function deleteImagePreset(value, name) {
  const state = createImagePreferences(value);
  const presets = state.presets.filter(item => item.name !== name);
  if (presets.length === state.presets.length) throw presetError('preset-not-found');
  return {...state, presets};
}

export function applyImagePreset(value, name) {
  const state = createImagePreferences(value);
  const preset = state.presets.find(item => item.name === name);
  if (!preset) throw presetError('preset-not-found');
  return {...state, base: {...preset.base}, overrides: modelRecords(preset.overrides)};
}
