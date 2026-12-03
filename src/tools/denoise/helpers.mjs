// Adapted from GPT-anime-denoise-web by hhxki, MIT, Copyright (c) 2026 CXP-2024; see vendor/gpt-anime-denoise/LICENSE.

export const DENOISE_LIMITS = Object.freeze({
  maximumFileBytes: 1024 ** 3,
  minimumSide: 16,
  maximumSide: 16_384,
  maximumPixels: 16_777_216,
  minimumRatio: 0.3,
  maximumRatio: 1,
  ratioStep: 0.05,
  maximumLambda: 0.005,
  lambdaStep: 0.0001,
  tileSize: 128,
  halo: 96,
});

export const DENOISE_PRESETS = Object.freeze([
  Object.freeze({ id: 'gentle', ratio: 0.8, lambda: 0.0006 }),
  Object.freeze({ id: 'recommended', ratio: 0.6, lambda: 0.001 }),
  Object.freeze({ id: 'strong', ratio: 0.45, lambda: 0.0018 }),
]);

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
const nearestInteger = (value) => Math.round(value + Number.EPSILON * Math.max(1, Math.abs(value)) * 4);

export function normalizeDenoiseParameters(ratio, lambda) {
  if (!Number.isFinite(ratio) || !Number.isFinite(lambda)) {
    throw new TypeError('Denoise parameters must be finite numbers');
  }

  const boundedRatioPercent = clamp(ratio * 100, 30, 100);
  const steppedRatioPercent = 30 + nearestInteger((boundedRatioPercent - 30) / 5) * 5;
  const boundedLambdaUnits = clamp(lambda * 10_000, 0, 50);

  return {
    ratio: steppedRatioPercent / 100,
    lambda: nearestInteger(boundedLambdaUnits) / 10_000,
  };
}

export function validateDenoiseParameters(ratio, lambda) {
  if (!Number.isFinite(ratio) || !Number.isFinite(lambda)) {
    throw new RangeError('Denoise parameters must be finite numbers');
  }
  if (ratio < DENOISE_LIMITS.minimumRatio || ratio > DENOISE_LIMITS.maximumRatio) {
    throw new RangeError('Denoise ratio is outside the supported range');
  }
  if (lambda < 0 || lambda > DENOISE_LIMITS.maximumLambda) {
    throw new RangeError('Denoise strength is outside the supported range');
  }
  if (!isStepValue(ratio, DENOISE_LIMITS.minimumRatio, DENOISE_LIMITS.ratioStep)
    || !isStepValue(lambda, 0, DENOISE_LIMITS.lambdaStep)) {
    throw new RangeError('Denoise parameters must match their supported steps');
  }
  return true;
}

function isStepValue(value, start, step) {
  const units = (value - start) / step;
  return Math.abs(units - Math.round(units)) < 1e-7;
}

export function getImageLimitError(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return 'invalid';
  if (width < DENOISE_LIMITS.minimumSide || height < DENOISE_LIMITS.minimumSide) return 'minimum';
  if (width > DENOISE_LIMITS.maximumSide || height > DENOISE_LIMITS.maximumSide) return 'side';
  if (width * height > DENOISE_LIMITS.maximumPixels) return 'pixels';
  return null;
}

export function validateDenoiseDimensions(width, height) {
  const code = getImageLimitError(width, height);
  if (code) {
    const error = new RangeError(`Image dimensions are outside supported limits (${code})`);
    error.code = code;
    throw error;
  }
  return { width, height };
}

export function getFileLimitError(size) {
  if (!Number.isFinite(size) || size < 0) return 'invalid';
  return size > DENOISE_LIMITS.maximumFileBytes ? 'file-size' : null;
}

export function createTilePlan(width, height, tileSize = DENOISE_LIMITS.tileSize, halo = DENOISE_LIMITS.halo) {
  if (![width, height, tileSize, halo].every(Number.isInteger) || width < 1 || height < 1 || tileSize < 1 || halo < 0) {
    throw new RangeError('Tile dimensions must be positive integers and halo must be non-negative');
  }

  const plan = [];
  for (let y = 0; y < height; y += tileSize) {
    for (let x = 0; x < width; x += tileSize) {
      const x1 = Math.min(width, x + tileSize);
      const y1 = Math.min(height, y + tileSize);
      plan.push({
        x,
        y,
        width: x1 - x,
        height: y1 - y,
        x0: Math.max(0, x - halo),
        y0: Math.max(0, y - halo),
        x1: Math.min(width, x1 + halo),
        y1: Math.min(height, y1 + halo),
      });
    }
  }
  return plan;
}

export function getOutputSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Image dimensions must be positive integers');
  }
  return { width, height };
}

export function mapTileCoreToOutput(tile, sourceWidth, sourceHeight, outputWidth, outputHeight) {
  if (![sourceWidth, sourceHeight, outputWidth, outputHeight].every(Number.isInteger)
    || sourceWidth < 1 || sourceHeight < 1 || outputWidth < 1 || outputHeight < 1
    || !tile || ![tile.x, tile.y, tile.width, tile.height].every(Number.isInteger)
    || tile.x < 0 || tile.y < 0 || tile.width < 1 || tile.height < 1
    || tile.x + tile.width > sourceWidth || tile.y + tile.height > sourceHeight) {
    throw new RangeError('Tile and image dimensions are invalid');
  }

  return {
    left: Math.round(tile.x * outputWidth / sourceWidth),
    top: Math.round(tile.y * outputHeight / sourceHeight),
    right: Math.round((tile.x + tile.width) * outputWidth / sourceWidth),
    bottom: Math.round((tile.y + tile.height) * outputHeight / sourceHeight),
  };
}

export function denoisedFilename(sourceName, historyIdentity = null) {
  if (historyIdentity && historyIdentity.seed != null && historyIdentity.n != null) {
    const seed = sanitizeFilenamePart(historyIdentity.seed);
    const number = sanitizeFilenamePart(historyIdentity.n);
    return `moonlight-${seed}-${number}-denoised.png`;
  }

  const cleanName = String(sourceName ?? '')
    .replace(/\.[^.]*$/, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .trim();
  return `${cleanName || 'image'}-denoised.png`;
}

function sanitizeFilenamePart(value) {
  return String(value).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim() || '0';
}

