import {manualTextLimit} from '../engine/manual-materials.mjs';

const sharePrefix = '#share=1.';
const maxFragmentLength = 16_000;
const maxEncodedPayloadLength = 12_000;
const maxInflatedBytes = 64 * 1024;
const maxPromptLength = 20_000;
const maxSelectionKeys = 64;
const maxSelectionValueLength = 128;
const maxVersionLength = 64;
const controlCharacters = /[\u0000-\u001f\u007f]/u;
const validRowKey = /^[A-Za-z0-9_-]{1,64}$/u;
const validSeed = /^[0-9A-F]{8}$/u;
const supportedLanguages = ['zh', 'en', 'ja'];

export class ImageShareLinkError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ImageShareLinkError';
    this.code = code;
  }
}

function fail(code = 'invalid') {
  throw new ImageShareLinkError(code);
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function asSet(values) {
  if (values instanceof Set) return values;
  if (values instanceof Map) return new Set(values.keys());
  if (Array.isArray(values)) return new Set(values);
  return null;
}

function copySelection(selection, rowKeys) {
  if (!isPlainObject(selection)) fail();
  const keys = Object.keys(selection);
  if (keys.length > maxSelectionKeys) fail();

  const entries = [];
  for (const key of keys) {
    const value = selection[key];
    if (!validRowKey.test(key) || (rowKeys && !rowKeys.has(key))
        || (value !== null && (typeof value !== 'string' || value.length > maxSelectionValueLength))) fail();
    entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

function copyVersion(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxVersionLength
      || controlCharacters.test(value)) fail();
  return value;
}

function copyAlgorithmVersion(value) {
  // Cast history stores this version as an integer.
  if (!Number.isSafeInteger(value) || value < 0 || value > 65_535) fail();
  return value;
}

function copyManualMaterial(item, selectionValue) {
  if (!isPlainObject(item) || item.manual !== true
      || typeof item.id !== 'string' || !item.id.startsWith('manual-')
      || item.id.length <= 7 || item.id.length > 256 || item.id.trim() !== item.id
      || controlCharacters.test(item.id) || item.id !== selectionValue
      || typeof item.zh !== 'string' || item.zh.trim().length === 0
      || item.zh.length > manualTextLimit || typeof item.en !== 'string'
      || item.en.length > manualTextLimit
      || (item.ja !== undefined && (typeof item.ja !== 'string' || item.ja.length > manualTextLimit))) fail();

  return {
    id: item.id,
    zh: item.zh,
    en: item.en,
    ...(item.ja !== undefined && {ja: item.ja}),
    manual: true,
  };
}

function copyMaterials(materials, selection, rowKeys) {
  if (materials === undefined) return undefined;
  if (!isPlainObject(materials)) fail();

  const entries = [];
  const materialRows = Object.keys(materials);
  if (materialRows.length > maxSelectionKeys) fail();
  for (const key of materialRows) {
    const items = materials[key];
    if (!validRowKey.test(key) || (rowKeys && !rowKeys.has(key))
        || !Object.hasOwn(selection, key) || !Array.isArray(items) || items.length !== 1) fail();
    entries.push([key, [copyManualMaterial(items[0], selection[key])]]);
  }
  const result = Object.fromEntries(entries);
  return Object.keys(result).length ? result : undefined;
}

function copyImage(image) {
  if (image === undefined) return undefined;
  if (!isPlainObject(image) || typeof image.model !== 'string' || image.model.length === 0
      || image.model.length > 128 || controlCharacters.test(image.model)
      || typeof image.size !== 'string' || image.size.length === 0
      || image.size.length > 64 || controlCharacters.test(image.size)) fail();
  return {model: image.model, size: image.size};
}

function copyPayload(payload, {rowKeys, languages = supportedLanguages} = {}) {
  if (!isPlainObject(payload) || payload.v !== 1 || !isPlainObject(payload.cast)) fail();
  const allowedRows = rowKeys === undefined ? null : asSet(rowKeys);
  const allowedLanguages = asSet(languages);
  if (rowKeys !== undefined && !allowedRows) fail();
  if (!allowedLanguages) fail();

  const cast = payload.cast;
  if (typeof cast.seed !== 'string' || !validSeed.test(cast.seed)
      || typeof cast.language !== 'string' || !allowedLanguages.has(cast.language)
      || typeof cast.prompt !== 'string' || cast.prompt.length > maxPromptLength) fail();
  const selection = copySelection(cast.selection, allowedRows);
  const materials = copyMaterials(payload.materials, selection, allowedRows);
  const image = copyImage(payload.image);

  return {
    v: 1,
    cast: {
      seed: cast.seed,
      selection,
      language: cast.language,
      prompt: cast.prompt,
      profileVersion: copyVersion(cast.profileVersion),
      algorithmVersion: copyAlgorithmVersion(cast.algorithmVersion),
    },
    ...(materials && {materials}),
    ...(image && {image}),
  };
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/gu, '');
}

function base64UrlToBytes(value) {
  if (!value || !/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) fail();
  const base64 = value.replace(/-/gu, '+').replace(/_/gu, '/') + '='.repeat((4 - value.length % 4) % 4);
  let binary;
  try {
    binary = atob(base64);
  } catch {
    fail();
  }
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytesToBase64Url(bytes) !== value) fail();
  return bytes;
}

async function readStream(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        fail('inflated-too-large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function compress(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return readStream(stream, Number.MAX_SAFE_INTEGER);
}

async function decompress(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return readStream(stream, maxInflatedBytes);
}

export async function createImageShareLink(payload, location = globalThis.location) {
  if (isPlainObject(payload) && isPlainObject(payload.cast)
      && typeof payload.cast.prompt === 'string' && payload.cast.prompt.length > maxPromptLength) fail('too-large');
  const copied = copyPayload(payload);
  if (!location || typeof location.origin !== 'string' || typeof location.pathname !== 'string') fail('invalid-location');

  const jsonBytes = new TextEncoder().encode(JSON.stringify(copied));
  if (jsonBytes.byteLength > maxInflatedBytes) fail('too-large');
  const encoded = bytesToBase64Url(await compress(jsonBytes));
  if (encoded.length > maxEncodedPayloadLength) fail('too-large');
  return `${location.origin}${location.pathname}${sharePrefix}${encoded}`;
}

export async function decodeImageShareFragment(fragment, {rowKeys, languages = supportedLanguages} = {}) {
  if (typeof fragment !== 'string' || fragment.length > maxFragmentLength || !fragment.startsWith(sharePrefix)) fail();

  try {
    const bytes = await decompress(base64UrlToBytes(fragment.slice(sharePrefix.length)));
    const json = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    return copyPayload(JSON.parse(json), {rowKeys, languages});
  } catch (error) {
    if (error instanceof ImageShareLinkError) throw error;
    fail();
  }
}
