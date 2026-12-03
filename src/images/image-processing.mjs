const presets = new Set(['gentle', 'recommended', 'strong', 'custom']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function imageProcessingRecord(value) {
  if (!isObject(value) || value.kind !== 'denoise' || !presets.has(value.preset)
    || !Number.isFinite(value.ratio) || value.ratio < 0.3 || value.ratio > 1
    || !Number.isFinite(value.lambda) || value.lambda < 0 || value.lambda > 0.005
    || !isObject(value.source) || typeof value.source.id !== 'string' || value.source.id.length > 256
    || !Number.isSafeInteger(value.source.frameIndex) || value.source.frameIndex < 0) return undefined;

  return {
    kind: 'denoise',
    preset: value.preset,
    ratio: value.ratio,
    lambda: value.lambda,
    source: {id: value.source.id, frameIndex: value.source.frameIndex},
  };
}
