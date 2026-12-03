// Adapted from GPT-anime-denoise-web by hhxki, MIT, Copyright (c) 2026 CXP-2024; see vendor/gpt-anime-denoise/LICENSE.

import * as ort from '../../../vendor/onnxruntime-web/ort.webgpu.bundle.min.mjs';
import { createTilePlan, getFileLimitError, getImageLimitError, getOutputSize, mapTileCoreToOutput, validateDenoiseParameters } from './helpers.mjs';
import { releaseGpuL0, smoothLarge } from './gpu-l0.mjs';

ort.env.wasm.wasmPaths = {
  wasm: new URL('../../../vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url).href,
};
ort.env.wasm.numThreads = 1;

const modelUrl = new URL('../../../vendor/real-esrgan/esrgan.onnx', import.meta.url);
const maximumCachedRgbBytes = 96 * 1024 * 1024;
let session;
let sessionPromise;
let superResolutionCache;
let isRunning = false;
let disposeAfterRun = false;
let currentStage = null;

function progress(stage, done, total) {
  currentStage = stage;
  self.postMessage({ type: 'progress', stage, done, total });
}

function codedError(message, code = 'failed') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function dimensionsError(code) {
  const message = {
    invalid: 'Image dimensions are invalid.',
    minimum: 'Image must be at least 16 by 16 pixels.',
    side: 'Image side exceeds 16384 pixels.',
    pixels: 'Image exceeds 16777216 pixels.',
  }[code] ?? 'Image dimensions are invalid.';
  const error = codedError(message);
  error.detail = code;
  return error;
}

function classifyError(error) {
  if (['gpu-unavailable', 'gpu-lost', 'out-of-memory'].includes(error?.code)) return error.code;
  const message = String(error?.message ?? error).toLowerCase();
  if (/out of memory|out-of-memory|allocation failed|failed to allocate|cannot allocate|failed to create.*(?:buffer|texture)/.test(message)) {
    return 'out-of-memory';
  }
  if (/device.{0,24}(lost|destroyed)|(?:lost|destroyed).{0,24}device|gpu.{0,24}lost/.test(message)) {
    return 'gpu-lost';
  }
  if (error?.name === 'OperationError' && ['super-resolution', 'smooth'].includes(currentStage)) {
    return 'gpu-lost';
  }
  if (error?.name === 'OperationError' && currentStage === 'model') return 'gpu-unavailable';
  if (/webgpu (is )?unavailable|no webgpu adapter|webgpu.{0,30}(unsupported|not available|not supported)/.test(message)) {
    return 'gpu-unavailable';
  }
  return 'failed';
}

async function readModelBytes() {
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error(`Model request failed with HTTP ${response.status}`);

  const totalBytes = Number(response.headers.get('content-length')) || 0;
  progress('model', 0, totalBytes);
  if (!response.body?.getReader) {
    const bytes = await response.arrayBuffer();
    progress('model', bytes.byteLength, totalBytes || bytes.byteLength);
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let loadedBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loadedBytes += value.byteLength;
    progress('model', loadedBytes, totalBytes);
  }

  const bytes = new Uint8Array(loadedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  progress('model', loadedBytes, totalBytes || loadedBytes);
  return bytes.buffer;
}

async function loadSession() {
  if (!navigator.gpu) throw codedError('WebGPU is unavailable', 'gpu-unavailable');
  progress('model', 0, 0);
  let adapter;
  try {
    adapter = await navigator.gpu.requestAdapter();
  } catch (error) {
    throw codedError(error?.message || 'Could not request a WebGPU adapter', 'gpu-unavailable');
  }
  if (!adapter) throw codedError('No WebGPU adapter is available', 'gpu-unavailable');

  const modelBytes = await readModelBytes();
  const loadedSession = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['webgpu'],
    graphOptimizationLevel: 'all',
  });
  progress('model', modelBytes.byteLength, modelBytes.byteLength);
  return loadedSession;
}

async function getSession() {
  if (session) return session;
  if (!sessionPromise) {
    sessionPromise = loadSession().then((loadedSession) => {
      session = loadedSession;
      return loadedSession;
    }).finally(() => {
      sessionPromise = null;
    });
  }
  return sessionPromise;
}

async function decodeSource(file, ratio) {
  let bitmap = await createImageBitmap(file);
  let alphaCanvas;
  let smallCanvas;
  try {
    const { width, height } = bitmap;
    const limitError = getImageLimitError(width, height);
    if (limitError) throw dimensionsError(limitError);

    alphaCanvas = new OffscreenCanvas(width, height);
    const alphaContext = alphaCanvas.getContext('2d', { willReadFrequently: true });
    if (!alphaContext) throw new Error('Could not create an image canvas');
    alphaContext.drawImage(bitmap, 0, 0);
    let sourcePixels = alphaContext.getImageData(0, 0, width, height);
    const alpha = new Uint8Array(width * height);
    for (let pixel = 0; pixel < alpha.length; pixel++) {
      alpha[pixel] = sourcePixels.data[pixel * 4 + 3];
    }
    sourcePixels = null;
    alphaCanvas.width = 1;
    alphaCanvas.height = 1;

    const smallWidth = Math.max(1, Math.round(width * ratio));
    const smallHeight = Math.max(1, Math.round(height * ratio));
    smallCanvas = new OffscreenCanvas(smallWidth, smallHeight);
    const smallContext = smallCanvas.getContext('2d', { willReadFrequently: true });
    if (!smallContext) throw new Error('Could not create a resized image canvas');
    smallContext.drawImage(bitmap, 0, 0, smallWidth, smallHeight);
    const inputPixels = smallContext.getImageData(0, 0, smallWidth, smallHeight).data;
    bitmap.close();
    bitmap = null;

    return { width, height, smallWidth, smallHeight, alpha, smallCanvas, inputPixels };
  } catch (error) {
    bitmap?.close();
    if (alphaCanvas) {
      alphaCanvas.width = 1;
      alphaCanvas.height = 1;
    }
    if (smallCanvas) {
      smallCanvas.width = 1;
      smallCanvas.height = 1;
    }
    throw error;
  }
}

async function cacheKeyFor(source, ratio) {
  const digest = await crypto.subtle.digest('SHA-256', source.inputPixels.buffer);
  const hash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
  return `${source.width}x${source.height}:${source.smallWidth}x${source.smallHeight}:${ratio}:${hash}`;
}

function sampleOutput(output, tile, source, targetWidth, targetHeight, rgb) {
  const [batch, channels, outputHeight, outputWidth] = output.dims;
  if (batch !== 1 || channels !== 3 || outputWidth !== (tile.x1 - tile.x0) * 4
    || outputHeight !== (tile.y1 - tile.y0) * 4) {
    throw new Error('Super-resolution model returned unexpected dimensions');
  }

  const bounds = mapTileCoreToOutput(tile, source.smallWidth, source.smallHeight, targetWidth, targetHeight);
  const data = output.data;
  const scaleX = source.smallWidth * 4 / targetWidth;
  const scaleY = source.smallHeight * 4 / targetHeight;

  for (let y = bounds.top; y < bounds.bottom; y++) {
    const sourceY = Math.max(0, Math.min(outputHeight - 1, (y + 0.5) * scaleY - 0.5 - tile.y0 * 4));
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(y0 + 1, outputHeight - 1);
    const fy = sourceY - y0;
    for (let x = bounds.left; x < bounds.right; x++) {
      const sourceX = Math.max(0, Math.min(outputWidth - 1, (x + 0.5) * scaleX - 0.5 - tile.x0 * 4));
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(x0 + 1, outputWidth - 1);
      const fx = sourceX - x0;
      const target = (y * targetWidth + x) * 3;
      for (let channel = 0; channel < 3; channel++) {
        const plane = channel * outputWidth * outputHeight;
        const topLeft = outputValue(data[plane + y0 * outputWidth + x0]);
        const topRight = outputValue(data[plane + y0 * outputWidth + x1]);
        const bottomLeft = outputValue(data[plane + y1 * outputWidth + x0]);
        const bottomRight = outputValue(data[plane + y1 * outputWidth + x1]);
        const topValue = topLeft * (1 - fx) + topRight * fx;
        const bottomValue = bottomLeft * (1 - fx) + bottomRight * fx;
        rgb[target + channel] = topValue * (1 - fy) + bottomValue * fy;
      }
    }
  }
}

function outputValue(value) {
  return Math.max(0, Math.min(1, value));
}

async function runSuperResolution(source, key) {
  const net = await getSession();
  const { width, height, smallWidth, smallHeight, inputPixels } = source;
  const rgb = new Float32Array(width * height * 3);
  const tiles = createTilePlan(smallWidth, smallHeight);
  progress('super-resolution', 0, tiles.length);

  for (let index = 0; index < tiles.length; index++) {
    const tile = tiles[index];
    const tileWidth = tile.x1 - tile.x0;
    const tileHeight = tile.y1 - tile.y0;
    const tilePixelCount = tileWidth * tileHeight;
    const data = new Float32Array(tilePixelCount * 3);
    for (let y = 0; y < tileHeight; y++) {
      for (let x = 0; x < tileWidth; x++) {
        const sourcePixel = ((tile.y0 + y) * smallWidth + tile.x0 + x) * 4;
        const tilePixel = y * tileWidth + x;
        for (let channel = 0; channel < 3; channel++) {
          data[channel * tilePixelCount + tilePixel] = inputPixels[sourcePixel + channel] / 255;
        }
      }
    }

    const tensor = new ort.Tensor('float32', data, [1, 3, tileHeight, tileWidth]);
    let outputs;
    try {
      outputs = await net.run({ input: tensor });
      const output = outputs.output;
      if (!output?.dims || !output?.data) throw new Error('Super-resolution model returned no output');
      sampleOutput(output, tile, source, width, height, rgb);
    } finally {
      tensor.dispose();
      for (const output of Object.values(outputs ?? {})) output?.dispose?.();
    }
    progress('super-resolution', index + 1, tiles.length);
  }

  source.smallCanvas.width = 1;
  source.smallCanvas.height = 1;
  source.inputPixels = null;
  superResolutionCache = rgb.byteLength <= maximumCachedRgbBytes ? { key, rgb } : null;
  return rgb;
}

async function resolveSuperResolution(source, ratio) {
  const key = await cacheKeyFor(source, ratio);
  if (superResolutionCache?.key === key) {
    source.smallCanvas.width = 1;
    source.smallCanvas.height = 1;
    source.inputPixels = null;
    return superResolutionCache.rgb.slice();
  }

  superResolutionCache = null;
  return runSuperResolution(source, key);
}

async function makePng(rgb, alpha, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create the result canvas');
  const imageData = context.createImageData(width, height);
  const pixels = imageData.data;
  for (let pixel = 0; pixel < alpha.length; pixel++) {
    const input = pixel * 3;
    const output = pixel * 4;
    pixels[output] = Math.round(outputValue(rgb[input]) * 255);
    pixels[output + 1] = Math.round(outputValue(rgb[input + 1]) * 255);
    pixels[output + 2] = Math.round(outputValue(rgb[input + 2]) * 255);
    pixels[output + 3] = alpha[pixel];
  }

  context.putImageData(imageData, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  canvas.width = 1;
  canvas.height = 1;
  return blob;
}

async function processImage(message) {
  const { file, ratio, lambda } = message;
  validateDenoiseParameters(ratio, lambda);
  if (!(file instanceof Blob)) throw codedError('Denoise input must be a Blob');
  const fileError = getFileLimitError(file.size);
  if (fileError) throw codedError('Source file exceeds the 1 GiB limit');

  const source = await decodeSource(file, ratio);
  try {
    let rgb = await resolveSuperResolution(source, ratio);
    if (lambda > 0) {
      rgb = await smoothLarge(rgb, source.width, source.height, lambda, (done, total) => {
        progress('smooth', done, total);
      });
    }

    const { width, height } = getOutputSize(source.width, source.height);
    const blob = await makePng(rgb, source.alpha, width, height);
    return { blob, width, height };
  } finally {
    source.smallCanvas.width = 1;
    source.smallCanvas.height = 1;
    source.inputPixels = null;
  }
}

async function disposeWorker() {
  superResolutionCache = null;
  try {
    if (session && typeof session.release === 'function') await session.release();
  } finally {
    session = null;
    releaseGpuL0();
    self.postMessage({ type: 'disposed' });
    self.close();
  }
}

self.onmessage = async ({ data }) => {
  if (data?.type === 'dispose') {
    if (isRunning) {
      disposeAfterRun = true;
      return;
    }
    await disposeWorker();
    return;
  }
  if (data?.type !== 'run') return;
  if (isRunning) {
    self.postMessage({ type: 'error', code: 'failed', message: 'A denoise run is already active.' });
    return;
  }

  isRunning = true;
  currentStage = null;
  try {
    const result = await processImage(data);
    self.postMessage({ type: 'result', ...result });
  } catch (error) {
    self.postMessage({ type: 'error', code: classifyError(error), detail: error?.detail, message: String(error?.message ?? error) });
  } finally {
    isRunning = false;
    if (disposeAfterRun) await disposeWorker();
  }
};
