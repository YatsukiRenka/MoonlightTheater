import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DENOISE_LIMITS,
  DENOISE_PRESETS,
  createTilePlan,
  denoisedFilename,
  getFileLimitError,
  getImageLimitError,
  getOutputSize,
  mapTileCoreToOutput,
  normalizeDenoiseParameters,
  validateDenoiseDimensions,
  validateDenoiseParameters,
} from './helpers.mjs';

test('denoise presets match the published ratio and smoothing values', () => {
  assert.deepEqual(DENOISE_PRESETS, [
    { id: 'gentle', ratio: 0.8, lambda: 0.0006 },
    { id: 'recommended', ratio: 0.6, lambda: 0.001 },
    { id: 'strong', ratio: 0.45, lambda: 0.0018 },
  ]);
  assert.deepEqual(DENOISE_PRESETS[1], { id: 'recommended', ratio: 0.6, lambda: 0.001 });
});

test('custom parameters clamp to ranges and snap to input steps', () => {
  assert.deepEqual(normalizeDenoiseParameters(0.624, 0.00016), { ratio: 0.6, lambda: 0.0002 });
  assert.deepEqual(normalizeDenoiseParameters(0.425, 0.00015), { ratio: 0.45, lambda: 0.0002 });
  assert.deepEqual(normalizeDenoiseParameters(-2, 0.01), { ratio: 0.3, lambda: 0.005 });
  assert.deepEqual(normalizeDenoiseParameters(2, -1), { ratio: 1, lambda: 0 });
  assert.throws(() => normalizeDenoiseParameters(Number.NaN, 0.001), TypeError);
  assert.equal(validateDenoiseParameters(0.45, 0.005), true);
  assert.throws(() => validateDenoiseParameters(0.25, 0.001), RangeError);
  assert.throws(() => validateDenoiseParameters(0.6, 0.00015), RangeError);
});

test('image limits enforce minimum, side maximum, and total pixel count', () => {
  assert.equal(getImageLimitError(15, 16), 'minimum');
  assert.equal(getImageLimitError(16, 16), null);
  assert.equal(getImageLimitError(16_385, 16), 'side');
  assert.equal(getImageLimitError(4096, 4096), null);
  assert.equal(getImageLimitError(4097, 4096), 'pixels');
  assert.equal(getImageLimitError(0, 16), 'invalid');
  assert.deepEqual(validateDenoiseDimensions(16, 16), { width: 16, height: 16 });
  assert.throws(() => validateDenoiseDimensions(15, 16), (error) => error.code === 'minimum');
  assert.equal(DENOISE_LIMITS.maximumPixels, 16_777_216);
});

test('file-size guard allows one GiB and rejects larger inputs', () => {
  assert.equal(getFileLimitError(DENOISE_LIMITS.maximumFileBytes), null);
  assert.equal(getFileLimitError(DENOISE_LIMITS.maximumFileBytes + 1), 'file-size');
  assert.equal(getFileLimitError(-1), 'invalid');
});

test('super-resolution tile plan covers each pixel once and clips halo at edges', () => {
  const width = 300;
  const height = 260;
  const tiles = createTilePlan(width, height);
  assert.equal(tiles.length, 9);
  assert.deepEqual(tiles[0], {
    x: 0, y: 0, width: 128, height: 128,
    x0: 0, y0: 0, x1: 224, y1: 224,
  });
  assert.deepEqual(tiles.at(-1), {
    x: 256, y: 256, width: 44, height: 4,
    x0: 160, y0: 160, x1: 300, y1: 260,
  });

  const coverage = new Uint8Array(width * height);
  for (const tile of tiles) {
    for (let y = tile.y; y < tile.y + tile.height; y++) {
      for (let x = tile.x; x < tile.x + tile.width; x++) coverage[y * width + x]++;
    }
  }
  assert.ok(coverage.every((count) => count === 1));
});

test('result image keeps source dimensions', () => {
  assert.deepEqual(getOutputSize(1920, 1080), { width: 1920, height: 1080 });
  assert.throws(() => getOutputSize(0, 1080), RangeError);
});

test('mapped tile cores cover every output pixel once after resize', () => {
  const sourceWidth = 300;
  const sourceHeight = 260;
  const outputWidth = 1001;
  const outputHeight = 703;
  const coverage = new Uint8Array(outputWidth * outputHeight);

  for (const tile of createTilePlan(sourceWidth, sourceHeight)) {
    const bounds = mapTileCoreToOutput(tile, sourceWidth, sourceHeight, outputWidth, outputHeight);
    for (let y = bounds.top; y < bounds.bottom; y++) {
      for (let x = bounds.left; x < bounds.right; x++) coverage[y * outputWidth + x]++;
    }
  }

  assert.ok(coverage.every((count) => count === 1));
  assert.deepEqual(mapTileCoreToOutput({ x: 256, y: 128, width: 44, height: 128 },
    sourceWidth, sourceHeight, outputWidth, outputHeight), {
    left: 854, top: 346, right: 1001, bottom: 692,
  });
});

test('denoised filenames use source names or history seed and frame number', () => {
  assert.equal(denoisedFilename('painting.webp'), 'painting-denoised.png');
  assert.equal(denoisedFilename('landscape', { seed: '4281', n: 3 }), 'moonlight-4281-3-denoised.png');
  assert.equal(denoisedFilename('bad/name.png'), 'bad-name-denoised.png');
  assert.equal(denoisedFilename('', null), 'image-denoised.png');
});
